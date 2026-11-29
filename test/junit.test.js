import assert from 'node:assert/strict'
import test from 'node:test'
import { renderJUnit } from '../src/junit.js'

function makeResults(overrides = {}) {
  return {
    runId: '20261129T050000-abc123',
    suite: { name: 'suite & <demo>', file: '/tmp/eval.yml' },
    startedAt: '2026-11-29T05:00:00.000Z',
    durationMs: 12_345,
    gate: { ok: false, reasons: ['case failed'] },
    summary: { passed: 1, total: 3, failed: 2, skipped: 0 },
    cases: [
      {
        id: 'passes',
        ok: true,
        skipped: false,
        passRate: 1,
        attempts: [{ attempt: 1, ok: true, durationMs: 1_000, checks: [] }],
      },
      {
        id: 'times out <fast>',
        ok: false,
        skipped: false,
        passRate: 0,
        attempts: [{
          attempt: 1,
          ok: false,
          timedOut: true,
          durationMs: 4_000,
          checks: [],
        }],
      },
      {
        id: 'bad check & "quote"',
        ok: false,
        skipped: false,
        passRate: 0.5,
        attempts: [
          { attempt: 1, ok: true, durationMs: 1_000, checks: [] },
          {
            attempt: 2,
            ok: false,
            durationMs: 2_000,
            checks: [
              { type: 'command', ok: false, skipped: false, detail: 'exit 1 <expected 0>' },
            ],
          },
        ],
      },
      {
        id: 'was skipped',
        ok: false,
        skipped: true,
        passRate: 0,
        attempts: [{ attempt: 1, ok: false, skipped: true, error: 'aborted', checks: [] }],
      },
    ],
    ...overrides,
  }
}

test('renders a JUnit suite with counts and escaped names', () => {
  const xml = renderJUnit(makeResults())

  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/)
  assert.match(xml, /<testsuites name="dsh-regress" tests="4" failures="2" errors="0" skipped="1" time="12\.345">/)
  assert.match(xml, /<testsuite name="suite &amp; &lt;demo&gt;"/)
  assert.match(xml, /name="times out &lt;fast&gt;"/)
  assert.match(xml, /name="bad check &amp; &quot;quote&quot;"/)
  assert.match(xml, /<property name="dsh-regress\.runId" value="20261129T050000-abc123"\/>/)
  assert.equal((xml.match(/<testcase /g) ?? []).length, 4)
  assert.equal((xml.match(/<failure /g) ?? []).length, 2)
  assert.equal((xml.match(/<skipped /g) ?? []).length, 1)
  assert.match(xml, /timeout after 4000ms/)
  assert.match(xml, /checks failed: command/)
  assert.match(xml, /exit 1 &lt;expected 0&gt;/)
  assert.match(xml, /classname="dsh-regress"/)
})

test('renders per-case time as the sum of its attempts', () => {
  const xml = renderJUnit(makeResults())
  assert.match(xml, /<testcase classname="dsh-regress" name="bad check &amp; &quot;quote&quot;" time="3\.000">/)
})

test('replaces XML-invalid control characters', () => {
  const xml = renderJUnit(makeResults({
    suite: { name: 'a\u0000b\u001bc', file: 'eval.yml' },
  }))
  assert.doesNotMatch(xml, /[\u0000\u001b]/)
  assert.match(xml, /a�b�c/)
})

test('renders an empty suite without crashing', () => {
  const xml = renderJUnit(makeResults({
    cases: [],
    summary: { passed: 0, total: 0, failed: 0, skipped: 0 },
    gate: { ok: true, reasons: [] },
  }))
  assert.match(xml, /tests="0" failures="0" errors="0" skipped="0"/)
  assert.match(xml, /<\/testsuite>/)
})