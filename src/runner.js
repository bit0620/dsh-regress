import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { runChecks } from './checks.js'
import { runDsh } from './dsh.js'
import { judgeAttempt } from './judge.js'
import { writeReports } from './report.js'
import { readReplay, readResults } from './replay.js'
import { loadSuiteWithSnapshot } from './suite.js'
import { copyFixture, estimateCost, resolveInside, runShell, truncate, writeFile } from './util.js'

const require = createRequire(import.meta.url)
const TOOL_VERSION = require('../package.json').version

const USAGE_KEYS = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
]

/**
 * Execute one suite and return a result object. This function never exits the
 * process: the CLI and the DSH tool decide what a failed gate means.
 */
export async function runSuite(suitePath, options = {}, hooks = {}) {
  const baseDir = path.resolve(options.cwd ?? process.cwd())
  const resolvedSuite = path.resolve(baseDir, suitePath)
  const { suite, source, snapshot } = loadSuiteWithSnapshot(resolvedSuite)
  if (options.profile) suite.dsh.profile = options.profile
  const retryTimeouts = options.retryTimeouts ?? 0
  if (!Number.isInteger(retryTimeouts) || retryTimeouts < 0 || retryTimeouts > 3) {
    throw new Error('retryTimeouts must be an integer from 0 to 3')
  }
  const repeat = options.repeat ?? suite.repeat
  const concurrency = options.concurrency ?? suite.concurrency
  const judgeEnabled = options.judge ?? suite.judge.enabled

  if (!Number.isSafeInteger(repeat) || repeat < 1 || !Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error('repeat and concurrency must be positive integers')
  }
  const config = {
    repeat,
    retryTimeouts,
    concurrency,
    judgeEnabled,
    dsh: {
      command: suite.dsh.command,
      args: suite.dsh.args,
      profile: suite.dsh.profile,
      permissionMode: suite.dsh.permissionMode,
      approvalPolicy: suite.dsh.approvalPolicy,
      timeoutMs: suite.dsh.timeoutMs,
    },
  }
  // Include resolved taskFile contents and DSH defaults, before filtering cases.
  const fingerprint = createHash('sha256').update(JSON.stringify(suite)).digest('hex')
  if (options.replay !== undefined && (options.caseIds !== undefined || options.outDir !== undefined)) {
    throw new Error('replay cannot be combined with caseIds or outDir')
  }
  const baselinePath = options.baseline ? path.resolve(baseDir, options.baseline) : undefined
  const baseline = baselinePath ? await readResults(baselinePath) : undefined
  const baselineInfo = baseline && { file: baselinePath, runId: baseline.runId ?? null }
  const replay = options.replay === undefined ? null : await readReplay(
    path.resolve(baseDir, options.replay), { suite, source, fingerprint, config, baseline: baselineInfo },
  )
  const caseIds = replay?.caseIds ?? options.caseIds
  if (caseIds !== undefined) {
    if (!Array.isArray(caseIds) || caseIds.length === 0 ||
      caseIds.some(id => typeof id !== 'string' || id.trim() === '')) {
      throw new Error('caseIds must be a non-empty array of strings')
    }
    const requested = new Set(caseIds)
    const known = new Set(suite.cases.map(item => item.id))
    const missing = [...requested].filter(id => !known.has(id))
    if (missing.length > 0) {
      throw new Error(`unknown case id${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`)
    }
    suite.cases = suite.cases.filter(item => requested.has(item.id))
  }

  const startedAt = new Date()
  const runId = makeRunId(startedAt)
  const outDir = options.outDir
    ? path.resolve(baseDir, options.outDir)
    : path.join(suite.dir, '.dsh-eval', 'runs', runId)

  if (options.outDir) {
    await fs.mkdir(outDir, { recursive: true })
  } else {
    await fs.mkdir(path.dirname(outDir), { recursive: true })
    await fs.mkdir(outDir) // Fail on a run ID collision rather than reusing evidence.
    const ignore = path.join(suite.dir, '.dsh-eval', '.gitignore')
    try {
      await fs.writeFile(ignore, 'runs/\n', { flag: 'wx' })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  await writeFile(path.join(outDir, 'suite.yml'), snapshot)

  const caseResults = await mapLimit(suite.cases, concurrency, async (caseDef, index) => {
    if (hooks.onCaseStart) hooks.onCaseStart({ caseDef, index, total: suite.cases.length })
    const result = await runCase({
      suite,
      caseDef,
      index,
      repeat,
      retryTimeouts,
      outDir,
      judgeEnabled,
      signal: hooks.signal,
    })
    if (hooks.onCaseDone) hooks.onCaseDone({ caseResult: result, index, total: suite.cases.length })
    return result
  })

  const finishedAt = new Date()
  const totals = summarize(caseResults)
  const results = {
    schemaVersion: 1,
    tool: { name: 'dsh-regress', version: TOOL_VERSION },
    runId,
    replayOf: replay?.runId ?? null,
    suite: {
      name: suite.name,
      description: suite.description,
      file: suite.file,
      fingerprint,
    },
    config,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    summary: {
      total: caseResults.length,
      passed: totals.passed,
      failed: caseResults.length - totals.passed - totals.skipped,
      skipped: totals.skipped,
      timeouts: totals.timeouts,
      timeoutsByStage: totals.timeoutsByStage,
      passRate: caseResults.length === 0 ? 0 : totals.passed / caseResults.length,
      flakyCases: caseResults.filter(item => item.flaky).map(item => item.id),
      failedCases: caseResults.filter(item => !item.ok && !item.skipped).map(item => item.id),
      usage: totals.usage,
      toolCalls: totals.toolCalls,
      toolErrors: totals.toolErrors,
      estimatedCostUsd: estimateCost(totals.usage, suite.pricing),
    },
    cases: caseResults,
    comparison: null,
    gate: { ok: true, reasons: [] },
    paths: {},
  }

  if (baseline) {
    results.baseline = baselineInfo
    results.comparison = compareBaseline(caseResults, baseline)
  }

  const gateReasons = []
  if (totals.skipped > 0) gateReasons.push(`${totals.skipped} case(s) skipped due to cancellation`)
  if (results.summary.failed > 0) {
    gateReasons.push(`${results.summary.failed} case(s) failed`)
  }
  if (
    results.comparison &&
    suite.failOnRegression &&
    results.comparison.regressions.length > 0
  ) {
    gateReasons.push(`${results.comparison.regressions.length} regression(s) against baseline`)
  }
  results.gate = { ok: gateReasons.length === 0, reasons: gateReasons }

  const resultsPath = path.join(outDir, 'results.json')
  const reportMarkdown = path.join(outDir, 'report.md')
  const reportHtml = path.join(outDir, 'report.html')
  results.paths = {
    dir: outDir,
    results: resultsPath,
    reportMarkdown,
    reportHtml,
    suiteSnapshot: path.join(outDir, 'suite.yml'),
  }

  await writeReports({ results, markdownPath: reportMarkdown, htmlPath: reportHtml })
  await writeFile(resultsPath, `${JSON.stringify(results, null, 2)}\n`)
  return results
}

async function runCase({ suite, caseDef, index, repeat, retryTimeouts, outDir, judgeEnabled, signal }) {
  const caseDir = path.join(
    outDir,
    'cases',
    `${String(index + 1).padStart(2, '0')}-${caseDef.id}`,
  )
  const attempts = []
  let error

  samples: for (let sample = 1; sample <= repeat; sample += 1) {
    if (signal?.aborted) {
      attempts.push({
        attempt: attempts.length + 1,
        sample,
        retry: 0,
        aborted: true,
        ok: false,
        skipped: true,
        error: 'run aborted before this attempt started',
        checks: [],
      })
      break
    }
    // Retries are diagnostic. Every physical attempt still counts towards the gate.
    for (let retry = 0; retry <= retryTimeouts; retry += 1) {
      let attempt
      try {
        attempt = await runAttempt({
          suite, caseDef, attemptNumber: attempts.length + 1, sample, retry,
          caseDir, judgeEnabled, signal,
        })
      } catch (cause) {
        // A later workspace or persistence error must not discard earlier evidence.
        error = cause instanceof Error ? cause.message : String(cause)
        break samples
      }
      attempts.push(attempt)
      // Repeating a turn after tool activity could duplicate external side effects.
      if (signal?.aborted || caseDef.setup.length || attempt.timeoutStage !== 'agent' ||
          attempt.error || attempt.toolCalls.length || attempt.terminalReason || attempt.finalText) break
    }
  }

  const completed = attempts.filter(attempt => !attempt.skipped)
  const passed = attempts.filter(attempt => attempt.ok).length
  const passRate = completed.length === 0 ? 0 : passed / completed.length
  const ok = error === undefined && completed.length > 0 && passed === attempts.length
  return {
    id: caseDef.id,
    ok,
    error,
    skipped: error === undefined && completed.length === 0,
    flaky: passed > 0 && passed < completed.length,
    tags: caseDef.tags,
    passRate,
    attempts,
  }
}

async function runAttempt({ suite, caseDef, attemptNumber, sample, retry, caseDir, judgeEnabled, signal }) {
  const attemptDir = path.join(caseDir, `attempt-${attemptNumber}`)
  const workDir = path.join(attemptDir, 'work')
  await fs.rm(attemptDir, { recursive: true, force: true })
  await fs.mkdir(workDir, { recursive: true })

  const env = { ...suite.dsh.env, ...caseDef.env }

  if (caseDef.fixture) {
    const fixture = path.resolve(suite.dir, caseDef.fixture)
    await copyFixture(fixture, workDir)
  }
  for (const [relative, content] of Object.entries(caseDef.files)) {
    await writeFile(resolveInside(workDir, relative), content)
  }

  const attemptStart = Date.now()
  const setupChecks = []
  for (const command of caseDef.setup) {
    const startedAt = Date.now()
    const result = await runShell(command, {
      cwd: workDir,
      env,
      timeoutMs: caseDef.timeoutMs ?? suite.dsh.timeoutMs,
      signal,
    })
    setupChecks.push({
      command,
      ok: !result.timedOut && !result.aborted && result.exitCode === 0,
      exitCode: result.exitCode,
      error: result.error?.message,
      timedOut: result.timedOut,
      aborted: result.aborted,
      durationMs: Date.now() - startedAt,
      output: truncate([result.stdout, result.stderr].filter(Boolean).join('\n'), 2000),
    })
    if (!setupChecks[setupChecks.length - 1].ok) break
  }
  const setupOk = setupChecks.every(item => item.ok)

  const attempt = {
    attempt: attemptNumber,
    sample,
    retry,
    timeoutStage: null,
    ok: false,
    skipped: false,
    setupOk,
    setup: setupChecks,
    exitCode: null,
    timedOut: false,
    aborted: false,
    durationMs: 0,
    usage: emptyUsage(),
    toolCalls: [],
    toolErrorCount: 0,
    finalText: '',
    terminalReason: null,
    checks: [],
    error: null,
  }

  if (!setupOk) {
    const last = setupChecks.at(-1)
    attempt.timedOut = last.timedOut
    attempt.aborted = last.aborted
    if (last.timedOut) attempt.timeoutStage = 'setup'
    attempt.durationMs = Date.now() - attemptStart
    if (last.error) attempt.error = last.error
    else if (last.aborted) attempt.error = 'setup aborted'
    else if (!last.timedOut) attempt.error = `setup exit ${last.exitCode}`
    await persistAttempt(attemptDir, attempt, '', '')
    return attempt
  }
  if (signal?.aborted) {
    attempt.aborted = true
    attempt.skipped = true
    attempt.durationMs = Date.now() - attemptStart
    attempt.error = 'run aborted before the agent started'
    await persistAttempt(attemptDir, attempt, '', '')
    return attempt
  }

  let run
  try {
    run = await runDsh({
      task: caseDef.task,
      cwd: workDir,
      dsh: suite.dsh,
      env,
      signal,
      timeoutMs: caseDef.timeoutMs ?? suite.dsh.timeoutMs,
    })
  } catch (error) {
    attempt.durationMs = Date.now() - attemptStart
    attempt.error = error instanceof Error ? error.message : String(error)
    await persistAttempt(attemptDir, attempt, '', '')
    return attempt
  }

  const { process: processResult, summary } = run
  attempt.exitCode = processResult.exitCode
  attempt.timedOut = processResult.timedOut
  attempt.aborted = processResult.aborted
  if (attempt.timedOut) attempt.timeoutStage = 'agent'
  attempt.usage = summary.usage
  attempt.toolCalls = summary.toolCalls
  attempt.toolErrorCount = summary.toolErrorCount
  attempt.finalText = truncate(summary.finalText || summary.streamedText, 16_000)
  attempt.terminalReason = summary.terminalReason
  if (processResult.error) attempt.error = processResult.error.message

  if (!attempt.timedOut && !attempt.aborted) {
    const context = {
      workDir,
      finalText: attempt.finalText,
      env,
      signal,
      judgeEnabled,
      judgeMinScore: suite.judge.minScore,
      judge: check => judgeAttempt({
        check,
        suite,
        caseDef,
        attempt,
        workDir,
        caseDir: attemptDir,
        env,
        signal,
      }),
    }
    attempt.checks = await runChecks(caseDef.checks, context)
    addJudgeUsage(attempt, attempt.checks)
    if (attempt.checks.some(check => check.type !== 'judge' && check.timedOut)) {
      attempt.timedOut = true
      attempt.timeoutStage = 'check'
    }
    attempt.aborted = signal?.aborted || attempt.checks.some(check => check.aborted)
  }

  attempt.durationMs = Date.now() - attemptStart
  attempt.ok =
    !attempt.timedOut &&
    !attempt.aborted &&
    !processResult.error && processResult.exitCode !== null &&
    (!suite.requireExitZero || processResult.exitCode === 0) &&
    attempt.checks.every(check => check.type === 'judge' || check.ok || check.skipped)

  await persistAttempt(attemptDir, attempt, processResult.stdout, processResult.stderr)
  return attempt
}

async function persistAttempt(attemptDir, attempt, stdout, stderr) {
  await writeFile(path.join(attemptDir, 'transcript.jsonl'), stdout)
  await writeFile(path.join(attemptDir, 'stderr.log'), stderr)
  const meta = { ...attempt }
  await writeFile(path.join(attemptDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
}

function addJudgeUsage(attempt, checks) {
  for (const check of checks) {
    if (!check.usage) continue
    for (const key of USAGE_KEYS) {
      const value = check.usage[key]
      if (typeof value === 'number' && Number.isFinite(value)) {
        attempt.usage[key] = (attempt.usage[key] ?? 0) + value
      }
    }
  }
}

function summarize(caseResults) {
  const usage = emptyUsage()
  let toolCalls = 0
  let toolErrors = 0
  const timeoutsByStage = { setup: 0, agent: 0, check: 0 }
  let skipped = 0
  let passed = 0

  for (const caseResult of caseResults) {
    if (caseResult.skipped) skipped += 1
    if (caseResult.ok) passed += 1
    for (const attempt of caseResult.attempts) {
      if (attempt.skipped) continue
      for (const key of USAGE_KEYS) {
        const value = attempt.usage?.[key]
        if (typeof value === 'number' && Number.isFinite(value)) usage[key] += value
      }
      toolCalls += attempt.toolCalls?.length ?? 0
      toolErrors += attempt.toolErrorCount ?? 0
      if (attempt.timedOut) timeoutsByStage[attempt.timeoutStage] += 1
    }
  }

  const timeouts = timeoutsByStage.setup + timeoutsByStage.agent + timeoutsByStage.check
  return { passed, skipped, timeouts, timeoutsByStage, usage, toolCalls, toolErrors }
}

function emptyUsage() {
  const usage = {}
  for (const key of USAGE_KEYS) usage[key] = 0
  return usage
}

export function compareBaseline(currentCases, baseline) {
  const baselineCases = Array.isArray(baseline?.cases) ? baseline.cases : []
  const previous = new Map(baselineCases.map(item => [item.id, item]))
  const current = new Map(currentCases.map(item => [item.id, item]))

  const regressions = []
  const fixed = []
  const newCases = []
  const missingCases = []

  for (const [id, caseResult] of current) {
    const prior = previous.get(id)
    if (!prior) {
      newCases.push(id)
      continue
    }
    if (prior.ok === true && caseResult.ok !== true) regressions.push(id)
    if (prior.ok !== true && caseResult.ok === true) fixed.push(id)
  }
  for (const id of previous.keys()) {
    if (!current.has(id)) missingCases.push(id)
  }

  return {
    baselineRunId: baseline?.runId ?? null,
    regressions,
    fixed,
    newCases,
    missingCases,
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let nextIndex = 0
  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    async () => {
      while (true) {
        const index = nextIndex
        nextIndex += 1
        if (index >= items.length) return
        try {
          results[index] = await worker(items[index], index)
        } catch (error) {
          results[index] = {
            id: items[index]?.id ?? `case-${index + 1}`,
            ok: false,
            skipped: false,
            flaky: false,
            tags: items[index]?.tags ?? [],
            passRate: 0,
            attempts: [],
            error: error instanceof Error ? error.message : String(error),
          }
        }
      }
    },
  )
  await Promise.all(workers)
  return results
}

function makeRunId(date) {
  const stamp = date.toISOString().replace(/[-:T]/g, '').slice(0, 14)
  return `${stamp}-${randomBytes(3).toString('hex')}`
}