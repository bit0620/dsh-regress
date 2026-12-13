# 给编码 Agent 的说明

本仓库是 **dsh-regress**：DeepSeek Harness 的回归评测工具。纯 ESM JavaScript，无构建步骤，Node.js >= 20。

改代码前先读：

- [docs/code-standards.md](docs/code-standards.md) — 这个仓库的硬规则
- [LESSONS.md](LESSONS.md) — 已经付过学费的错误
- [docs/contributors.md](docs/contributors.md) — 审查外部 PR 时先读
- [.agents/skills/dsh-regress/SKILL.md](.agents/skills/dsh-regress/SKILL.md) — 可复用 Agent Skill：教任意 DSH 项目写回归评测；本文件只讲本仓库的开发规范

## 不可破坏的约束

- 确定性检查决定 pass/fail；LLM judge 只展示，不参与门禁。
- 每个 case 的每次 attempt 使用独立工作区；case 之间不共享状态。
- 检查里的路径必须留在 case 工作区内（`resolveInside`）；不要绕过。
- JSONL 是事实来源：usage 来自 `step_end.usage`，工具调用来自 `tool_call` / `tool_result`，最终回答来自 `final.text`。
- 不 import DSH 运行时；插件注册原始 JSON-Schema 工具，保证从 git 直接安装无需构建。
- 保持公开 API：`index.js` 与 `src/runner.js` 的导出；改了要在 PR 里说明。

## 提交与验证

- 一个 PR 只做一件事；不要夹带格式化、重命名或无关重构。
- 修 bug 先写一个在旧代码上会失败的测试，再改实现。
- 跑 `npm test`；Windows 和 Linux 的行为都要考虑（CI 是双平台矩阵）。
- 在 PR 里写清楚：跑了什么、没跑什么；没跑的检查写 `not run`，不要写成通过。
- 不要改 `.github/`、发布脚本、`package.json` 的依赖或 `bin/`，除非 issue 明确要求且有人批准。
