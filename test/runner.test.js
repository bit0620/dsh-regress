import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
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
