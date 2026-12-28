import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { fakeDsh, makeTempDir, writeFixture, writeSuite } from './helpers.js'

const bin = fileURLToPath(new URL('../bin/dsh-regress.js', import.meta.url))

function runCli(args, cwd) {
  return spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  })
}

test('--junit writes a JUnit report and prints its path', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, {})
  const junit = path.join(root, 'junit.xml')

  const result = runCli(['run', suite, '--junit', junit, '--quiet'], root)

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /junit\s+.*junit\.xml/)
  const xml = await fs.readFile(junit, 'utf8')
  assert.match(xml, /<testsuites name="dsh-regress" tests="1" failures="0"/)
  assert.match(xml, /<testcase .* name="fix"/)
})

test('--junit without a path exits with a clear error', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, {})

  const result = runCli(['run', suite, '--junit', '--quiet'], root)

  assert.equal(result.status, 2)
  assert.match(result.stderr, /--junit needs a path/)
})
test('--case passes the filter to the runner', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, { id: 'fix' })

  const result = runCli(['run', suite, '--case', 'fix', '--quiet'], root)
  assert.equal(result.status, 0, result.stderr)

  const unknown = runCli(['run', suite, '--case', 'missing', '--quiet'], root)
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /unknown case id: missing/)
})

async function scenario(t, cases) {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const suite = path.join(root, 'suite.yml')
  await fs.writeFile(suite, JSON.stringify({
    name: 'offline',
    dsh: { command: [process.execPath, fakeDsh] },
    cases: cases.map(item => ({
      task: 'FIX_MATH',
      checks: [{ type: 'file_exists', path: 'out.json' }],
      ...item,
    })),
  }))
  return (...args) => runCli(['run', suite, '--json', '--quiet', ...args], root)
}

test('setup and check timeouts count once per attempt and survive replay', async t => {
  const hang = 'node -e "setTimeout(()=>{}, 5000)"'
  const run = await scenario(t, [
    { id: 'prepare', setup: [hang], timeoutMs: 300 },
    { id: 'verify', checks: [1, 2].map(() => ({ type: 'command', run: hang, timeoutMs: 300 })) },
    { id: 'exit', task: 'FIX_MATH FAIL_EXIT' },
    { id: 'assertion', task: 'noop' },
    { id: 'good' },
  ])
  const first = run('--retry-timeouts', '1', '--junit', 'result.xml')
  assert.equal(first.status, 1, first.stderr)
  const { paths, summary } = JSON.parse(first.stdout)
  assert.equal(summary.timeouts, 2)
  assert.deepEqual(summary.timeoutsByStage, { setup: 1, agent: 0, check: 1 })
  const original = await fs.readFile(paths.results, 'utf8')
  const { cases, runId } = JSON.parse(original)
  assert.deepEqual(cases.map(c => c.attempts.length), [1, 1, 1, 1, 1])
  assert.deepEqual(cases.map(c => c.attempts[0].timeoutStage), ['setup', 'check', null, null, null])
  for (const file of [paths.junit, paths.reportHtml, paths.reportMarkdown]) {
    const report = await fs.readFile(file, 'utf8')
    assert.match(report, /setup timeout/)
    assert.match(report, /check timeout/)
  }
  assert.match(await fs.readFile(paths.junit, 'utf8'), /agent exit 7/)
  const replay = run('--replay', paths.results, '--retry-timeouts', '1')
  assert.equal(replay.status, 1, replay.stderr)
  const next = JSON.parse(replay.stdout)
  assert.equal(next.summary.total, 4)
  assert.notEqual(next.paths.dir, paths.dir)
  for (const file of [next.paths.reportMarkdown, next.paths.reportHtml]) {
    assert.ok((await fs.readFile(file, 'utf8')).includes(runId))
  }
  assert.equal(JSON.parse(await fs.readFile(next.paths.results)).replayOf, runId)
  for (const args of [['--out', paths.dir], ['--junit', paths.results], ['--case', 'good']]) {
    assert.equal(run('--replay', paths.results, '--retry-timeouts', '1', ...args).status, 2)
  }
  assert.equal(await fs.readFile(paths.results, 'utf8'), original)
})

test('bounded agent retries preserve strict gate, isolation and exhaustion', async t => {
  const run = await scenario(t, [
    { id: 'recover', task: 'STALL_ONCE FIX_MATH', timeoutMs: 1000 },
    { id: 'always', task: 'HANG', timeoutMs: 300 },
    { id: 'unsafe', setup: ['echo ready'], task: 'HANG', timeoutMs: 500 },
  ])
  assert.equal(run('--retry-timeouts', '4').status, 2)
  const single = run('--case', 'always')
  assert.equal(JSON.parse(single.stdout).summary.timeouts, 1)
  const result = run('--retry-timeouts', '1')
  assert.equal(result.status, 1, result.stderr)
  const { paths, gate, summary } = JSON.parse(result.stdout)
  const { cases } = JSON.parse(await fs.readFile(paths.results))
  assert.deepEqual(cases.map(c => c.attempts.map(a => a.ok)), [[false, true], [false, false], [false]])
  assert.equal(cases[0].attempts[0].timeoutStage, 'agent')
  assert.equal(cases[2].attempts[0].timeoutStage, 'agent')
  assert.deepEqual(cases[0].attempts.map(a => a.retry), [0, 1])
  assert.equal(summary.timeouts, 4)
  assert.deepEqual(summary.flakyCases, ['recover'])
  assert.equal(gate.ok, false)
  assert.equal(summary.failed, 3)
  assert.deepEqual(summary.failedCases, ['recover', 'always', 'unsafe'])
})

