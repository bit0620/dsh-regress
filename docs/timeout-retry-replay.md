# 超时、重试与失败回放

以下实验在仓库 checkout 中使用自带的 test/fake-dsh.js，无需 API key。请先运行 npm ci。合成的 token、工具记录和耗时不能用于推算模型成本或线上成功率。

## 现场演示

在仓库根目录执行下面的 PowerShell。它会创建一个新的、被 Git 忽略的 `.tmp-replay-*` 目录。两次 CLI **预期都退出 1**，因为特意注入了失败。脚本检查退出码、原始结果哈希和两次运行的关联。打开最后两条路径可以对照 HTML 报告。

```powershell
$demo = @'
import fs from 'node:fs'
import path from 'node:path'
const dir = fs.mkdtempSync('.tmp-replay-')
const hang = 'node -e "setTimeout(()=>{}, 5000)"'
const checks = [{ type: 'file_exists', path: 'out.json' }]
fs.writeFileSync(path.join(dir, 'eval.yml'), JSON.stringify({
  name: 'offline-reliability',
  dsh: { command: [process.execPath, path.resolve('test/fake-dsh.js')] },
  cases: [
    { id: 'healthy', task: 'FIX_MATH', checks },
    { id: 'prepare', task: 'FIX_MATH', setup: [hang], timeoutMs: 400, checks },
    { id: 'recover', task: 'STALL_ONCE FIX_MATH', timeoutMs: 1200, checks },
    { id: 'verify', task: 'FIX_MATH', checks: [
      { type: 'command', run: hang, timeoutMs: 400 }
    ] },
    { id: 'nonzero', task: 'FIX_MATH FAIL_EXIT', checks },
  ],
}, null, 2))
console.log(dir)
'@ | node --input-type=module
if ($LASTEXITCODE -ne 0) { throw 'fixture setup failed' }
$first = node bin/dsh-regress.js run "$demo/eval.yml" --no-judge --retry-timeouts 1 --quiet --json --junit "$demo/first.xml" | ConvertFrom-Json
if ($LASTEXITCODE -ne 1) { throw 'expected a failed gate' }
$before = (Get-FileHash -LiteralPath $first.paths.results).Hash
$next = node bin/dsh-regress.js run "$demo/eval.yml" --no-judge --retry-timeouts 1 --quiet --json --replay $first.paths.results | ConvertFrom-Json
if ($LASTEXITCODE -ne 1) { throw 'expected a failed replay gate' }
if ($before -ne (Get-FileHash -LiteralPath $first.paths.results).Hash) { throw 'original changed' }
if ($next.replayOf -ne $first.runId -or $next.runId -eq $first.runId) { throw 'wrong replay link' }
$first.summary
$next.summary
$first.paths.reportHtml
$next.paths.reportHtml
```

### 预期结果

第一次执行 5 个用例，共 6 次尝试，1 个用例通过，4 个失败。回放排除 healthy，执行 4 个用例，共 5 次尝试。两次汇总均记录 3 次超时。

- prepare 在 setup 超时，agent 未启动。verify 的 agent 返回 0，随后命令检查超时。nonzero 返回 7，文件检查仍然通过。三者都只尝试一次。
- recover 第一次写入标记后停滞。重试从新工作区开始，即使第二次通过，仍记录 flaky 和原始失败，JUnit 仍会标红。
- 对照两份 results.json 中的 replayOf、case ID 和 attempts。回放按 ID 筛选，目录序号可能改变。用例、任务或预算发生变化时请显式改用 --case 发起新实验。

## 验证与边界

旧版 setup 提前返回，命令检查只保留文本，汇总仅能看到 agent 超时。回归测试中一个 setup 和另一个用例的两次 command 检查超时，旧汇总为 0，修复后是 2 个超时 attempt。运行 npm test 可复现全部离线测试。

### 超时、退出与取消

- 原因在结果传递。旧版 setup 提前返回，command 只保留文字，runner 只从 agent 复制超时标记。现在用 `attempt.timeoutStage` 标识 setup、agent、check。每条命令保留退出码和超时标记，`summary.timeoutsByStage` 的三项之和等于 `summary.timeouts`。计数单位是 attempt。
- 沿用逐进程预算。每个 setup 和 agent 各用一次 case 或 dsh 的 timeoutMs。每个 command 独立计时，默认 120000 ms。有效范围 1 到 2147483647 ms。没有统一的 suite 截止时间。`durationMs` 包含准备命令、agent、检查和清理，不含拷贝工作区及最终写盘。
- 恢复项目约定，judge 分数或超时只留在对应检查，不改变门禁或触发重试。`requireExitZero: false` 可以忽略正常返回的非零退出码，启动失败、超时和中断仍失败。
- Windows 使用系统目录的 taskkill /T /F，等待清理结果。POSIX 对独立进程组发 SIGKILL。清理时为继承管道额外留 3 秒上限，无法确认清理时禁止自动重试。离线测试覆盖 shell 取消及 shell → Node → 持续写文件的后代，核对超时返回后 300 ms 内没有新增写入。主动脱离进程树或系统拒绝终止时无法保证杀净。
- 取消时停止追加尝试，未启动用例单计 skipped，整次运行门禁失败。CLI 收到 SIGINT 或 SIGTERM 时请求取消并分别返回 130 或 143。Windows 测试在独立 Node 进程内模拟 SIGINT，未验证物理 Ctrl+C、SIGTERM 或强制结束整个 CLI。插件渲染不会把全跳过显示为通过。

### 重试与回放的边界

- `--retry-timeouts N` 默认 0，最多 3。没有 setup、未观察到工具调用、终止原因、回答或进程错误的 agent 超时，才允许诊断重试。普通退出、断言失败、取消、setup 和检查超时都不重试。没有事件不能证明外部无副作用，只对自己确认可重入的任务启用。
- 每个 case 上限是 `repeat × (1 + N)`。sample 从 1 开始，retry 从 0 开始，每次新建工作区，全部用量计入统计。即使重试准备阶段失败，也保留原始尝试。CLI 默认通过返回 0，门禁失败返回 1，参数或输入错误返回 2。`--allow-fail` 只改变门禁失败时的退出码。
- `--replay <results.json>` 只选失败且未整例跳过的 ID。新结果按原 suite 绝对路径、名称、规范化内容指纹（含解析后的 taskFile）及有效运行配置核对。保持相同的 profile、judge、repeat、并发、重试参数和 baseline（路径与 runId）。不会从旧结果执行命令或自动启用选项。无指纹的 0.1.13 v1 结果还需要同目录的原始 suite.yml 与当前源文本一致，旧格式无法核对外部 taskFile 历史内容。
- 无失败、未知 ID、配置漂移或和 `--case`、`--out`、`--junit` 混用均拒绝执行。需要改 suite 进行新实验时显式使用 `--case`。回放会重新运行 setup，应先审核。fixture 内容、模型版本、继承环境、外部服务状态没有冻结，需另行固定。结果指纹用于发现漂移，不提供来源认证。
- 回放不复制旧 transcript 或旧环境。快照移除 dsh.env 和 case.env 映射。原有运行仍会保存本次任务、命令参数、工作区、输出和原始 JSONL。不要在这些内容中放密钥或私密对话，分享前只提取经人工检查的合成示例。
- 保持现有导出。直接调用 `runSuite` 可选 `retryTimeouts`、`replay`，插件参数未扩展。CLI 对未知、重复和缺值参数提前报错。
