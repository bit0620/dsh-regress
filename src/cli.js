import fs from 'node:fs'
import path from 'node:path'
import { renderJUnit } from './junit.js'
import { runSuite } from './runner.js'
import { formatDuration, writeFile } from './util.js'

const VERSION = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version

export async function main(argv) {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    printHelp()
    return
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    process.stdout.write(`dsh-regress ${VERSION}\n`)
    return
  }

  const [command, ...rest] = argv
  switch (command) {
    case 'run':
      return runCommand(rest)
    case 'init':
      return initCommand(rest)
    default:
      throw new Error(`unknown command "${command}". Run dsh-regress --help.`)
  }
}

async function runCommand(argv) {
  const controller = new AbortController()
  const interrupt = () => controller.abort(130)
  const terminate = () => controller.abort(143)
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  try {
    await executeRun(argv, controller.signal)
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
    if (controller.signal.aborted) process.exitCode = controller.signal.reason
  }
}

async function executeRun(argv, signal) {
  const { flags, positional } = parseFlags(argv)
  const switches = ['judge', 'quiet', 'json', 'allow-fail']
  const options = ['cwd', 'case', 'out', 'replay', 'retry-timeouts', 'baseline', 'repeat',
    'concurrency', 'profile', 'lang', 'junit']
  for (const [name, value] of Object.entries(flags)) {
    if (switches.includes(name)) {
      if (value === 'true' || value === 'false') flags[name] = value === 'true'
      if (typeof flags[name] !== 'boolean') throw new Error(`--${name} needs a boolean`)
    } else if (!options.includes(name)) {
      throw new Error(`unknown run option --${name}`)
    } else if (typeof value !== 'string' || !value.trim()) {
      throw new Error(name === 'junit' ? '--junit needs a path' : `--${name} needs a value`)
    }
  }
  if (positional.length > 1) throw new Error('run needs exactly one suite path')
  const suite = positional[0]
  if (!suite) throw new Error('run needs a suite path: dsh-regress run eval.yml')

  const cwd = flags.cwd ? path.resolve(flags.cwd) : process.cwd()
  const caseIds = flags.case === undefined ? undefined : parseCaseIds(flags.case)
  if (flags.replay !== undefined && (caseIds || flags.out !== undefined || flags.junit !== undefined)) {
    throw new Error('--replay needs results.json and cannot be combined with --case, --out or --junit')
  }
  const retries = flags['retry-timeouts']
  if (retries !== undefined && !/^[0-3]$/.test(retries)) {
    throw new Error('--retry-timeouts needs an integer from 0 to 3')
  }
  const results = await runSuite(suite, {
    cwd,
    caseIds,
    replay: flags.replay,
    retryTimeouts: Number(retries ?? 0),
    outDir: flags.out,
    baseline: flags.baseline,
    repeat: integerFlag(flags.repeat, '--repeat'),
    concurrency: integerFlag(flags.concurrency, '--concurrency'),
    judge: flags.judge,
    profile: flags.profile,
    lang: flags.lang,
  }, {
    signal,
    onCaseStart: ({ caseDef, index, total }) => {
      if (flags.quiet) return
      process.stderr.write(`[${index + 1}/${total}] ${caseDef.id} …\n`)
    },
    onCaseDone: ({ caseResult }) => {
      if (flags.quiet) return
      const verdict = caseResult.skipped ? 'SKIP' : caseResult.ok ? 'PASS' : caseResult.flaky ? 'FLAKY' : 'FAIL'
      const attempts = caseResult.attempts.length
      process.stderr.write(`      ${verdict} ${caseResult.id} (${attempts} attempt${attempts === 1 ? '' : 's'})\n`)
    },
  })

  if (flags.junit !== undefined) {
    const junitPath = path.resolve(cwd, flags.junit)
    await writeFile(junitPath, renderJUnit(results))
    results.paths.junit = junitPath
  }

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(selectSummary(results), null, 2)}\n`)
  } else {
    printSummary(results)
  }

  if (!results.gate.ok && flags['allow-fail'] !== true) {
    process.exitCode = 1
  }
}

async function initCommand(argv) {
  const { flags, positional } = parseFlags(argv)
  const target = path.resolve(positional[0] ?? 'dsh-regress-demo')
  const force = flags.force === true

  const files = {
    'eval.yml': `name: hello-regression
description: A tiny suite that proves dsh-regress is wired correctly.
dsh:
  command: dsh
  profile: headless
  permissionMode: workspace-write
  approvalPolicy: never
  timeoutMs: 180000
cases:
  - id: fix-add
    fixture: fixtures/hello
    task: |
      Fix the bug in src/math.js so that \`node test.js\` exits 0.
      Do not change test.js.
    checks:
      - type: command
        run: node test.js
        expectExit: 0
      - type: file_contains
        path: src/math.js
        text: "return a + b"
`,
    'fixtures/hello/package.json': `{
  "name": "hello-fixture",
  "private": true,
  "type": "module"
}
`,
    'fixtures/hello/src/math.js': `export function add(a, b) {
  return a - b
}
`,
    'fixtures/hello/test.js': `import { add } from './src/math.js'

if (add(2, 3) !== 5) {
  console.error('add(2, 3) must be 5')
  process.exit(1)
}

console.log('ok')
`,
  }

  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(target, relative)
    if (fs.existsSync(file) && !force) {
      throw new Error(`${file} already exists; pass --force to overwrite`)
    }
    await writeFile(file, content)
  }

  process.stdout.write(`Created ${target}\n\nNext:\n  dsh-regress run ${path.join(target, 'eval.yml')}\n`)
}