test('replay rejects empty or stale selections and imports no prior transcript', async t => {
  const run = await scenario(t, [{ id: 'good' }])
  const { paths } = JSON.parse(run().stdout)
  const previous = JSON.parse(await fs.readFile(paths.results))
  assert.equal(run('--replay', paths.results).status, 2)
  const input = path.join(paths.dir, 'synthetic.json')
  previous.cases = [{ id: 'unknown', ok: false }]
  await fs.writeFile(input, JSON.stringify(previous))
  assert.equal(run('--replay', input).status, 2)
  previous.cases = [{ id: 'good', ok: false, finalText: 'synthetic-private-marker' },
    { id: 'absent', ok: false, skipped: true }]
  await fs.writeFile(input, JSON.stringify(previous))
  const replay = run('--replay', input)
  assert.equal(replay.status, 0, replay.stderr)
  const next = JSON.parse(replay.stdout)
  assert.equal(next.summary.total, 1)
  for (const file of [next.paths.results, next.paths.reportHtml, next.paths.reportMarkdown]) {
    assert.doesNotMatch(await fs.readFile(file, 'utf8'), /synthetic-private-marker/)
  }
})

test('replay refuses another suite, changed task or different execution settings before launch', async t => {
  const run = await scenario(t, [{ id: 'same', task: 'noop' }])
  const { paths, suite } = JSON.parse(run('--no-judge', '--profile', 'alternate').stdout)
  const other = await scenario(t, [{ id: 'same', task: 'FIX_MATH' }])
  const replay = ['--replay', paths.results, '--no-judge', '--profile', 'alternate']
  assert.equal(other(...replay).status, 2)
  assert.equal(run('--replay', paths.results).status, 2)
  assert.equal(run(...replay, '--repeat', '2').status, 2)
  assert.equal(run(...replay, '--retry-timeouts', '1').status, 2)
  const source = await fs.readFile(suite.file, 'utf8')
  await fs.writeFile(suite.file, source.replace('noop', 'FIX_MATH'))
  assert.equal(run(...replay).status, 2)
  assert.equal((await fs.readdir(path.dirname(paths.dir))).length, 1)
})

test('replay accepts a v1 snapshot and rejects malformed input without printing contents', async t => {
  const run = await scenario(t, [{ id: 'legacy', task: 'noop' }])
  const { paths } = JSON.parse(run().stdout)
  const previous = JSON.parse(await fs.readFile(paths.results))
  delete previous.suite.fingerprint
  delete previous.config.retryTimeouts
  delete previous.replayOf
  const file = path.join(paths.dir, 'legacy.json')
  await fs.writeFile(file, JSON.stringify(previous))
  const legacy = run('--replay', file)
  assert.equal(legacy.status, 1, legacy.stderr)
  assert.equal(JSON.parse(legacy.stdout).replayOf, previous.runId)
  await fs.writeFile(file, 'private-marker is invalid JSON')
  const invalid = run('--replay', file)
  assert.equal(invalid.status, 2)
  assert.doesNotMatch(invalid.stderr, /private-marker/)
  assert.equal(run('--replaay', file).status, 2)
})

test('agent timeout after tool activity or a final answer never triggers a retry', async t => {
  const run = await scenario(t, [{ id: 'late', task: 'LATE_STALL FIX_MATH', timeoutMs: 1200 }])
  const result = run('--retry-timeouts', '1')
  assert.equal(result.status, 1, result.stderr)
  const { paths } = JSON.parse(result.stdout)
  const { cases } = JSON.parse(await fs.readFile(paths.results))
  assert.equal(cases[0].attempts[0].terminalReason, 'completed')
  assert.equal(cases[0].attempts.length, 1)
  assert.equal(cases[0].attempts[0].timeoutStage, 'agent')
})

test('explicit env values stay out of the suite snapshot and replay metadata', async t => {
  const run = await scenario(t, [{ id: 'env', task: 'noop', env: { SAMPLE: 'synthetic-env-marker' } }])
  const first = JSON.parse(run().stdout)
  const next = JSON.parse(run('--replay', first.paths.results).stdout)
  for (const { paths } of [first, next]) {
    for (const file of [paths.suiteSnapshot, paths.results]) {
      assert.doesNotMatch(await fs.readFile(file, 'utf8'), /synthetic-env-marker/)
    }
  }
})

