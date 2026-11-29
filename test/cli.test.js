import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { makeTempDir, writeFixture, writeSuite } from './helpers.js'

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
