/** Render a JUnit XML report for CI systems that ingest test results. */

export function renderJUnit(results) {
  const { summary, suite } = results
  const cases = results.cases
  const skipped = cases.filter(item => item.skipped).length
  const failures = cases.filter(item => !item.ok && !item.skipped).length
  const suiteTime = seconds(results.durationMs)
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="dsh-regress" tests="${cases.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${suiteTime}">`,
    `  <testsuite name="${escapeXml(suite.name)}" tests="${cases.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${suiteTime}" timestamp="${escapeXml(results.startedAt)}">`,
    '    <properties>',
    `      <property name="dsh-regress.runId" value="${escapeXml(results.runId)}"/>`,
    `      <property name="dsh-regress.suite" value="${escapeXml(suite.file ?? '')}"/>`,
    `      <property name="dsh-regress.gate" value="${results.gate.ok ? 'pass' : 'fail'}"/>`,
    '    </properties>',
  ]

  for (const caseResult of cases) {
    const caseTime = seconds(caseResult.attempts.reduce(
      (total, attempt) => total + (Number.isFinite(attempt.durationMs) ? attempt.durationMs : 0),
      0,
    ))
    lines.push(
      `    <testcase classname="dsh-regress${caseResult.tags?.length ? `.${caseResult.tags.map(slug).join('.')}` : ''}"` +
      ` name="${escapeXml(caseResult.id)}" time="${caseTime}">`,
    )
    if (caseResult.skipped) {
      lines.push(`      <skipped message="skipped"/>`)
    } else if (!caseResult.ok) {
      const failed = caseResult.attempts.find(attempt => !attempt.ok) ?? caseResult.attempts[0]
      const message = failureMessage(caseResult, failed)
      lines.push(`      <failure message="${escapeXml(message)}" type="dsh-regress">${escapeXml(details(caseResult))}</failure>`)
    }
    lines.push('    </testcase>')
  }

  lines.push('  </testsuite>')
  lines.push('</testsuites>')
  return `${lines.join('\n')}\n`
}

function failureMessage(caseResult, attempt) {
  if (!attempt && caseResult.error) return caseResult.error
  if (!attempt) return `case failed (pass rate ${percent(caseResult.passRate)})`
  if (attempt.timeoutStage) return `${attempt.timeoutStage} timeout (pass rate ${percent(caseResult.passRate)})`
  if (attempt.timedOut) {
    return `timeout after ${attempt.durationMs ?? 0}ms (pass rate ${percent(caseResult.passRate)})`
  }
  if (attempt.aborted) return `aborted (pass rate ${percent(caseResult.passRate)})`
  if (attempt.error) return `${attempt.error} (pass rate ${percent(caseResult.passRate)})`
  const failedChecks = (attempt.checks ?? []).filter(check => check.type !== 'judge' && !check.ok && !check.skipped)
  if (failedChecks.length > 0) {
    return `checks failed: ${failedChecks.map(check => check.type).join(', ')} (pass rate ${percent(caseResult.passRate)})`
  }
  if (Number.isInteger(attempt.exitCode) && attempt.exitCode !== 0) {
    return `agent exit ${attempt.exitCode} (pass rate ${percent(caseResult.passRate)})`
  }
  return `case failed (pass rate ${percent(caseResult.passRate)})`
}

function details(caseResult) {
  const lines = caseResult.error ? [caseResult.error] : []
  for (const attempt of caseResult.attempts) {
    lines.push(`attempt ${attempt.attempt}: ${attempt.skipped ? 'skip' : attempt.ok ? 'pass' : 'fail'}`)
    if (attempt.retry) lines.push(`  retry ${attempt.retry}, sample ${attempt.sample}`)
    if (!attempt.timedOut && !attempt.aborted && Number.isInteger(attempt.exitCode) && attempt.exitCode !== 0) {
      lines.push(`  agent exit ${attempt.exitCode}`)
    }
    if (attempt.error) lines.push(`  error: ${attempt.error}`)
    if (attempt.timeoutStage) lines.push(`  ${attempt.timeoutStage} timeout`)
    else if (attempt.timedOut) lines.push(`  timeout after ${attempt.durationMs ?? 0}ms`)
    for (const check of attempt.checks ?? []) {
      const verdict = check.skipped ? 'skip' : check.ok ? 'pass' : 'fail'
      const detail = check.detail ? `: ${String(check.detail).slice(0, 500)}` : ''
      lines.push(`  check ${check.type} ${verdict}${detail}`)
    }
  }
  return lines.join('\n').slice(0, 4000)
}

function percent(value) {
  return `${((Number.isFinite(value) ? value : 0) * 100).toFixed(0)}%`
}

function seconds(ms) {
  return (Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000).toFixed(3)
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function escapeXml(value) {
  return String(value ?? '')
    // XML 1.0 forbids most C0 controls; tool output can contain them.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '�')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}