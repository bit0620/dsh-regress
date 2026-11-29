import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runChecks } from '../src/checks.js'

async function makeWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-regress-checks-'))
  await fs.writeFile(path.join(root, 'data.json'), JSON.stringify({ items: [{ name: 'a' }] }), 'utf8')
  await fs.writeFile(path.join(root, 'note.txt'), 'hello world\n', 'utf8')
  return root
}

function makeContext(workDir, extra = {}) {
  return {
    workDir,
    finalText: 'hello final',
    env: {},
    signal: new AbortController().signal,
    judgeEnabled: false,
    judgeMinScore: 4,
    judge: async () => ({ score: 5, reason: 'test' }),
    ...extra,
  }
}

test('file checks cover exists, text, regex, and negation', async () => {
  const root = await makeWorkspace()
  try {
    const results = await runChecks([
      { type: 'file_exists', path: 'note.txt' },
      { type: 'file_exists', path: 'missing.txt' },
      { type: 'file_contains', path: 'note.txt', text: 'hello' },
      { type: 'file_contains', path: 'note.txt', text: 'HELLO' },
      { type: 'file_contains', path: 'note.txt', text: 'hello\\s+world', regex: true },
      { type: 'file_not_contains', path: 'note.txt', text: 'goodbye' },
      { type: 'file_not_contains', path: 'note.txt', text: 'hello' },
      { type: 'file_matches', path: 'note.txt', pattern: '^hello' },
      { type: 'file_matches', path: 'note.txt', pattern: '^world' },
    ], makeContext(root))

    assert.deepEqual(results.map(item => item.ok), [
      true, false, true, false, true, true, false, true, false,
    ])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('file_sha256 checks accept only an exact file digest', async () => {
  const root = await makeWorkspace()
  try {
    const digest = createHash('sha256').update('hello world\n').digest('hex')
    await fs.writeFile(path.join(root, 'crlf.txt'), 'hello world\r\n', 'utf8')
    const results = await runChecks([
      { type: 'file_sha256', path: 'note.txt', sha256: digest },
      { type: 'file_sha256', path: 'note.txt', sha256: '0'.repeat(64) },
      { type: 'file_sha256', path: 'crlf.txt', sha256: digest },
      { type: 'file_sha256', path: 'crlf.txt', sha256: digest, raw: true },
    ], makeContext(root))

    assert.deepEqual(results.map(item => item.ok), [true, false, true, false])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('json checks use a dotted path and strict equality', async () => {
  const root = await makeWorkspace()
  try {
    const results = await runChecks([
      { type: 'json', path: 'data.json', pathExpr: 'items[0].name', equals: 'a' },
      { type: 'json', path: 'data.json', pathExpr: 'items[0].name', equals: 'b' },
      { type: 'json', path: 'missing.json', pathExpr: 'items', equals: [] },
    ], makeContext(root))

    assert.deepEqual(results.map(item => item.ok), [true, false, false])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('regex checks can target the final answer or a file', async () => {
  const root = await makeWorkspace()
  try {
    const results = await runChecks([
      { type: 'regex', pattern: 'hello' },
      { type: 'regex', pattern: 'missing' },
      { type: 'regex', pattern: 'missing', negate: true },
      { type: 'regex', path: 'note.txt', pattern: 'world' },
    ], makeContext(root))

    assert.deepEqual(results.map(item => item.ok), [true, false, true, true])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('command checks preserve nested quotes and respect the expected exit', async () => {
  const root = await makeWorkspace()
  try {
    const results = await runChecks([
      { type: 'command', run: 'node -e "console.log(\'ok\')"', expectExit: 0, stdoutContains: 'ok' },
      { type: 'command', run: 'node -e "process.exit(3)"', expectExit: 3 },
      { type: 'command', run: 'node -e "process.exit(3)"', expectExit: 0 },
    ], makeContext(root))

    assert.deepEqual(results.map(item => item.ok), [true, true, false])
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('judge checks are skipped when judging is disabled', async () => {
  const root = await makeWorkspace()
  try {
    const results = await runChecks([
      { type: 'judge', rubric: 'The answer should be hello.' },
    ], makeContext(root))

    assert.equal(results[0].ok, true)
    assert.equal(results[0].skipped, true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('checks cannot read outside the case workspace', async () => {
  const root = await makeWorkspace()
  try {
    const results = await runChecks([
      { type: 'file_exists', path: '../outside.txt' },
    ], makeContext(root))

    assert.equal(results[0].ok, false)
    assert.match(results[0].detail, /escapes the case workspace/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})