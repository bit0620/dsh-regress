import assert from 'node:assert/strict'
import test from 'node:test'
import { renderHtml } from '../src/report.js'

function makeResults() {
  return {
    runId: '<img src=x onerror=alert(1)>',
    suite: {
      name: '<script>alert(1)</script>',
      description: 'x & y <z>',
      file: 'eval.yml',
    },
    startedAt: '2026-11-29T05:00:00.000Z',
    finishedAt: '2026-11-29T05:00:01.000Z',
    durationMs: 1_000,
    gate: { ok: false, reasons: ['<script>gate</script>'] },
    summary: {
      passed: 1,
      total: 1,
      passRate: 1,
      toolCalls: 1,
      toolErrors: 0,
      timeouts: 0,
      usage: { totalTokens: 10 },
      estimatedCostUsd: null,
      flakyCases: [],
    },
    comparison: null,
    cases: [{
      id: '<b>case</b>',
      ok: false,
      skipped: false,
      flaky: false,
      passRate: 1,
      tags: ['<i>tag</i>'],
      attempts: [{
        attempt: 1,
        ok: false,
        exitCode: 0,
        durationMs: 1_000,
        toolCalls: [],
        usage: { totalTokens: 10 },
        checks: [{
          type: '<script>check</script>',
          ok: false,
          skipped: false,
          detail: '<img src=x onerror=alert(2)>',
        }],
        setup: [],
        finalText: '<script>alert(3)</script>',
        timedOut: false,
        aborted: false,
        error: '<svg onload=alert(4)>',
      }],
    }],
  }
}

test('HTML report escapes suite, case, check, and final text', () => {
  const html = renderHtml(makeResults())

  assert.doesNotMatch(html, /<script>alert/)
  assert.doesNotMatch(html, /<img src=x/)
  assert.doesNotMatch(html, /<svg onload=/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/)
  assert.match(html, /&lt;script&gt;alert\(3\)&lt;\/script&gt;/)
})