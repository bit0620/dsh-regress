import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { runShell } from '../src/util.js'
import { runSuite } from '../src/runner.js'
import { fakeDsh, makeTempDir, writeFixture, writeSuite } from './helpers.js'

const require = createRequire(import.meta.url)
const pkg = require('../package.json')

test('runs a passing suite and writes reports', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, {
    extraChecks: [
      { type: 'command', run: 'node -e "console.log(1)"', expectExit: 0 },
    ],
  })
  const outDir = path.join(root, 'out')

  const results = await runSuite(suite, { cwd: root, outDir })

  assert.equal(results.summary.total, 1)
  assert.equal(results.summary.passed, 1)
  assert.equal(results.summary.failed, 0)
  assert.equal(results.gate.ok, true)
  assert.equal(results.cases[0].ok, true)
  assert.equal(results.cases[0].attempts[0].toolCalls.length, 1)
  assert.equal(results.cases[0].attempts[0].usage.totalTokens, 30)
  assert.equal(results.cases[0].attempts[0].finalText, 'done')

  const html = await fs.readFile(results.paths.reportHtml, 'utf8')
  assert.match(html, /GATE PASS/)
  assert.match(html, /test-suite/)
  const json = JSON.parse(await fs.readFile(results.paths.results, 'utf8'))
  assert.equal(json.runId, results.runId)
  assert.equal(json.tool.version, pkg.version)
  await fs.access(results.paths.reportMarkdown)
  await fs.access(path.join(outDir, 'suite.yml'))
  const transcript = await fs.readFile(
    path.join(outDir, 'cases', '01-fix', 'attempt-1', 'transcript.jsonl'),
    'utf8',
  )
  assert.match(transcript, /"type":"final"/)
})

test('fails the gate when the agent exits non-zero and a check misses', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, {
    name: 'failing-suite',
    id: 'bad',
    task: 'FAIL_EXIT',
    extraChecks: [{ type: 'file_exists', path: 'missing.txt' }],
  })

  const results = await runSuite(suite, { cwd: root, outDir: path.join(root, 'out') })

  assert.equal(results.summary.passed, 0)
  assert.equal(results.summary.failed, 1)
  assert.equal(results.gate.ok, false)
  assert.deepEqual(results.summary.failedCases, ['bad'])
  assert.equal(results.cases[0].attempts[0].exitCode, 7)
  assert.equal(results.cases[0].attempts[0].checks.some(check => !check.ok), true)
})

test('detects a regression against a baseline', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const passing = await writeSuite(root, { name: 'baseline', id: 'fix', task: 'FIX_MATH' })
  const first = await runSuite(passing, { cwd: root, outDir: path.join(root, 'run-1') })
  assert.equal(first.gate.ok, true)

  const failing = await writeSuite(root, { name: 'changed', id: 'fix', task: 'FAIL_EXIT' })
  const second = await runSuite(failing, {
    cwd: root,
    outDir: path.join(root, 'run-2'),
    baseline: first.paths.results,
  })

  assert.deepEqual(second.comparison.regressions, ['fix'])
  assert.equal(second.gate.ok, false)
  assert.match(second.gate.reasons.join(' '), /regression/)
})

test('can score checks without gating on process exit', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, {
    name: 'exit-optional',
    task: 'FIX_MATH FAIL_EXIT',
    requireExitZero: false,
  })
  const results = await runSuite(suite, { cwd: root, outDir: path.join(root, 'out') })

  assert.equal(results.cases[0].attempts[0].exitCode, 7)
  assert.equal(results.cases[0].ok, true)
  assert.equal(results.gate.ok, true)
})

test('reports timeouts in the summary', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, {
    name: 'timeout-suite',
    task: 'FIX_MATH HANG',
    dshTimeoutMs: 800,
  })
  const results = await runSuite(suite, { cwd: root, outDir: path.join(root, 'out') })

  assert.equal(results.summary.timeouts, 1)
  assert.equal(results.cases[0].attempts[0].timedOut, true)
  assert.equal(results.cases[0].ok, false)
})

test('repeat detects flaky cases', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, { name: 'repeat-suite' })
  const results = await runSuite(suite, {
    cwd: root,
    outDir: path.join(root, 'out'),
    repeat: 2,
  })

  assert.equal(results.cases[0].attempts.length, 2)
  assert.equal(results.cases[0].passRate, 1)
  assert.equal(results.summary.passed, 1)
})
test('caseIds runs only the requested cases', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = path.join(root, 'multi.yml')
  await fs.writeFile(suite, `name: multi-suite
dsh:
  command: [node, ${JSON.stringify(fakeDsh)}]
  timeoutMs: 30000
cases:
  - id: first
    fixture: fixtures/hello
    task: FIX_MATH
    checks:
      - type: command
        run: node test.js
        expectExit: 0
  - id: second
    fixture: fixtures/hello
    task: FIX_MATH
    checks:
      - type: command
        run: node test.js
        expectExit: 0
`, 'utf8')

  const results = await runSuite(suite, {
    cwd: root,
    outDir: path.join(root, 'out'),
    caseIds: ['second'],
  })

  assert.equal(results.summary.total, 1)
  assert.deepEqual(results.cases.map(item => item.id), ['second'])
  await assert.rejects(
    () => runSuite(suite, { cwd: root, outDir: path.join(root, 'out2'), caseIds: ['missing'] }),
    /unknown case id: missing/,
  )
})

