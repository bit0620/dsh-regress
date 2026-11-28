# AI 维护流程

这个仓库用 [Claude Code Action](https://github.com/anthropics/claude-code-action) 做第一层维护：

```
issue 打上 ai-fix
  → Claude 读 AGENTS.md / LESSONS.md / docs/code-standards.md
  → 复现、改最小范围、跑 npm test
  → 推分支，开 Draft PR
  → 人审 diff + CI + "not run" 列表
  → 合并
```

## 一次性配置

1. **安装 Claude GitHub App**：打开 <https://github.com/apps/claude/installations/new>，选择本仓库。
2. **生成订阅 token**（Claude Pro/Max）：在终端运行

   ```powershell
   claude setup-token
   ```

   复制输出的一次性 token。

3. **写入仓库 secret**：

   ```powershell
   gh secret set CLAUDE_CODE_OAUTH_TOKEN -R bit0620/dsh-regress
   ```

   粘贴 token 回车。若你用的是 Anthropic API key，改为设置 `ANTHROPIC_API_KEY`，并把 `.github/workflows/claude-fix.yml` 里的 `claude_code_oauth_token` 换成 `anthropic_api_key`。

4. **检查 Actions 权限**：Settings → Actions → General → Workflow permissions，选择 "Read and write permissions"（使用 Claude App token 时通常不需要改；如果 `gh pr create` 报权限错误再回来检查）。

## 日常

- 新建 issue，写清：现象、复现步骤、期望行为、验收标准。
- 维护者给 issue 打 `ai-fix`。Claude 会自动开工，开出 Draft PR。
- 人审：diff 是否只动 issue 范围、CI 是否全绿、PR 里有没有写清 "not run"。
- 在 PR 评论里 `@claude ...` 可以继续让它改；它会推到同一个 PR 分支。
- 建议每晚 23:30 跑一次夜审（可用 Claude Code 的定时任务）：把当天的返工/薄验证写进 `LESSONS.md`；同一教训出现 3 次才升级进 `docs/code-standards.md`。

## 边界

- Agent 不能 approve/merge 自己的 PR；合并永远由人点。
- `.github/`、依赖、发布脚本、安全相关改动必须人工。
- 只给读过的 issue 打 `ai-fix`；issue 文本是不可信输入。
- 不要开 `allowed_non_write_users` / `allow_fork_prs` / `allowed_bots`。
