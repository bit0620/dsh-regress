import { runSuite } from './src/runner.js'

export const name = 'dsh-regress'
export const inject = ['tools']

/**
 * Register the eval_run tool. The runner is also available as a standalone
 * CLI (`dsh-regress run eval.yml`), so the plugin stays a thin adapter.
 */
export function apply(ctx) {
  ctx.tools.register({
    name: 'eval_run',
    description:
      'Run a YAML-defined regression eval suite against DeepSeek Harness headless agents. ' +
      'Each case gets an isolated workspace, runs `dsh --profile headless --json`, then applies ' +
      'deterministic checks (command/file/json/regex) and optional LLM-judge checks. ' +
      'Returns pass/fail counts, regression ids against an optional baseline, and report paths.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        suite: {
          type: 'string',
          description: 'Path to the eval suite YAML file.',
        },
        cwd: {
          type: 'string',
          description: 'Base directory for relative suite and output paths. Defaults to the current workspace.',
        },
        repeat: {
          type: 'integer',
          description: 'Run every case N times to detect flaky behavior. Overrides the suite default.',
        },
        concurrency: {
          type: 'integer',
          description: 'Maximum number of cases to run in parallel. Overrides the suite default.',
        },
        baseline: {
          type: 'string',
          description: 'Path to a previous results.json. Adds pass-to-fail regression detection and a non-zero gate.',
        },
        caseIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Run only these case ids.',
        },
        judge: {
          type: 'boolean',
          description: 'Enable judge-type checks. Defaults to the suite setting.',
        },
        profile: {
          type: 'string',
          description: 'DSH profile to run, overriding the suite dsh.profile (useful for model matrices).',
        },
        outDir: {
          type: 'string',
          description: 'Directory for transcripts and reports. Defaults to <suite>/.dsh-eval/runs/<runId>.',
        },
      },
      required: ['suite'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string' },
          suite: { type: 'string' },
          total: { type: 'integer' },
          passed: { type: 'integer' },
          failed: { type: 'integer' },
          passRate: { type: 'number' },
          durationMs: { type: 'number' },
          timeouts: { type: 'integer' },
          tokens: { type: 'integer' },
          resultsPath: { type: 'string' },
          reportPath: { type: 'string' },
          regressions: { type: 'array', items: { type: 'string' } },
          fixed: { type: 'array', items: { type: 'string' } },
          failedCases: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'runId',
          'suite',
          'total',
          'passed',
          'failed',
          'passRate',
          'durationMs',
          'resultsPath',
          'reportPath',
          'regressions',
          'fixed',
          'failedCases',
        ],
      },
      render: (_args, value) => [{ type: 'text', text: renderSummary(value) }],
    },
    timeoutMs: 60 * 60 * 1000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (!args || typeof args.suite !== 'string' || args.suite.trim() === '') {
        throw new Error('eval_run requires a non-empty `suite` path')
      }
      if (args.repeat !== undefined && (!Number.isInteger(args.repeat) || args.repeat < 1)) {
        throw new Error('`repeat` must be a positive integer')
      }
      if (args.concurrency !== undefined && (!Number.isInteger(args.concurrency) || args.concurrency < 1)) {
        throw new Error('`concurrency` must be a positive integer')
      }
      if (args.caseIds !== undefined &&
        (!Array.isArray(args.caseIds) || args.caseIds.length === 0 ||
          args.caseIds.some(id => typeof id !== 'string' || id.trim() === ''))) {
        throw new Error('`caseIds` must be a non-empty array of strings')
      }

      const results = await runSuite(args.suite, {
        cwd: args.cwd,
        caseIds: args.caseIds,
        repeat: args.repeat,
        concurrency: args.concurrency,
        baseline: args.baseline,
        judge: args.judge,
        profile: args.profile,
        outDir: args.outDir,
      }, { signal: exec.signal })

      return {
        runId: results.runId,
        suite: results.suite.name,
        total: results.summary.total,
        passed: results.summary.passed,
        failed: results.summary.failed,
        passRate: results.summary.passRate,
        durationMs: results.durationMs,
        timeouts: results.summary.timeouts,
        tokens: results.summary.usage.totalTokens,
        resultsPath: results.paths.results,
        reportPath: results.paths.reportHtml,
        regressions: results.comparison ? results.comparison.regressions : [],
        fixed: results.comparison ? results.comparison.fixed : [],
        failedCases: results.summary.failedCases,
      }
    },
  })
}

function renderSummary(value) {
  const lines = [
    `dsh-regress: ${value.suite}`,
    `${value.passed === value.total ? 'PASS' : 'FAIL'} ${value.passed}/${value.total} passed (${(value.passRate * 100).toFixed(1)}%)`,
  ]
  if (value.failedCases.length > 0) {
    lines.push(`failed: ${value.failedCases.join(', ')}`)
  }
  if (value.regressions.length > 0) {
    lines.push(`regressions: ${value.regressions.join(', ')}`)
  }
  if (value.fixed.length > 0) {
    lines.push(`fixed: ${value.fixed.join(', ')}`)
  }
  lines.push(`time ${formatMs(value.durationMs)} · timeouts ${value.timeouts} · tokens ${value.tokens}`)
  lines.push(`report: ${value.reportPath}`)
  return lines.join('\n')
}

function formatMs(ms) {
  if (!Number.isFinite(ms)) return '—'
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
}