---
name: dsh-regress
description: 'Use when adding, running, or maintaining regression tests for a DeepSeek Harness agent: write a dsh-regress YAML suite with fixtures and deterministic checks, run headless DSH in isolated workspaces, compare against a baseline gate, and generate HTML/JUnit reports. 当用户要给 DSH Agent 写回归评测、防止 prompt/模型/工具改动造成回归时使用。'
license: MIT
---

# dsh-regress 回归评测

用于任何 DeepSeek Harness 项目，不是 dsh-regress 仓库专用。目标是把“我试了一下，感觉还行”变成可重复的 pass/fail 门禁。

## 何时使用

- 修改 prompt、模型、工具、插件或权限后，担心旧工作流回归。
- 想给 CI 加一条真实 headless Agent 的回归检查。
- 想比较两个 DSH profile 在同一组任务上的表现。
- 已经有一个一次性评测脚本，需要变成可 review、可重复的 suite。

## 前置检查

```sh
node --version                  # 需要 >= 20
dsh --version
dsh --profile headless --dump-config
npx dsh-regress --help
```

如果 `headless` profile 不存在，先让用户配置；不要假设模型名或 API key。不要读取、打印或提交任何凭据。

## 最小工作流

1. 选一个“坏掉时必须被抓住”的行为。一个 case 只验证这一件事。
2. 建一个最小 fixture：真实的目录结构、必要的源文件、一个当前会失败的测试或命令。
3. 先确认 fixture 在未修复时必须失败；否则这个 case 没有区分度。
4. 写 suite YAML：`dsh` 配置、case 的 `task`、以及确定性 `checks`。
5. 跑单 case：`npx dsh-regress run eval.yml --case <id>`。
6. 迭代到“未修复失败、修复后通过”，再跑全量套件。
7. 把第一次认可的 `results.json` 放进仓库作为 baseline；之后在 CI 里用 `--baseline`。
8. 只有“行为被有意改变”时才更新 baseline；不要为了让 CI 变绿而换 baseline。

```sh
npx dsh-regress init demo
npx dsh-regress run demo/eval.yml
npx dsh-regress run eval.yml --baseline eval/baseline/results.json --junit junit.xml
```

## Suite 骨架

```yaml
name: checkout-regression
description: Agent 必须修好失败的测试，且不能修改测试文件。

dsh:
  command: dsh
  profile: headless
  permissionMode: workspace-write
  approvalPolicy: never
  timeoutMs: 180000

repeat: 1
concurrency: 1
judge:
  enabled: false

pricing:
  inputPerMTok: 0.28
  outputPerMTok: 0.42
  cacheReadPerMTok: 0.028

cases:
  - id: fix-import
    fixture: fixtures/broken-import
    timeoutMs: 300000
    task: |
      测试因为 import 错误失败。修复源码，保持公开 API，不要改测试文件。
    checks:
      - type: command
        run: node --test
        expectExit: 0
      - type: file_not_contains
        path: test/add.test.js
        text: "test.skip"
      - type: file_sha256
        path: test/add.test.js
        sha256: <64-hex-of-the-original-test>
```

`fixture` 相对 suite 文件解析；每个 case 的每次 attempt 都拿独立副本。`task` 是给 Agent 的完整提示，不要只写“修一下”。

## 检查怎么选

| 类型 | 用途 |
| --- | --- |
| `command` | 跑测试或 CLI；`run`、`expectExit`（默认 0）、可选 `stdoutContains` / `stdoutNotContains`。 |
| `file_exists` | 证明 Agent 产出了要求的文件。 |
| `file_contains` / `file_not_contains` | 检查文本或正则；避免用过于宽泛的 `skip`，应写 `test.skip`。 |
| `file_matches` | 整个文件匹配正则。 |
| `file_sha256` | 钉住不允许修改的文件；默认按 LF 归一化换行。 |
| `json` | 读 JSON 并比较 `pathExpr`（如 `a.b[0]`）的值。 |
| `regex` | 匹配最终回答或指定文件的内容。 |
| `judge` | 可选的 LLM rubric；只做展示，不应单独决定门禁。 |

检查路径都限制在 case 工作区内，不能借此读取仓库外文件。

## 设计好 case

- **一个失败模式，一个 case。** 不要用一个大 case 掩盖多个问题。
- **先写测试，再写实现。** 需要验证“错误实现会被抓住”，而不是只验证“正确实现能通过”。
- **钉住不该变的文件。** 用 `file_sha256` 或 `file_not_contains` 防止 Agent 修改测试/契约来骗过检查。
- **fixture 要小。** 在 `.dsh-eval/` 之外的临时副本里运行；不要依赖宿主机个人路径。
- **预算要真实。** `timeoutMs` 是硬失败；按目标模型的 p95 留出合理余量。
- **确定性优先。** 能用命令/文件/JSON 断言，就不要用 judge。
- **重复运行。** 用 `--repeat 3` 找 flaky；单次全过不等于稳定。

## 产物与排查

每次运行在 `.dsh-eval/runs/<runId>/` 下保留：

- `results.json`：机器可读结果、用量、baseline 门禁。
- `report.md` / `report.html`：人读报告。
- `cases/<id>/attempt-N/work/`：Agent 看到的隔离工作区。
- `transcript.jsonl` / `stderr.log` / `meta.json`：原始证据。

先看报告里的失败检查，再看 `work/` 里 Agent 实际改了什么。不要把 token 数或耗时当作通过标准；通过率、确定性检查和超时才是。

## 安全

一个 suite 就是可执行代码：`command` 检查和 Agent 都会以你的权限运行。只运行你信任的 suite；不可信内容使用一次性 profile 或容器。不要在 fixture、任务提示或结果里放入 API key、token、`.env` 或个人信息。
