import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import satisfies from 'semver/functions/satisfies.js'
import { apply } from '../index.js'
import { makeTempDir, writeFixture, writeSuite } from './helpers.js'

test('registers eval_run and executes a suite through the tool', async () => {
  const root = await makeTempDir()
  await writeFixture(root)
  const suite = await writeSuite(root, { name: 'plugin-suite' })

  let definition
  const ctx = {
    tools: {
      register(value) {
        definition = value
      },
    },
  }
  apply(ctx)

  assert.equal(definition.name, 'eval_run')
  assert.equal(definition.parameters.required[0], 'suite')

  const value = await definition.execute(
    { suite, outDir: path.join(root, 'tool-out') },
    { signal: new AbortController().signal },
  )

  assert.equal(value.total, 1)
  assert.equal(value.passed, 1)
  assert.equal(value.failed, 0)
  assert.equal(Number.isFinite(value.durationMs), true)
  assert.equal(value.durationMs >= 0, true)
  assert.equal(value.timeouts, 0)
  assert.equal(Number.isInteger(value.tokens), true)
  assert.deepEqual(value.failedCases, [])
  await fs.access(value.reportPath)
  await fs.access(value.resultsPath)
  const rendered = definition.output.render({}, value)
  assert.match(rendered[0].text, /PASS 1\/1/)
  assert.match(rendered[0].text, /timeouts 0 · tokens \d+/)
})
test('eval_run never renders an entirely cancelled run as passing', async t => {
  const root = await makeTempDir()
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await writeFixture(root)
  const suite = await writeSuite(root, {})
  let tool
  apply({ tools: { register(value) { tool = value } } })
  const value = await tool.execute({ suite }, { signal: AbortSignal.abort() })
  assert.equal(value.passed, 0)
  assert.equal(value.failed, 0)
  assert.match(tool.output.render({}, value)[0].text, /FAIL 0\/1/)
  const result = JSON.parse(await fs.readFile(value.resultsPath))
  assert.equal(result.summary.skipped, 1)
  assert.equal(result.gate.ok, false)
})

test('engines.dsh matches the host prerelease policy', async () => {
  // DSH app-boot evaluates plugins with prereleases enabled, unlike semver defaults.
  const { engines } = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url)))
  const versions = {
    '0.1.99': false,
    '0.2.0-rc.1': false,
    '0.2.0': true,
    '0.2.9': true,
    '0.3.0-alpha.1': false,
    '0.3.0-rc.2': false,
    '0.3.0-rc.3': true,
    '0.3.0-rc.4': true,
    '0.3.0': true,
    '0.3.1-rc.1': true,
    '0.4.0-rc.1': false,
    '0.4.0': false,
  }
  const actual = Object.fromEntries(Object.keys(versions).map(version => [
    version, satisfies(version, engines.dsh, { includePrerelease: true }),
  ]))
  assert.deepEqual(actual, versions)
})
