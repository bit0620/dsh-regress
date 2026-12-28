import path from 'node:path'
import { formatDuration, formatNumber, writeFile } from './util.js'

/** Write the Markdown and self-contained HTML reports. */
export async function writeReports({ results, markdownPath, htmlPath }) {
  await writeFile(markdownPath, renderMarkdown(results))
  await writeFile(htmlPath, renderHtml(results))
}

function attemptTitle(attempt) {
  const retry = attempt.retry ? ` (retry ${attempt.retry}, sample ${attempt.sample})` : ''
  return `Attempt ${attempt.attempt}${retry}`
}

function timeoutBreakdown(summary) {
  if (!summary.timeoutsByStage || !summary.timeouts) return ''
  const { setup, agent, check } = summary.timeoutsByStage
  return ` (setup ${setup}, agent ${agent}, check ${check})`
}

export function renderMarkdown(results) {
  const { summary, comparison } = results
  const lines = []
  lines.push(`# dsh-regress report: ${results.suite.name}`)
  lines.push('')
  if (results.suite.description) lines.push(results.suite.description, '')
  lines.push(
    `**${summary.passed}/${summary.total} passed (${(summary.passRate * 100).toFixed(1)}%)** · ` +
    `${formatDuration(results.durationMs)} · ${summary.toolCalls} tool calls · ` +
    `${summary.timeouts} timeout(s)${timeoutBreakdown(summary)} · ${formatNumber(summary.usage.totalTokens)} tokens` +
    (summary.estimatedCostUsd !== null ? ` · ~$${summary.estimatedCostUsd.toFixed(4)}` : ''),
  )
  lines.push('')
  lines.push(`Gate: **${results.gate.ok ? 'PASS' : 'FAIL'}**`)
  if (results.gate.reasons.length > 0) {
    for (const reason of results.gate.reasons) lines.push(`- ${reason}`)
  }
  lines.push('')
  lines.push(`Run: \`${results.runId}\`  `)
  if (results.replayOf) lines.push(`Replay of: \`${results.replayOf}\`  `)
  lines.push(`Suite: \`${results.suite.file}\`  `)
  lines.push(`Started: ${results.startedAt}`)
  if (comparison) {
    lines.push('')
    lines.push('## Baseline comparison')
    lines.push('')
    lines.push(`- Regressions: ${list(comparison.regressions)}`)
    lines.push(`- Fixed: ${list(comparison.fixed)}`)
    lines.push(`- New cases: ${list(comparison.newCases)}`)
    lines.push(`- Missing cases: ${list(comparison.missingCases)}`)
  }
  lines.push('')
  lines.push('## Cases')
  lines.push('')
  lines.push('| Case | Result | Pass rate | Attempts | Time | Tools | Tokens |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const caseResult of results.cases) {
    const tokenCount = caseResult.attempts.reduce(
      (total, attempt) => total + (attempt.usage?.totalTokens ?? 0),
      0,
    )
    const toolCount = caseResult.attempts.reduce(
      (total, attempt) => total + (attempt.toolCalls?.length ?? 0),
      0,
    )
    const duration = caseResult.attempts.reduce(
      (total, attempt) => total + (attempt.durationMs ?? 0),
      0,
    )
    lines.push(
      `| ${inline(caseResult.id)} | ${status(caseResult)} | ${(caseResult.passRate * 100).toFixed(0)}% | ` +
      `${caseResult.attempts.length} | ${formatDuration(duration)} | ${toolCount} | ${formatNumber(tokenCount)} |`,
    )
  }
  lines.push('')
  for (const caseResult of results.cases) {
    lines.push(`### ${caseResult.id}`)
    lines.push('')
    lines.push(`${status(caseResult)} · ${caseResult.attempts.length} attempt(s) · pass rate ${(caseResult.passRate * 100).toFixed(0)}%`)
    if (caseResult.error) lines.push('', `Error: ${caseResult.error}`)
    lines.push('')
    for (const attempt of caseResult.attempts) {
      lines.push(`#### ${attemptTitle(attempt)}`)
      lines.push('')
      if (attempt.skipped) {
        lines.push(`Skipped: ${attempt.error ?? 'no reason recorded'}`)
        lines.push('')
        continue
      }
      lines.push(
        `${attempt.ok ? 'PASS' : 'FAIL'} · exit ${attempt.exitCode ?? '—'} · ` +
        `${formatDuration(attempt.durationMs)} · ${attempt.toolCalls.length} tool calls · ` +
        `${formatNumber(attempt.usage?.totalTokens ?? 0)} tokens` +
        (attempt.timedOut ? ` · ${escapeHtml(attempt.timeoutStage ?? 'agent')} timeout` : '') +
        (attempt.aborted ? ' · aborted' : ''),
      )
      if (attempt.error) lines.push('', `Error: ${attempt.error}`)
      if (attempt.setup.length > 0) {
        lines.push('', '**Setup**', '')
        for (const setup of attempt.setup) {
          lines.push(`- ${setup.ok ? 'ok' : 'failed'} \`${inline(setup.command)}\` (exit ${setup.exitCode ?? '—'})`)
          if (setup.output) lines.push('', '```text', setup.output, '```')
        }
      }
      lines.push('')
      lines.push('| Check | Result | Detail |')
      lines.push('| --- | --- | --- |')
      for (const check of attempt.checks) {
        lines.push(
          `| ${inline(check.type)} | ${check.skipped ? 'skip' : check.ok ? 'pass' : 'fail'} | ${inline(check.detail).slice(0, 500)} |`,
        )
      }
      if (attempt.finalText) {
        lines.push('', '<details><summary>Final answer</summary>', '', '```text', attempt.finalText, '```', '', '</details>')
      }
      lines.push('')
    }
  }
  lines.push('---')
  lines.push(`Generated by dsh-regress at ${new Date().toISOString()}.`)
  lines.push('')
  return lines.join('\n')
}

