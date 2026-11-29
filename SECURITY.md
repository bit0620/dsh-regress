# Security policy / 安全策略

## Supported versions / 支持版本

The latest published release and the `main` branch are supported.
最新发布版本与 `main` 分支受支持。

## Reporting a vulnerability / 报告漏洞

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue with exploit details, credentials, or a working payload.
请使用 GitHub 的私有漏洞报告（仓库 **Security** 标签页 → **Report a vulnerability**）。不要在公开 issue 里放利用细节、凭据或可工作的 payload。

## Scope / 范围

- An eval suite is code. `command` checks, `setup` commands, and the agent itself run in the case workspace with your permissions. Only run suites and fixtures you trust; review `setup`, `command`, and `files` before running an untrusted suite. Use a disposable profile or container for untrusted experiments.
- `judge` checks send the task, final answer, and a bounded tool summary to the same DSH model. Do not enable judge checks for evidence that must not leave the machine.
- Do not put credentials, tokens, personal paths, or private data in suites, fixtures, reports, or issues. Redact transcripts before sharing.
- Report paths in checks are confined to the case workspace (`resolveInside`); bypasses or path-escape bugs are security issues.
- Eval suites 就是代码：`command`、`setup` 和 Agent 都以你的权限在用例工作区执行。只运行你信任的 suite 和 fixture；运行前 review `setup`、`command`、`files`；不可信实验使用一次性 profile 或容器。
- `judge` 会把任务、最终回答和截断后的工具摘要发给同一个 DSH 模型；证据不能离开本机时不要启用 judge。
- 不要把凭据、token、个人路径或私有数据放进 suite、fixture、报告或 issue；分享前先脱敏。
- 检查里的路径应被限制在用例工作区内（`resolveInside`）；绕过或路径逃逸属于安全问题。