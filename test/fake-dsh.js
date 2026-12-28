#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const separator = args.indexOf('--')
let stdin = ''
try {
  for await (const chunk of process.stdin) stdin += chunk
} catch {
  // stdin may be ignored in manual invocations
}
const task = separator >= 0
  ? args.slice(separator + 1).join(' ')
  : (stdin.trim() || args.at(-1) || '')

if (task.includes('STALL_ONCE')) {
  if (fs.existsSync('dirty')) process.exit(8)
  fs.writeFileSync('dirty', '')
  if (path.basename(path.dirname(process.cwd())) === 'attempt-1') {
    await new Promise(resolve => setTimeout(resolve, 10_000))
  }
}

if (task.includes('HANG')) await new Promise(resolve => setTimeout(resolve, 10_000))

const emit = event => process.stdout.write(`${JSON.stringify(event)}\n`)

emit({ type: 'session', sessionId: 'fake-session', cwd: process.cwd() })
emit({ type: 'status', phase: 'turn_start', turn: 1 })
emit({ type: 'status', phase: 'step_start', turn: 1, step: 1 })

if (task.includes('FIX_MATH')) {
  fs.mkdirSync('src', { recursive: true })
  fs.writeFileSync('src/math.js', 'export function add(a, b) {\n  return a + b\n}\n')
  fs.writeFileSync('out.json', '{"ok":true,"items":[1,2,3]}\n')
}

emit({ type: 'tool_call', callId: 'call-1', tool: 'bash', input: { command: 'node test.js' } })
emit({ type: 'tool_result', callId: 'call-1', status: 'completed', result: 'ok' })
emit({
  type: 'status',
  phase: 'step_end',
  turn: 1,
  step: 1,
  usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, cacheReadTokens: 5 },
})
emit({ type: 'text', text: 'done' })
emit({ type: 'status', phase: 'turn_end', turn: 1, reason: 'completed' })
emit({ type: 'final', sessionId: 'fake-session', reason: 'completed', text: 'done' })

if (task.includes('FAIL_EXIT')) {
  process.exitCode = 7
}
if (task.includes('LATE_STALL')) await new Promise(resolve => setTimeout(resolve, 10_000))
