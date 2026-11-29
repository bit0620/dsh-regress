import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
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