function selectSummary(results) {
  return {
    runId: results.runId,
    replayOf: results.replayOf,
    suite: results.suite,
    durationMs: results.durationMs,
    summary: results.summary,
    comparison: results.comparison,
    gate: results.gate,
    paths: results.paths,
  }
}

function printSummary(results) {
  const { summary } = results
  const verdict = results.gate.ok ? 'PASS' : 'FAIL'
  process.stdout.write(`\n${verdict} ${summary.passed}/${summary.total} cases passed (${(summary.passRate * 100).toFixed(1)}%)\n`)
  process.stdout.write(
    `time ${formatDuration(results.durationMs)} · tools ${summary.toolCalls} · timeouts ${summary.timeouts} · tokens ${summary.usage.totalTokens}` +
    (summary.estimatedCostUsd !== null ? ` · ~$${summary.estimatedCostUsd.toFixed(4)}` : '') +
    '\n',
  )
  if (results.replayOf) process.stdout.write(`replay of: ${results.replayOf}\n`)
  if (summary.failedCases.length > 0) {
    process.stdout.write(`failed: ${summary.failedCases.join(', ')}\n`)
  }
  if (results.comparison) {
    const { regressions, fixed } = results.comparison
    process.stdout.write(`regressions: ${regressions.length === 0 ? 'none' : regressions.join(', ')}\n`)
    process.stdout.write(`fixed: ${fixed.length === 0 ? 'none' : fixed.join(', ')}\n`)
  }
  if (results.gate.reasons.length > 0) {
    for (const reason of results.gate.reasons) process.stdout.write(`gate: ${reason}\n`)
  }
  process.stdout.write(`\nreport  ${results.paths.reportHtml}\n`)
  process.stdout.write(`results ${results.paths.results}\n`)
  if (results.paths.junit) process.stdout.write(`junit   ${results.paths.junit}\n`)
}

function parseFlags(argv) {
  const flags = Object.create(null)
  const positional = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') {
      positional.push(...argv.slice(index + 1))
      break
    }
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    let name = arg.slice(2)
    let value = true
    if (name.startsWith('no-')) {
      name = name.slice(3)
      value = false
    } else if (name.includes('=')) {
      const at = name.indexOf('=')
      value = name.slice(at + 1)
      name = name.slice(0, at)
    } else if (index + 1 < argv.length && !argv[index + 1].startsWith('--')) {
      value = argv[index + 1]
      index += 1
    }
    if (Object.hasOwn(flags, name)) throw new Error(`duplicate option --${name}`)
    flags[name] = value
  }
  return { flags, positional }
}

function parseCaseIds(value) {
  if (value === true || typeof value !== 'string') {
    throw new Error('--case needs comma-separated case ids')
  }
  const ids = value.split(',').map(id => id.trim()).filter(Boolean)
  if (ids.length === 0) throw new Error('--case needs at least one case id')
  return ids
}

function integerFlag(value, label) {
  if (value === undefined) return undefined
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${label} must be a positive integer`)
  }
  return number
}

function printHelp() {
  process.stdout.write(`dsh-regress ${VERSION} — regression testing for DeepSeek Harness agents

Usage:
  dsh-regress run <suite.yml> [options]
  dsh-regress init [dir] [--force]
  dsh-regress --version

Options for run:
  --cwd <dir>           Base directory for relative paths (default: cwd)
  --out <dir>           Output directory (default: <suite>/.dsh-eval/runs/<runId>)
  --baseline <file>     Previous results.json for regression gating
  --case <ids>          Run only comma-separated case ids
  --replay <file>       Rerun failed ids from results.json (same suite and options)
  --retry-timeouts <n>  Extra agent attempts without setup (0-3, default 0; failures still gate)
  --repeat <n>          Run every case n times
  --concurrency <n>     Run up to n cases in parallel
  --no-judge            Skip judge-type checks
  --profile <name>      DSH profile override (useful for model matrices)
  --json                Print a machine-readable summary
  --junit <file>        Also write a JUnit XML report
  --allow-fail          Exit 0 even when the gate fails
  --quiet               Suppress per-case progress
  --lang <en|zh>        Report language (reserved)
  -h, --help            Show this help
  -v, --version         Show the version

Suite shape:
  name: string
  dsh: { command, profile, permissionMode, approvalPolicy, timeoutMs, env }
  repeat, concurrency, pricing, judge
  cases:
    - id, task | taskFile, fixture?, files?, setup?, checks[]

Check types:
  command, file_exists, file_contains, file_not_contains,
  file_matches, json, regex, judge

Examples:
  dsh-regress init demo
  dsh-regress run demo/eval.yml
  dsh-regress run eval.yml --baseline .dsh-eval/runs/prev/results.json
`)
}