export function renderHtml(results) {
  const { summary, comparison } = results
  const cost = summary.estimatedCostUsd === null
    ? ''
    : `<div class="stat"><span>${escapeHtml(`$${summary.estimatedCostUsd.toFixed(4)}`)}</span><small>est. cost</small></div>`

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>dsh-regress · ${escapeHtml(results.suite.name)}</title>
<style>
  :root { color-scheme: light dark; --bg:#0d1117; --panel:#161b22; --line:#30363d; --text:#e6edf3; --muted:#8b949e; --good:#3fb950; --bad:#f85149; --warn:#d29922; --accent:#58a6ff; }
  @media (prefers-color-scheme: light) { :root { --bg:#ffffff; --panel:#f6f8fa; --line:#d0d7de; --text:#1f2328; --muted:#57606a; --good:#1a7f37; --bad:#cf222e; --warn:#9a6700; --accent:#0969da; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans SC",sans-serif; }
  main { max-width:1080px; margin:0 auto; padding:40px 24px 80px; }
  h1 { font-size:26px; margin:0 0 6px; letter-spacing:-.02em; }
  h2 { font-size:18px; margin:36px 0 12px; }
  h3 { font-size:15px; margin:24px 0 8px; }
  .sub { color:var(--muted); margin:0 0 24px; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; margin:18px 0; }
  .stat { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:14px; }
  .stat span { display:block; font-size:22px; font-weight:650; letter-spacing:-.02em; }
  .stat small { color:var(--muted); }
  .gate { display:inline-flex; align-items:center; gap:8px; border-radius:999px; padding:4px 10px; font-weight:600; font-size:12px; }
  .gate.pass { background:color-mix(in srgb, var(--good) 15%, transparent); color:var(--good); }
  .gate.fail { background:color-mix(in srgb, var(--bad) 15%, transparent); color:var(--bad); }
  .reasons { color:var(--bad); margin:8px 0 0; padding-left:18px; }
  table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
  th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { font-size:12px; color:var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.04em; }
  tr:last-child td { border-bottom:0; }
  .pill { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; font-weight:600; }
  .pill.pass { color:var(--good); background:color-mix(in srgb, var(--good) 14%, transparent); }
  .pill.fail { color:var(--bad); background:color-mix(in srgb, var(--bad) 14%, transparent); }
  .pill.skip { color:var(--muted); background:color-mix(in srgb, var(--muted) 14%, transparent); }
  .pill.flaky { color:var(--warn); background:color-mix(in srgb, var(--warn) 14%, transparent); }
  details { background:var(--panel); border:1px solid var(--line); border-radius:10px; margin:12px 0; padding:0 14px; }
  details > summary { cursor:pointer; padding:12px 0; font-weight:600; display:flex; gap:10px; align-items:center; }
  details[open] { padding-bottom:14px; }
  pre { background:color-mix(in srgb, var(--bg) 70%, var(--panel)); border:1px solid var(--line); border-radius:8px; padding:12px; overflow:auto; font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace; white-space:pre-wrap; word-break:break-word; }
  .muted { color:var(--muted); }
  .attempt { border-top:1px dashed var(--line); padding-top:12px; margin-top:12px; }
  .check-detail { color:var(--muted); font-size:12.5px; white-space:pre-wrap; }
  footer { margin-top:40px; color:var(--muted); font-size:12px; }
  a { color:var(--accent); }
</style>
</head>
<body>
<main>
  <h1>dsh-regress report: ${escapeHtml(results.suite.name)}</h1>
  <p class="sub">${escapeHtml(results.suite.description || 'Agent regression eval')} · run <code>${escapeHtml(results.runId)}</code></p>
  ${results.replayOf ? `<p class="sub">Replay of: <code>${escapeHtml(results.replayOf)}</code></p>` : ''}
  <span class="gate ${results.gate.ok ? 'pass' : 'fail'}">${results.gate.ok ? 'GATE PASS' : 'GATE FAIL'}</span>
  ${results.gate.reasons.length > 0 ? `<ul class="reasons">${results.gate.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>` : ''}

  <div class="stats">
    <div class="stat"><span>${summary.passed}/${summary.total}</span><small>cases passed (${(summary.passRate * 100).toFixed(1)}%)</small></div>
    <div class="stat"><span>${escapeHtml(formatDuration(results.durationMs))}</span><small>wall time</small></div>
    <div class="stat"><span>${summary.toolCalls}</span><small>tool calls (${summary.toolErrors} errors)</small></div>
    <div class="stat"><span>${summary.timeouts}</span><small>timeouts${escapeHtml(timeoutBreakdown(summary))}</small></div>
    <div class="stat"><span>${escapeHtml(formatNumber(summary.usage.totalTokens))}</span><small>tokens</small></div>
    ${cost}
    <div class="stat"><span>${summary.flakyCases.length}</span><small>flaky cases</small></div>
  </div>

  <h2>Cases</h2>
  <table>
    <thead><tr><th>Case</th><th>Result</th><th>Pass rate</th><th>Attempts</th><th>Time</th><th>Tools</th><th>Tokens</th></tr></thead>
    <tbody>
      ${results.cases.map(caseResult => {
        const duration = caseResult.attempts.reduce((total, attempt) => total + (attempt.durationMs ?? 0), 0)
        const tools = caseResult.attempts.reduce((total, attempt) => total + (attempt.toolCalls?.length ?? 0), 0)
        const tokens = caseResult.attempts.reduce((total, attempt) => total + (attempt.usage?.totalTokens ?? 0), 0)
        return `<tr>
          <td><strong>${escapeHtml(caseResult.id)}</strong>${caseResult.tags?.length ? `<br><span class="muted">${escapeHtml(caseResult.tags.join(', '))}</span>` : ''}</td>
          <td>${casePill(caseResult)}</td>
          <td>${(caseResult.passRate * 100).toFixed(0)}%</td>
          <td>${caseResult.attempts.length}</td>
          <td>${escapeHtml(formatDuration(duration))}</td>
          <td>${tools}</td>
          <td>${escapeHtml(formatNumber(tokens))}</td>
        </tr>`
      }).join('')}
    </tbody>
  </table>

  ${comparison ? renderComparison(comparison) : ''}

  <h2>Details</h2>
  ${results.cases.map(caseResult => renderCase(caseResult)).join('')}

  <footer>
    Generated by dsh-regress · ${escapeHtml(results.startedAt)} → ${escapeHtml(results.finishedAt)} · suite <code>${escapeHtml(results.suite.file)}</code>
  </footer>
</main>
</body>
</html>`
}

function renderComparison(comparison) {
  return `<h2>Baseline comparison</h2>
  <table>
    <thead><tr><th>Kind</th><th>Cases</th></tr></thead>
    <tbody>
      <tr><td>Regressions</td><td>${escapeHtml(list(comparison.regressions))}</td></tr>
      <tr><td>Fixed</td><td>${escapeHtml(list(comparison.fixed))}</td></tr>
      <tr><td>New</td><td>${escapeHtml(list(comparison.newCases))}</td></tr>
      <tr><td>Missing</td><td>${escapeHtml(list(comparison.missingCases))}</td></tr>
    </tbody>
  </table>`
}

function renderCase(caseResult) {
  const attempts = caseResult.attempts.map(attempt => {
    if (attempt.skipped) {
      return `<div class="attempt"><span class="pill skip">skipped</span> ${escapeHtml(attempt.error ?? '')}</div>`
    }
    const checks = attempt.checks.length === 0
      ? '<p class="muted">No checks ran.</p>'
      : `<table><thead><tr><th>Check</th><th>Result</th><th>Detail</th></tr></thead><tbody>${attempt.checks.map(check => `<tr>
          <td>${escapeHtml(check.type)}</td>
          <td>${check.skipped ? '<span class="pill skip">skip</span>' : check.ok ? '<span class="pill pass">pass</span>' : '<span class="pill fail">fail</span>'}</td>
          <td class="check-detail">${escapeHtml(check.detail)}</td>
        </tr>`).join('')}</tbody></table>`

    const setup = attempt.setup?.length
      ? `<p class="muted">Setup: ${attempt.setup.map(item => `${escapeHtml(item.command)} → exit ${item.exitCode ?? '—'}`).join(' · ')}</p>`
      : ''

    return `<div class="attempt">
      <span class="pill ${attempt.ok ? 'pass' : 'fail'}">${attempt.ok ? 'PASS' : 'FAIL'}</span>
      <strong>${escapeHtml(attemptTitle(attempt))}</strong>
      <span class="muted">exit ${attempt.exitCode ?? '—'} · ${escapeHtml(formatDuration(attempt.durationMs))} · ${attempt.toolCalls.length} tools · ${escapeHtml(formatNumber(attempt.usage?.totalTokens ?? 0))} tokens${attempt.timedOut ? ` · ${escapeHtml(attempt.timeoutStage ?? 'agent')} timeout` : ''}${attempt.aborted ? ' · aborted' : ''}</span>
      ${attempt.error ? `<p class="check-detail">${escapeHtml(attempt.error)}</p>` : ''}
      ${setup}
      ${checks}
      ${attempt.finalText ? `<details><summary>Final answer</summary><pre>${escapeHtml(attempt.finalText)}</pre></details>` : ''}
    </div>`
  }).join('')

  return `<details ${caseResult.ok ? '' : 'open'}>
    <summary>${casePill(caseResult)} ${escapeHtml(caseResult.id)} <span class="muted">${(caseResult.passRate * 100).toFixed(0)}% · ${caseResult.attempts.length} attempt(s)</span></summary>
    ${caseResult.error ? `<p class="check-detail">${escapeHtml(caseResult.error)}</p>` : ''}
    ${attempts}
  </details>`
}

function casePill(caseResult) {
  if (caseResult.skipped) return '<span class="pill skip">skipped</span>'
  if (caseResult.flaky) return '<span class="pill flaky">flaky</span>'
  return caseResult.ok
    ? '<span class="pill pass">pass</span>'
    : '<span class="pill fail">fail</span>'
}

function status(caseResult) {
  if (caseResult.skipped) return 'skip'
  if (caseResult.flaky) return 'flaky'
  return caseResult.ok ? 'pass' : 'fail'
}

function list(values) {
  return values.length === 0 ? 'none' : values.join(', ')
}

function inline(value) {
  return String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}