test('abort wins over a later deadline and stops the shell child', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const controller = new AbortController()
  await fs.writeFile(path.join(root, 'child.cjs'), [
    "require('fs').writeFileSync('ready', 'yes')",
    "setTimeout(() => require('fs').writeFileSync('leaked', ''), 700)",
  ].join('\n'))
  const pending = runShell('node child.cjs', { cwd: root, signal: controller.signal, timeoutMs: 5000 })
  try {
    await waitForMarker(path.join(root, 'ready'))
  } finally {
    controller.abort()
  }
  const result = await pending
  assert.equal(result.aborted, true)
  assert.equal(result.timedOut, false)
  assert.ok(result.durationMs < 5000)
  assert.equal(await fs.readFile(path.join(root, 'ready'), 'utf8'), 'yes')
  await new Promise(resolve => setTimeout(resolve, 800))
  await assert.rejects(fs.stat(path.join(root, 'leaked')), { code: 'ENOENT' })
})

test('invalid command timeouts cannot disable or overflow the deadline', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  for (const timeoutMs of [0, -1, true, 1.5, 2_147_483_648]) {
    const file = await writeSuite(root, {
      extraChecks: [{ type: 'command', run: 'echo bad', timeoutMs }],
    })
    await assert.rejects(runSuite(file), /timeoutMs/)
  }
})

test('judge timeout stays advisory and never retries the agent', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  const file = await writeSuite(root, { extraChecks: [{ type: 'judge', rubric: 'HANG' }] })
  await fs.appendFile(file, 'judge: { timeoutMs: 300 }\n')
  const result = await runSuite(file, { retryTimeouts: 1 })
  const { attempts } = result.cases[0]
  assert.equal(result.gate.ok, true)
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].checks.at(-1).timedOut, true)
  assert.equal(attempts[0].timedOut, false)
  assert.equal(result.summary.timeouts, 0)
})

test('launch failure cannot pass with requireExitZero false', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const suite = path.join(root, 'suite.yml')
  await fs.writeFile(suite, JSON.stringify({
    name: 'launch',
    dsh: { command: path.join(root, 'absent-executable') },
    requireExitZero: false,
    cases: [{ id: 'fail', task: 'noop', files: { ready: 'yes' },
      checks: [{ type: 'file_exists', path: 'ready' }] }],
  }))
  const result = await runSuite(suite, { retryTimeouts: 1 })
  assert.equal(result.cases[0].attempts.length, 1)
  assert.equal(result.gate.ok, false)
  assert.equal(result.summary.timeouts, 0)
})

async function waitForMarker(file) {
  for (let i = 0; i < 150; i++) {
    if (await fs.stat(file).catch(() => null)) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail('child did not become ready')
}

test('retry workspace failure preserves the original timeout and persisted attempt', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  const suite = await writeSuite(root, { task: 'STALL_ONCE', dshTimeoutMs: 1600 })
  const outDir = path.join(root, 'out')
  const first = path.join(outDir, 'cases', '01-fix', 'attempt-1')
  let result
  const pending = runSuite(suite, { outDir, retryTimeouts: 1 })
  try {
    await waitForMarker(path.join(first, 'work', 'dirty'))
    await fs.rename(path.join(root, 'fixtures', 'hello'), path.join(root, 'unavailable'))
  } finally {
    result = await pending
  }
  assert.equal(result.gate.ok, false)
  assert.match(result.cases[0].error, /ENOENT/)
  assert.equal(result.summary.timeouts, 1)
  const meta = JSON.parse(await fs.readFile(path.join(first, 'meta.json')))
  assert.deepEqual(result.cases[0].attempts, [meta])
})

test('agent cancellation stops retries and keeps skipped cases separate', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  const suite = await writeSuite(root, { task: 'STALL_ONCE', dshTimeoutMs: 5000 })
  await fs.appendFile(suite, '  - id: next\n    task: FIX_MATH\n    checks: [{type: file_exists, path: out.json}]\n')
  const outDir = path.join(root, 'out')
  const controller = new AbortController()
  let result
  const pending = runSuite(suite, { outDir, retryTimeouts: 2 }, { signal: controller.signal })
  try {
    await waitForMarker(path.join(outDir, 'cases', '01-fix', 'attempt-1', 'work', 'dirty'))
  } finally {
    controller.abort()
    result = await pending
  }
  assert.equal(result.cases[0].attempts.length, 1)
  assert.equal(result.cases[0].attempts[0].aborted, true)
  assert.equal(result.cases[1].skipped, true)
  assert.equal(result.summary.timeouts, 0)
  assert.equal(result.summary.skipped, 1)
  assert.equal(result.summary.failed, 1)
  assert.equal(result.gate.ok, false)
})

test('timeout closes inherited pipes and stops a nested writer before returning', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(path.join(root, 'parent.cjs'),
    "require('node:child_process').spawn(process.execPath, ['writer.cjs'], { stdio: 'inherit' })")
  await fs.writeFile(path.join(root, 'writer.cjs'), [
    "const tick = () => require('node:fs').appendFileSync('ticks', '.')",
    'tick()',
    'const timer = setInterval(tick, 50)',
    'setTimeout(() => clearInterval(timer), 6000)',
  ].join('\n'))
  const result = await runShell('node parent.cjs', { cwd: root, timeoutMs: 1800 })
  assert.ifError(result.error)
  assert.equal(result.timedOut, true)
  assert.equal(result.aborted, false)
  assert.ok(result.durationMs < 4800)
  const ticks = path.join(root, 'ticks')
  const before = await fs.readFile(ticks, 'utf8')
  assert.ok(before.length > 0)
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await fs.readFile(ticks, 'utf8'), before)
})