test('CLI interruption aborts the agent, writes evidence and overrides --allow-fail', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  const suite = await writeSuite(root, { task: 'STALL_ONCE', dshTimeoutMs: 2000 })
  // Emit inside an isolated CLI process. Sending an OS signal from Windows would
  // force-terminate the subprocess without invoking Node's signal handlers.
  const script = `
    import { existsSync } from 'node:fs'
    import { main } from ${JSON.stringify(new URL('../src/cli.js', import.meta.url).href)}
    const timer = setInterval(() => {
      if (!existsSync('out/cases/01-fix/attempt-1/work/dirty')) return
      clearInterval(timer)
      process.emit('SIGINT')
    }, 20)
    timer.unref()
    await main(['run', ${JSON.stringify(suite)}, '--json', '--quiet', '--allow-fail',
      '--out', 'out', '--retry-timeouts', '1'])
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root, encoding: 'utf8', timeout: 15_000,
  })
  assert.equal(result.status, 130, result.stderr)
  const { paths, gate } = JSON.parse(result.stdout)
  const { cases } = JSON.parse(await fs.readFile(paths.results))
  assert.equal(gate.ok, false)
  assert.equal(cases[0].attempts.length, 1)
  assert.equal(cases[0].attempts[0].aborted, true)
})

test('invalid run options are rejected before creating any evidence or starting work', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  const suite = await writeSuite(root, {})
  for (const args of [
    ['--junit'], ['--repeat'], ['--profile'], ['--concurrency'], ['--retry-timeouts'],
    ['--replay'], ['--retry-timeouts', '-1'], ['--replay', 'a', '--replay', 'b'],
    ['--baseline', 'missing.json'], ['--judge=invalid'],
  ]) {
    const result = runCli(['run', suite, '--quiet', ...args], root)
    assert.equal(result.status, 2, args.join(' '))
    await assert.rejects(fs.stat(path.join(root, '.dsh-eval')), { code: 'ENOENT' })
  }
})

test('replay refuses a different baseline and requires explicit allow-fail', async t => {
  const run = await scenario(t, [{ id: 'miss', task: 'noop' }])
  const initial = run('--allow-fail=false')
  assert.equal(initial.status, 1)
  const baseline = JSON.parse(initial.stdout).paths.results
  const failed = run('--baseline', baseline, '--allow-fail')
  assert.equal(failed.status, 0)
  const { paths, gate } = JSON.parse(failed.stdout)
  assert.equal(gate.ok, false)
  assert.equal(run('--replay', paths.results).status, 2)
  assert.equal(run('--replay', paths.results, '--baseline', paths.results).status, 2)
  assert.equal(run('--replay', paths.results, '--baseline', baseline).status, 1)
})

test('repeat keeps distinct samples and a recovered retry still fails every gate', async t => {
  const run = await scenario(t, [{ id: 'recover', task: 'STALL_ONCE FIX_MATH', timeoutMs: 1200 }])
  const result = run('--repeat', '2', '--retry-timeouts', '1', '--junit', 'result.xml')
  assert.equal(result.status, 1, result.stderr)
  const { paths, summary, gate } = JSON.parse(result.stdout)
  const { cases } = JSON.parse(await fs.readFile(paths.results))
  assert.equal(gate.ok, false)
  assert.equal(summary.usage.totalTokens, 60)
  assert.deepEqual(cases[0].attempts.map(a => [a.sample, a.retry]), [[1, 0], [1, 1], [2, 0]])
  assert.deepEqual(summary.timeoutsByStage, { setup: 0, agent: 1, check: 0 })
  for (const file of [paths.junit, paths.reportHtml, paths.reportMarkdown]) {
    const report = await fs.readFile(file, 'utf8')
    assert.match(report, /agent timeout/)
    assert.match(report, /retry 1/)
  }
  assert.match(await fs.readFile(paths.junit, 'utf8'), /tests="1" failures="1"/)
})

test('ordinary setup and command failures keep exit codes without retry or timeout', async t => {
  const fail = 'node -e "process.exit(5)"'
  const run = await scenario(t, [
    { id: 'setup-exit', setup: [fail] },
    { id: 'check-exit', checks: [{ type: 'command', run: fail }] },
  ])
  const result = run('--retry-timeouts', '3', '--junit', 'failures.xml')
  assert.equal(result.status, 1, result.stderr)
  const { paths, summary } = JSON.parse(result.stdout)
  const { cases } = JSON.parse(await fs.readFile(paths.results))
  assert.equal(summary.timeouts, 0)
  assert.equal(summary.failed, 2)
  assert.deepEqual(cases.map(item => item.attempts.length), [1, 1])
  assert.equal(cases[0].attempts[0].setup[0].exitCode, 5)
  assert.equal(cases[1].attempts[0].checks[0].exitCode, 5)
  assert.match(await fs.readFile(paths.junit, 'utf8'), /setup exit 5/)
})
