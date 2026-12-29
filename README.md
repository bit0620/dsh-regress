# dsh-regress

**中文** | [English](README.en.md)

> **DeepSeek Harness Agent 的 pytest。** 用 YAML 定义评测用例，在隔离工作区里跑 headless Agent，做确定性检查、可选 LLM Judge、baseline 回归门禁，并生成自包含 HTML 报告和 JUnit XML（`--junit`）。

[![npm](https://img.shields.io/npm/v/dsh-regress?color=blue)](https://www.npmjs.com/package/dsh-regress)
[![test](https://github.com/bit0620/dsh-regress/actions/workflows/test.yml/badge.svg)](https://github.com/bit0620/dsh-regress/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-6f42c1)](https://github.com/topics/dsh-plugin)
[![dsh](https://img.shields.io/badge/dsh-0.2.x%20%7C%200.3.0--rc.3%2B-1f6feb)](package.json)

**大模型 Agent 自动化测试与评测平台** · [统一入口 dsh-benchmark](https://github.com/bit0620/dsh-benchmark) 管理题库、模型对比和失败分析。本仓库提供执行引擎，为每次尝试创建独立工作区，运行检查，比较基线并生成 HTML 和 JUnit 报告。使用统一入口时，运行 `dsh-benchmark regress --help` 即可调用本工具。已有的独立命令继续可用。

DSH 让 Agent 很容易搭，也很容易改坏：一次 prompt 修改、一次模型升级、一次工具重构、装了一个新插件，昨天还稳定的工作流今天就可能悄悄失效。`dsh-regress` 把“我试了一下，感觉还行”变成可重复执行的门禁。

```
$ npx dsh-regress run eval.yml
[1/6] fix-import …
      PASS fix-import (1 attempt)
[2/6] add-cli-flag …
      PASS add-cli-flag (1 attempt)
[3/6] respect-api-shape …
      FAIL respect-api-shape (1 attempt)

FAIL 5/6 cases passed (83.3%)
time 3m 12s · tools 46 · tokens 182.4k · ~$0.0412
failed: respect-api-shape
report  .dsh-eval/runs/20261128T041233-a1b2c3/report.html
results .dsh-eval/runs/20261128T041233-a1b2c3/results.json
```

## 为什么做这个

Agent 评测常见两种失败：一次性的聊天记录，谁都复现不了；或者一个和你的业务无关的通用 benchmark。`dsh-regress` 在中间：

- **用例在你的仓库里。** 一个 YAML + 小 fixture，能像代码一样 review。
- **真实 headless 运行。** 每个用例都在隔离工作区调用 `dsh --profile headless --json`，工具权限、文件、退出码都是真的。
- **确定性优先。** 命令、文件、JSON、正则决定 pass/fail；LLM Judge 是可选项，且单独展示。
- **回归门禁。** 和上一份 `results.json` 对比，pass → fail 才算回归，不被分数噪声带偏。
- **证据而不是一个分数。** 每次运行保留完整 transcript、stderr、检查结果、token 用量和最终回答。
- **装完即用，无需构建。** 纯 ESM JavaScript，`dsh plugin add` 不需要 `prepare` 或编译器。

## 安装

作为 DSH 插件（注册 `eval_run` 工具）：

```sh
dsh plugin --profile web add dsh-regress
```

也可以直接从 GitHub 装（无需构建）：

```sh
dsh plugin --profile web add github:bit0620/dsh-regress
```

独立 CLI：

```sh
npx dsh-regress init demo
npx dsh-regress run demo/eval.yml
```

要求 Node.js ≥ 20，以及 `PATH` 上可用的 `dsh`（可用 `DSH_BIN` 覆盖）。插件支持 DSH 0.2.x 及自 0.3.0-rc.3 起的 0.3.x，排除所有 0.4 预发布版。声明范围为 `>=0.2.0 <0.3.0-0 || >=0.3.0-rc.3 <0.4.0-0`。

[v0.1.14 更新说明](docs/release-v0.1.14.md)

## Agent Skill / SkillHub

仓库内置可复用技能 [`.agents/skills/dsh-regress/SKILL.md`](.agents/skills/dsh-regress/SKILL.md)：面向任意 DSH 项目的回归评测工作流，不是本仓库的开发规范。支持 Agent Skills 的客户端可以直接读取；SkillHub 搜索 `dsh-regress` 可查看和安装。

## 一个 Suite

```yaml
name: checkout-regression
description: Agent 必须修好失败的测试，且不能改测试文件。

dsh:
  command: dsh
  profile: headless
  permissionMode: workspace-write
  approvalPolicy: never
  timeoutMs: 180000

repeat: 1
concurrency: 2
judge:
  enabled: true
  minScore: 4
pricing:
  inputPerMTok: 0.28
  outputPerMTok: 0.42
  cacheReadPerMTok: 0.028

cases:
  - id: fix-import
    fixture: fixtures/broken-import
    task: |
      测试因为 import 错误失败。修复源码，保持公开 API，不要改测试文件。
    checks:
      - type: command
        run: node --test
        expectExit: 0
      - type: file_contains
        path: src/index.js
        text: "export function add"
      - type: file_not_contains
        path: test/add.test.js
        text: "skip"
      - type: judge
        rubric: 修复保留文档中的公开 API，且没有削弱测试。
        minScore: 4

  - id: writes-report
    files:
      data/input.json: '{"items":[3,1,2]}'
    task: 读取 data/input.json，把 items 升序排序，写入 data/output.json。
    checks:
      - type: json
        path: data/output.json
        pathExpr: items
        equals: [1, 2, 3]
```

运行：

```sh
dsh-regress run eval.yml
```

默认情况下，case 还要求 headless 进程退出码为 0。设置 `requireExitZero: false` 后，确定性检查成为唯一门禁，非零退出码只作为元数据记录（适用于任务已完成、但沙箱或工具错误导致进程异常退出的情况）。

和昨天对比：

```sh
dsh-regress run eval.yml --baseline .dsh-eval/runs/20261127T090000-abc123/results.json
```

pass → fail 会被判定为回归并非零退出；`--allow-fail` 只报告、不失败。

CI 或测试看板需要 JUnit 时：

```sh
dsh-regress run eval.yml --junit junit.xml
```

每个 case 映射成一个 `<testcase>`；失败、超时、跳过分别映射为 `<failure>` / `<skipped>`。超时是失败，不会被算作跳过。

只跑部分用例（调试失败的 case）：

```sh
dsh-regress run eval.yml --case fix-import,retry-client
```

如果确认任务可以重复执行，可用 `--retry-timeouts 1` 为早期 agent 超时追加一次诊断尝试。默认 0，最多 3 次。已有 setup、工具调用或回答的任务不会自动重试。恢复后仍保留首次失败和失败门禁。

```sh
dsh-regress run eval.yml --retry-timeouts 1 --json
dsh-regress run eval.yml --retry-timeouts 1 --replay .dsh-eval/runs/RUN_ID/results.json
```

将第二条命令中的路径换成首次输出的 `paths.results`。回放会在新目录重跑失败 ID，包括其 setup。保持 suite 和运行参数一致，不要同时传 `--case`、`--out` 或 `--junit`。参见[离线演示、门禁规则和验证记录](docs/timeout-retry-replay.md)。

## 检查类型

| 类型 | 证明什么 | 关键字段 |
| --- | --- | --- |
| `command` | 命令退出码符合预期 | `run`、`expectExit`（默认 `0`）、`stdoutContains`、`stdoutNotContains`、`timeoutMs` |
| `file_exists` | 文件已生成 | `path` |
| `file_contains` | 文本或正则存在 | `path`、`text`、`regex`、`flags` |
| `file_not_contains` | 文本或正则不存在 | `path`、`text`、`regex`、`flags` |
| `file_matches` | 文件匹配正则 | `path`、`pattern`、`flags` |
| `file_sha256` | 文件摘要完全匹配 | `path`、`sha256`（64 位十六进制）、`raw`（默认按 LF 归一化换行） |
| `json` | JSON 值等于期望值 | `path`、`pathExpr`（`a.b[0]`）、`equals` |
| `regex` | 最终回答或文件匹配正则 | `pattern`、`flags`、`path`（可选）、`negate` |
| `judge` | 独立模型按 rubric 打分 | `rubric`、`minScore`（默认 `4`） |

检查里的文件路径都被限制在用例工作区内。检查不会短路：失败用例会展示全部证据。

## 运行产物

```
.dsh-eval/runs/<runId>/
├── suite.yml                  # suite 快照
├── results.json               # 机器可读结果、用量、门禁
├── report.md                  # 方便 review 的报告
├── report.html                # 自包含 HTML 仪表盘
└── cases/
    └── 01-fix-import/
        ├── attempt-1/
        │   ├── transcript.jsonl   # 原始 `dsh --json` 流
        │   ├── stderr.log
        │   ├── meta.json
        │   └── work/              # Agent 看到的隔离工作区
        └── judge/
            ├── judge-prompt.txt
            └── judge-transcript.jsonl
```

报告包含通过率、耗时、工具调用、工具错误、token、预估成本、flaky 用例、逐项检查证据和最终回答。所有数据都在本机，除了 DSH 本身发出的模型请求。

## 在 DSH 会话里使用

插件注册一个工具：

```
eval_run(suite, cwd?, repeat?, concurrency?, baseline?, caseIds?, judge?, outDir?)
```

对 Agent 说：“跑一下 checkout 回归套件，和上次对比。” 它会返回摘要（通过率、耗时、超时数、tokens）和报告路径。CLI 和插件共用同一个执行引擎。

## CI

```yaml
name: agent-regression
on: [push, pull_request]

jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm install -g @deepseek-ai/dsh dsh-regress
      - run: dsh-regress run eval/eval.yml --baseline eval/baseline/results.json --junit junit.xml
        env:
          DEEPSEEK_API_KEY: ${{ secrets.DEEPSEEK_API_KEY }}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: dsh-regress-report
          path: |
            .dsh-eval/runs/**/report.html
            junit.xml
```

把一份已知良好的 `results.json` 放进仓库，就能给每个 PR 加门禁；只有刻意改变行为时才更新 baseline。

## AI 维护

给 issue 打上 `ai-fix` 标签，Claude 会复现问题、做最小修改、跑测试并开一个 Draft PR；在 issue 或 PR 评论里 `@claude` 可以让它继续追问或修改。完整配置、权限和边界见 [docs/ai-maintainer.md](docs/ai-maintainer.md)，合并始终由人审阅后点击。

## 安全

一个 eval suite 就是代码：`command` 检查和 Agent 本身都会在用例工作区里执行，fixture 里也可能有任意内容。安装插件或运行 suite 等于以你的权限执行第三方代码。只运行你信任的 suite；运行前 review `setup` 和 `command` 检查；不可信实验请使用一次性 profile 或容器。

judge 会把任务、最终回答和截断后的工具摘要发给同一个 DSH 模型。如果证据不能离开本机，不要启用 judge 检查。

## 设计取舍

- **Judge 不是门禁。** 默认由确定性检查决定 pass/fail；judge 检查的分数和理由是单独展示的，避免模型悄悄移动目标。
- **每次尝试一个工作区。** 复制 fixture、写入 `files`、运行 setup，然后启动 Agent；用例之间没有共享状态。
- **JSONL 是事实来源。** token 来自 `step_end.usage`，工具调用和错误来自 `tool_call` / `tool_result`，最终回答来自 `final.text`。
- **不 import DSH 运行时。** 插件注册原始 JSON-Schema 工具，因此可以从 git 直接安装，不需要构建步骤。
- **证据有上限。** transcript 有大小上限，`meta.json` 里的工具结果会截断；完整原始流仍保存在磁盘上便于排查。

## 路线图

- [ ] Eval packs：面向常见 DSH 工作流（编码、研究、金融、插件开发）的可复用套件
- [ ] 成对 A/B：同一用例、两个 model/profile 配置、统计对比
- [ ] HTML 报告跨运行趋势图
- [ ] `--shard`，支持大套件和 GitHub Actions matrix
- [ ] 基于 `ctx.subagents` 的进程内 runner，降低嵌套 CLI 开销
- [ ] 每个用例的成本和延迟预算

欢迎 issue 和 PR。如果 `dsh-regress` 抓到了你工作流里的真实回归，欢迎提交（脱敏后的）suite —— 这些用例会让 eval packs 更有价值。

## 相关项目 / Related

- [dsh-benchmark 题库与离线验证](https://github.com/bit0620/dsh-benchmark/blob/main/docs/benchmark-v0.5.md) 介绍题包、检查数量和复核方法。
- [dsh-worldquant](https://github.com/bit0620/dsh-worldquant) — 把 WorldQuant BRAIN MCP 接进 DSH 的金融插件。
- [dsh-reading-inbox](https://github.com/bit0620/dsh-reading-inbox) — 网页剪藏与阅读收件箱插件。

## License

MIT © 2026 Bit0620
