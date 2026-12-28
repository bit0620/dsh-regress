import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export async function readResults(file) {
  const raw = await fs.readFile(file, 'utf8')
  let results
  try {
    results = JSON.parse(raw)
  } catch {
    // Node's SyntaxError may contain part of the transcript.
    throw new Error('invalid JSON in previous results')
  }
  if (!Array.isArray(results?.cases)) throw new Error('invalid results: missing cases')
  return results
}

// Previous reports are data only. Never run commands or follow paths from them.
export async function readReplay(file, { suite, source, fingerprint, config, baseline }) {
  const previous = await readResults(file)
  if (previous?.tool?.name !== 'dsh-regress' || previous.schemaVersion !== 1 ||
      typeof previous.runId !== 'string' || !/^\d{8}T?\d{6}-[a-f0-9]{6}$/.test(previous.runId) ||
      !previous.config) {
    throw new Error('invalid replay results')
  }
  if (previous.suite?.file !== suite.file || previous.suite.name !== suite.name) {
    throw new Error('replay needs the original suite path and name')
  }
  if (previous.suite.fingerprint === undefined) {
    // v0.1.13 saved the original suite beside results.json, without a fingerprint.
    const snapshot = await fs.readFile(path.join(path.dirname(file), 'suite.yml'), 'utf8')
    if (snapshot !== source) throw new Error('replay suite differs from the original snapshot')
  } else if (previous.suite.fingerprint !== fingerprint) {
    throw new Error('replay suite or profile changed')
  }
  if (!isDeepStrictEqual(previous.baseline, baseline)) {
    throw new Error('replay needs the same baseline file and run ID')
  }
  const priorConfig = { retryTimeouts: 0, ...previous.config }
  // JSON omits undefined permission/approval fields.
  if (!isDeepStrictEqual(priorConfig, JSON.parse(JSON.stringify(config)))) {
    throw new Error('replay options differ: match profile, judge, concurrency, repeat and retry settings')
  }

  const seen = new Set()
  const caseIds = []
  for (const item of previous.cases) {
    if (typeof item?.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.id) ||
        seen.has(item.id) || typeof item.ok !== 'boolean' ||
        (item.skipped !== undefined && typeof item.skipped !== 'boolean')) {
      throw new Error('invalid case in replay results')
    }
    seen.add(item.id)
    if (!item.ok && !item.skipped) caseIds.push(item.id)
  }
  if (!caseIds.length) throw new Error('no failed cases to replay')
  return { runId: previous.runId, caseIds }
}
