import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'

const CHECK_TYPES = new Set([
  'command',
  'file_exists',
  'file_contains',
  'file_not_contains',
  'file_matches',
  'file_sha256',
  'json',
  'regex',
  'judge',
])

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Load and validate an eval suite. Relative paths in the suite resolve against
 * the suite file, never the process cwd.
 */
export function loadSuite(filePath) {
  return loadSuiteWithSnapshot(filePath).suite
}

export function loadSuiteWithSnapshot(filePath) {
  const absolute = path.resolve(filePath)
  const dir = path.dirname(absolute)
  if (!fs.existsSync(absolute)) {
    throw new Error(`suite not found: ${absolute}`)
  }

  const source = fs.readFileSync(absolute, 'utf8')
  let document
  try {
    document = YAML.parse(source)
  } catch (error) {
    throw new Error(`cannot parse suite ${absolute}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error(`suite ${absolute} must be a YAML mapping`)
  }

  const suite = {
    name: requireString(document.name, 'suite.name'),
    description: typeof document.description === 'string' ? document.description : '',
    file: absolute,
    dir,
    dsh: normalizeDsh(document.dsh),
    judge: normalizeJudge(document.judge),
    pricing: normalizePricing(document.pricing),
    repeat: positiveInteger(document.repeat, 1, 'suite.repeat'),
    concurrency: positiveInteger(document.concurrency, 1, 'suite.concurrency'),
    requireExitZero: document.requireExitZero !== false,
    failOnRegression: document.failOnRegression !== false,
    cases: [],
  }

  if (!Array.isArray(document.cases) || document.cases.length === 0) {
    throw new Error(`suite ${absolute} must declare at least one case`)
  }

  const seen = new Set()
  suite.cases = document.cases.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`suite.cases[${index}] must be a mapping`)
    }
    const id = requireString(raw.id, `suite.cases[${index}].id`)
    if (!ID_PATTERN.test(id)) {
      throw new Error(`case id "${id}" must match ${ID_PATTERN}`)
    }
    if (seen.has(id)) {
      throw new Error(`duplicate case id "${id}"`)
    }
    seen.add(id)

    const task = resolveTask(raw, dir, id)
    const checks = normalizeChecks(raw.checks, id)
    const fixture = raw.fixture === undefined ? undefined : requireString(raw.fixture, `case ${id}.fixture`)
    if (fixture !== undefined) {
      const fixturePath = path.resolve(dir, fixture)
      if (!fs.existsSync(fixturePath)) {
        throw new Error(`case "${id}" fixture does not exist: ${fixturePath}`)
      }
    }

    const files = raw.files === undefined ? {} : normalizeFiles(raw.files, id)
    const setup = raw.setup === undefined ? [] : normalizeStringArray(raw.setup, `case ${id}.setup`)
    const env = raw.env === undefined ? {} : normalizeEnv(raw.env, `case ${id}.env`)

    return {
      id,
      task,
      fixture,
      files,
      setup,
      checks,
      env,
      repeat: raw.repeat === undefined ? undefined : positiveInteger(raw.repeat, undefined, `case ${id}.repeat`),
      timeoutMs: raw.timeoutMs === undefined ? undefined : positiveInteger(raw.timeoutMs, undefined, `case ${id}.timeoutMs`),
      tags: raw.tags === undefined ? [] : normalizeStringArray(raw.tags, `case ${id}.tags`),
    }
  })

  // Keep the original text where possible, but do not persist explicit env values.
  let snapshot = source
  if (document.dsh?.env || document.cases.some(item => item.env)) {
    delete document.dsh?.env
    for (const item of document.cases) delete item.env
    snapshot = YAML.stringify(document)
  }
  return { suite, source, snapshot }
}

function normalizeDsh(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const command = value.command ?? process.env.DSH_BIN ?? 'dsh'
  if (Array.isArray(command)) {
    if (command.length === 0 || command.some(part => typeof part !== 'string' || part === '')) {
      throw new Error('dsh.command array must contain non-empty strings')
    }
  } else if (typeof command !== 'string' || command.trim() === '') {
    throw new Error('dsh.command must be a non-empty string or array')
  }

  return {
    command,
    args: value.args === undefined ? [] : normalizeStringArray(value.args, 'dsh.args'),
    profile: value.profile ?? 'headless',
    permissionMode: value.permissionMode === null ? undefined : value.permissionMode ?? 'workspace-write',
    approvalPolicy: value.approvalPolicy === null ? undefined : value.approvalPolicy ?? 'never',
    timeoutMs: positiveInteger(value.timeoutMs, 180_000, 'dsh.timeoutMs'),
    env: value.env === undefined ? {} : normalizeEnv(value.env, 'dsh.env'),
  }
}

function normalizeJudge(raw) {
  if (raw === false) return { enabled: false, minScore: 4, timeoutMs: 120_000 }
  if (raw === true || raw === undefined) return { enabled: true, minScore: 4, timeoutMs: 120_000 }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('suite.judge must be a boolean or a mapping')
  }
  const score = raw.minScore === undefined ? 4 : Number(raw.minScore)
  if (!Number.isFinite(score) || score < 1 || score > 5) {
    throw new Error('suite.judge.minScore must be between 1 and 5')
  }
  return {
    enabled: raw.enabled !== false,
    minScore: score,
    timeoutMs: positiveInteger(raw.timeoutMs, 120_000, 'suite.judge.timeoutMs'),
  }
}

function normalizePricing(raw) {
  if (raw === undefined) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('suite.pricing must be a mapping')
  }
  const pricing = {}
  for (const [key, value] of Object.entries(raw)) {
    const number = Number(value)
    if (!Number.isFinite(number) || number < 0) {
      throw new Error(`suite.pricing.${key} must be a non-negative number`)
    }
    pricing[key] = number
  }
  return pricing
}

function resolveTask(raw, dir, id) {
  if (typeof raw.task === 'string' && raw.task.trim() !== '') return raw.task
  if (typeof raw.taskFile === 'string' && raw.taskFile.trim() !== '') {
    const file = path.resolve(dir, raw.taskFile)
    if (!fs.existsSync(file)) throw new Error(`case "${id}" taskFile does not exist: ${file}`)
    const task = fs.readFileSync(file, 'utf8').trim()
    if (task === '') throw new Error(`case "${id}" taskFile is empty: ${file}`)
    return task
  }
  throw new Error(`case "${id}" needs a non-empty task or taskFile`)
}

function normalizeChecks(raw, id) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`case "${id}" needs at least one check`)
  }
  return raw.map((check, index) => {
    if (!check || typeof check !== 'object' || Array.isArray(check)) {
      throw new Error(`case "${id}" checks[${index}] must be a mapping`)
    }
    if (!CHECK_TYPES.has(check.type)) {
      throw new Error(`case "${id}" checks[${index}] has unknown type "${check.type}"`)
    }
    if (check.type === 'command' && (typeof check.run !== 'string' || check.run.trim() === '')) {
      throw new Error(`case "${id}" checks[${index}] command needs a non-empty run`)
    }
    if (check.type === 'judge' && (typeof check.rubric !== 'string' || check.rubric.trim() === '')) {
      throw new Error(`case "${id}" checks[${index}] judge needs a non-empty rubric`)
    }
    if (['file_exists', 'file_contains', 'file_not_contains', 'file_matches', 'file_sha256', 'json'].includes(check.type)) {
      if (typeof check.path !== 'string' || check.path.trim() === '') {
        throw new Error(`case "${id}" checks[${index}] needs a non-empty path`)
      }
    }
    if (['file_contains', 'file_not_contains'].includes(check.type) && typeof check.text !== 'string') {
      throw new Error(`case "${id}" checks[${index}] needs text`)
    }
    if (check.type === 'file_matches' && typeof check.pattern !== 'string') {
      throw new Error(`case "${id}" checks[${index}] needs pattern`)
    }
    if (check.type === 'file_sha256' && !/^[a-f0-9]{64}$/i.test(check.sha256 ?? '')) {
      throw new Error(`case "${id}" checks[${index}] needs a 64-character sha256`)
    }
    if (check.type === 'regex' && typeof check.pattern !== 'string') {
      throw new Error(`case "${id}" checks[${index}] needs pattern`)
    }
    if (check.type === 'json' && typeof check.pathExpr !== 'string') {
      throw new Error(`case "${id}" checks[${index}] needs pathExpr`)
    }
    if (check.type === 'json' && !('equals' in check)) {
      throw new Error(`case "${id}" checks[${index}] needs equals`)
    }
    if (check.type === 'command' && check.timeoutMs !== undefined) {
      const timeoutMs = positiveInteger(check.timeoutMs, undefined, `case ${id} checks[${index}].timeoutMs`)
      return { ...check, timeoutMs }
    }
    return { ...check }
  })
}

function normalizeFiles(raw, id) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`case "${id}".files must be a mapping of path to content`)
  }
  const files = {}
  for (const [file, content] of Object.entries(raw)) {
    if (typeof content !== 'string') {
      throw new Error(`case "${id}".files["${file}"] must be a string`)
    }
    files[file] = content
  }
  return files
}

function normalizeEnv(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label} must be a mapping`)
  }
  const env = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      env[key] = String(value)
    } else {
      throw new Error(`${label}.${key} must be a scalar`)
    }
  }
  return env
}

function normalizeStringArray(raw, label) {
  if (!Array.isArray(raw) || raw.some(item => typeof item !== 'string')) {
    throw new Error(`${label} must be an array of strings`)
  }
  return [...raw]
}

function requireString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be a non-empty string`)
  }
  return value
}

function positiveInteger(value, fallback, label) {
  if (value === undefined) return fallback
  const number = Number(value)
  if (label.endsWith('timeoutMs') && number > 2_147_483_647) {
    throw new Error(`${label} exceeds the Node timer limit`)
  }
  if (!Number.isSafeInteger(number) || number < 1 || !['number', 'string'].includes(typeof value)) {
    throw new Error(`${label} must be a positive integer`)
  }
  return number
}