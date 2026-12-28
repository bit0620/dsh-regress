import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { resolveInside, runShell } from './util.js'

/**
 * Run every check in order. Checks never short-circuit: a case report should
 * show all the evidence that failed, not only the first failure.
 */
export async function runChecks(checks, context) {
  const results = []
  for (const check of checks) {
    if (context.signal?.aborted) break
    const startedAt = Date.now()
    try {
      const outcome = await runCheck(check, context)
      results.push({
        type: check.type,
        ok: outcome.ok,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut === true,
        aborted: outcome.aborted === true,
        skipped: outcome.skipped === true,
        detail: outcome.detail ?? '',
        usage: outcome.usage,
        durationMs: Date.now() - startedAt,
      })
    } catch (error) {
      results.push({
        type: check.type,
        ok: false,
        skipped: false,
        detail: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
      })
    }
  }
  return results
}

async function runCheck(check, context) {
  switch (check.type) {
    case 'command':
      return checkCommand(check, context)
    case 'file_exists':
      return checkFileExists(check, context)
    case 'file_contains':
      return checkFileContains(check, context, false)
    case 'file_not_contains':
      return checkFileContains(check, context, true)
    case 'file_matches':
      return checkFileMatches(check, context)
    case 'file_sha256':
      return checkFileSha256(check, context)
    case 'json':
      return checkJson(check, context)
    case 'regex':
      return checkRegex(check, context)
    case 'judge':
      return checkJudge(check, context)
    default:
      throw new Error(`unknown check type: ${check.type}`)
  }
}

async function checkCommand(check, context) {
  const timeoutMs = check.timeoutMs ?? 120_000
  const result = await runShell(check.run, {
    cwd: context.workDir,
    env: context.env,
    timeoutMs,
    signal: context.signal,
  })
  const expected = check.expectExit ?? 0
  let ok = !result.timedOut && !result.aborted && result.exitCode === expected
  if (ok && typeof check.stdoutContains === 'string') {
    ok = result.stdout.includes(check.stdoutContains)
  }
  if (ok && typeof check.stdoutNotContains === 'string') {
    ok = !result.stdout.includes(check.stdoutNotContains)
  }

  let observed = result.error?.message ?? `exit ${result.exitCode}`
  if (result.timedOut || result.aborted) {
    observed = result.timedOut ? `timed out after ${timeoutMs}ms` : 'aborted'
    if (result.error) observed += ` (${result.error.message})`
  }
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
  return {
    ok,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    aborted: result.aborted,
    detail: `${check.run} -> ${observed}${output ? `\n${preview(output, 1200)}` : ''}`,
  }
}

async function checkFileExists(check, context) {
  const target = resolveInside(context.workDir, check.path)
  try {
    await fs.stat(target)
    return { ok: true, detail: `${check.path} exists` }
  } catch {
    return { ok: false, detail: `${check.path} does not exist` }
  }
}

async function checkFileContains(check, context, negate) {
  const target = resolveInside(context.workDir, check.path)
  let content
  try {
    content = await fs.readFile(target, 'utf8')
  } catch {
    return { ok: false, detail: `${check.path} could not be read` }
  }
  const matched = check.regex === true
    ? new RegExp(check.text, check.flags ?? '').test(content)
    : content.includes(check.text)
  const ok = negate ? !matched : matched
  return {
    ok,
    detail: `${check.path} ${matched ? 'contains' : 'does not contain'} ${JSON.stringify(check.text)}`,
  }
}

async function checkFileSha256(check, context) {
  const target = resolveInside(context.workDir, check.path)
  let content
  try {
    content = await fs.readFile(target)
  } catch {
    return { ok: false, detail: `${check.path} could not be read` }
  }
  const bytes = check.raw === true
    ? content
    : Buffer.from(content.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
  const actual = createHash('sha256').update(bytes).digest('hex')
  const expected = String(check.sha256).toLowerCase()
  return {
    ok: actual === expected,
    detail: `${check.path} sha256 ${actual} (expected ${expected})`,
  }
}

async function checkFileMatches(check, context) {
  const target = resolveInside(context.workDir, check.path)
  let content
  try {
    content = await fs.readFile(target, 'utf8')
  } catch {
    return { ok: false, detail: `${check.path} could not be read` }
  }
  const regex = new RegExp(check.pattern, check.flags ?? '')
  const match = regex.exec(content)
  return {
    ok: match !== null,
    detail: match
      ? `${check.path} matched ${JSON.stringify(match[0])} at index ${match.index}`
      : `${check.path} did not match /${check.pattern}/`,
  }
}

async function checkJson(check, context) {
  const target = resolveInside(context.workDir, check.path)
  let parsed
  try {
    parsed = JSON.parse(await fs.readFile(target, 'utf8'))
  } catch (error) {
    return { ok: false, detail: `${check.path} is not valid JSON: ${error.message}` }
  }
  const actual = readPath(parsed, check.pathExpr)
  const ok = isDeepStrictEqual(actual, check.equals)
  return {
    ok,
    detail: `${check.path}:${check.pathExpr} = ${preview(JSON.stringify(actual), 800)}` +
      (ok ? '' : `, expected ${preview(JSON.stringify(check.equals), 800)}`),
  }
}

async function checkRegex(check, context) {
  let text = context.finalText
  if (typeof check.path === 'string' && check.path !== '') {
    try {
      text = await fs.readFile(resolveInside(context.workDir, check.path), 'utf8')
    } catch {
      return { ok: false, detail: `${check.path} could not be read` }
    }
  }
  const regex = new RegExp(check.pattern, check.flags ?? '')
  const match = regex.exec(text)
  const found = match !== null
  const ok = check.negate === true ? !found : found
  return {
    ok,
    detail: found
      ? `matched ${JSON.stringify(preview(match[0], 300))}`
      : `no match for /${check.pattern}/`,
  }
}

async function checkJudge(check, context) {
  if (!context.judgeEnabled) {
    return { ok: true, skipped: true, detail: 'judge disabled for this run' }
  }
  const result = await context.judge(check)
  const threshold = check.minScore ?? context.judgeMinScore
  return {
    ok: result.score >= threshold,
    timedOut: result.timedOut,
    aborted: result.aborted,
    detail: `score ${result.score}/5 (threshold ${threshold}): ${result.reason}`,
    usage: result.usage,
  }
}

function readPath(value, expression) {
  const tokens = expression
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(token => token !== '')
  let current = value
  for (const token of tokens) {
    if (current === null || current === undefined) return undefined
    current = current[token]
  }
  return current
}

export function preview(value, max) {
  if (typeof value !== 'string') return value
  return value.length > max ? `${value.slice(0, max)}… (${value.length} chars)` : value
}