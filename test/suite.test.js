import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { loadSuite } from '../src/suite.js'
import { makeTempDir } from './helpers.js'

test('rejects a case without checks', async () => {
  const root = await makeTempDir()
  const file = path.join(root, 'bad.yml')
  await fs.writeFile(file, 'name: bad\ncases:\n  - id: nope\n    task: do it\n', 'utf8')
  assert.throws(() => loadSuite(file), /at least one check/)
})

test('rejects duplicate case ids', async () => {
  const root = await makeTempDir()
  const file = path.join(root, 'dupe.yml')
  await fs.writeFile(
    file,
    `name: dupe
cases:
  - id: same
    task: a
    checks:
      - type: file_exists
        path: a.txt
  - id: same
    task: b
    checks:
      - type: file_exists
        path: b.txt
`,
    'utf8',
  )
  assert.throws(() => loadSuite(file), /duplicate case id/)
})