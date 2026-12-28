# dsh-regress v0.1.14

## 超时、重试和失败回放

- 分开记录 setup、agent 和命令检查的超时，按 attempt 去重。JSON、HTML、Markdown 和 JUnit 报告保留各次尝试。取消会停止后续尝试，跳过的用例单独统计。
- `--retry-timeouts N` 默认关闭，上限 3。只有无 setup、没有观察到工具调用、回答、终止原因或进程错误的早期 agent 超时才可追加尝试。新工作区中重试成功仍保留原失败门禁。
- `--replay <results.json>` 校验 suite 和执行选项，在新目录复跑失败 ID。仍可读取附有同目录原始 suite.yml 的 0.1.13 结果。回放会执行 setup，只运行已审核的任务。
- 修复 judge 影响门禁、进程未能启动却被放行、取消后误报通过的问题。CLI 提前拒绝未知、重复或缺少值的选项。快照移除显式环境映射，实际输出和命令参数仍需自行检查后再分享。

## Compatibility

Requires Node.js 20 or newer. The plugin declares `engines.dsh` as `>=0.2.0 <0.3.0-0 || >=0.3.0-rc.3 <0.4.0-0`. This includes the 0.3 support introduced on main after v0.1.12, with corrected prerelease boundaries. The [DSH host](https://github.com/deepseek-ai/deepseek-harness/blob/6ad8a335721917716107748dce832d918432e839/packages/boot/app-boot/src/plugin-compatibility.ts#L51-L60) enables prereleases when evaluating the range. 0.3.0-rc.2 and 0.4.0-rc.1 are excluded. 0.3.0-rc.3 is included.

Existing exports are unchanged. The runner accepts optional `retryTimeouts` and `replay` options. Recovered attempts remain visible and keep the strict gate red. The CLI returns 1 on a failed gate unless `--allow-fail` is set. Invalid input returns 2.

## 验证和升级

`npm test` 使用离线 stub，覆盖进程树清理、重试恢复与耗尽、回放隔离及 12 个宿主版本边界。参见[可复现实验](https://github.com/bit0620/dsh-regress/blob/v0.1.14/docs/timeout-retry-replay.md)。宿主版本判断不代表真实模型或所有平台的端到端验证。

```sh
npm install -g dsh-regress@0.1.14
dsh-regress --version
```
