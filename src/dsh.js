import { parseJsonLines, summarizeEvents } from './jsonl.js'
import { runProcess, splitCommand } from './util.js'

/**
 * Run one headless DSH turn and parse its JSONL projection.
 *
 * `task` is passed on stdin so a task that starts with a dash is never
 * mistaken for a launcher flag, and Windows `.cmd` shims never see
 * multi-line argv.
 */
export async function runDsh({
  task,
  cwd,
  dsh,
  env,
  signal,
  timeoutMs,
  extraArgs = [],
}) {
  const { file, prefix } = splitCommand(dsh.command)
  const args = [
    ...prefix,
    ...(dsh.args ?? []),
    ...extraArgs,
    '--profile',
    dsh.profile,
    '--json',
  ]
  if (dsh.permissionMode) args.push('--permission-mode', dsh.permissionMode)
  if (dsh.approvalPolicy) args.push('--approval-policy', dsh.approvalPolicy)

  const processResult = await runProcess({
    command: file,
    args,
    cwd,
    env: { ...(dsh.env ?? {}), ...(env ?? {}) },
    timeoutMs: timeoutMs ?? dsh.timeoutMs,
    signal,
    // Supplying the task on stdin avoids cmd.exe rejecting multi-line
    // arguments when dsh resolves to a .cmd shim on Windows.
    input: task,
  })

  const parsed = parseJsonLines(processResult.stdout)
  return {
    process: processResult,
    events: parsed.events,
    badLines: parsed.badLines,
    summary: summarizeEvents(parsed.events),
  }
}