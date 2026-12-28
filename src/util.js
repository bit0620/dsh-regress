import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import spawn from 'cross-spawn'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/** Normalize a command declared as a string or an argv array. */
export function splitCommand(command) {
  if (Array.isArray(command)) {
    if (command.length === 0 || command.some(part => typeof part !== 'string')) {
      throw new Error('command array must contain at least one non-empty string')
    }
    return { file: command[0], prefix: command.slice(1) }
  }
  if (typeof command !== 'string' || command.trim() === '') {
    throw new Error('command must be a non-empty string or array of strings')
  }
  return { file: command, prefix: [] }
}

/**
 * Run a child process with a hard timeout and cooperative cancellation.
 * Returns stdout/stderr as strings (bounded), never rejects on a non-zero exit.
 */
export function runProcess({
  command,
  args = [],
  cwd,
  env,
  timeoutMs = 0,
  signal,
  input,
  maxBuffer = 16 * 1024 * 1024,
}) {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve({
        command, args, exitCode: null, signal: null, stdout: '', stderr: '',
        timedOut: false, aborted: true, truncated: false, durationMs: 0,
      })
      return
    }
    let child
    try {
      child = spawn(command, args, {
        cwd,
        env: { ...process.env, ...env },
        windowsHide: true,
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      resolve({
        command,
        args,
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        error,
        truncated: false,
        durationMs: 0,
      })
      return
    }

    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }

    const startedAt = Date.now()
    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let aborted = false
    let settled = false

    const append = (current, chunk) => {
      if (current.length >= maxBuffer) {
        truncated = true
        return current
      }
      const remaining = maxBuffer - current.length
      const text = chunk.toString('utf8')
      if (text.length > remaining) truncated = true
      return current + text.slice(0, remaining)
    }

    child.stdout.on('data', chunk => {
      stdout = append(stdout, chunk)
    })
    child.stderr.on('data', chunk => {
      stderr = append(stderr, chunk)
    })

    // Bound the wait for inherited pipes if a descendant escaped the process tree.
    let drainTimer
    let cleanup
    const stop = () => {
      cleanup = killTree(child)
      drainTimer = setTimeout(() => {
        child.stdout.destroy()
        child.stderr.destroy()
        child.stdin?.destroy()
        child.unref()
        finish(null, null, new Error('process cleanup deadline exceeded'))
      }, 3000)
    }
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          stop()
        }, timeoutMs)
      : undefined

    const onAbort = () => {
      if (timedOut) return
      if (timer) clearTimeout(timer)
      aborted = true
      stop()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }

    const finish = (exitCode, signalName, error) => {
      if (settled) return
      settled = true
      clearTimeout(drainTimer)
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve({
        command,
        args,
        exitCode,
        signal: signalName,
        stdout,
        stderr,
        timedOut,
        aborted,
        error,
        truncated,
        durationMs: Date.now() - startedAt,
      })
    }

    child.on('error', error => finish(null, null, error))
    child.once('close', async (code, signalName) => {
      const incomplete = cleanup && !(await cleanup)
      finish(code, signalName, incomplete ? new Error('process tree cleanup unconfirmed') : undefined)
    })
  })
}

/**
 * Run a shell command in `cwd` using the platform shell.
 *
 * On Windows, a command passed as one `/c` argument loses nested quote
 * boundaries ("Unterminated string constant" for `node -e "..."`). Writing the
 * command to a temporary .cmd file keeps the original quoting intact.
 */
export async function runShell(command, options = {}) {
  if (process.platform === 'win32') {
    const file = path.join(
      os.tmpdir(),
      `dsh-regress-${randomBytes(8).toString('hex')}.cmd`,
    )
    await fs.writeFile(file, `@echo off\r\n${command}\r\n`, 'utf8')
    try {
      return await runProcess({
        ...options,
        command: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', file],
      })
    } finally {
      await fs.rm(file, { force: true })
    }
  }
  return runProcess({
    ...options,
    command: '/bin/sh',
    args: ['-c', command],
  })
}

/** Kill the child and every descendant. Best effort on both platforms. */
export async function killTree(child) {
  if (!child?.pid) return false
  try {
    if (process.platform === 'win32') {
      // Never target a stale PID if the parent exited but a descendant holds a pipe.
      if (child.exitCode !== null || child.signalCode !== null) return false
      const executable = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
      const killer = spawn(executable, ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 2000,
      })
      const [code] = await once(killer, 'close')
      if (code !== 0) throw new Error('taskkill failed')
    } else {
      process.kill(-child.pid, 'SIGKILL')
    }
    return true
  } catch {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
    return false
  }
}

/** Copy a fixture directory into an isolated work directory. */
export async function copyFixture(source, destination) {
  await fs.cp(source, destination, { recursive: true, force: true })
}

/** Write a file, creating parent directories as needed. */
export async function writeFile(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content, 'utf8')
}

/** Resolve a relative path and reject escapes outside `root`. */
export function resolveInside(root, relative) {
  const base = path.resolve(root)
  const target = path.resolve(base, relative)
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`
  if (target !== base && !target.startsWith(prefix)) {
    throw new Error(`path escapes the case workspace: ${relative}`)
  }
  return target
}

/** Truncate a string for bounded evidence files. */
export function truncate(value, max) {
  if (typeof value !== 'string') return value
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** Human-readable duration. */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}

/** Human-readable large numbers. */
export function formatNumber(value) {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(Math.round(value))
}

/** Estimated USD cost from aggregated token usage and suite pricing. */
export function estimateCost(usage, pricing) {
  if (!pricing || typeof pricing !== 'object') return null
  const input = usage.inputTokens ?? 0
  const output = usage.outputTokens ?? 0
  const cacheRead = usage.cacheReadTokens ?? 0
  const billedInput = Math.max(0, input - cacheRead)
  const rate = (key, fallback) => {
    const value = pricing[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }
  const inputRate = rate('inputPerMTok', rate('input', 0))
  const outputRate = rate('outputPerMTok', rate('output', 0))
  const cacheReadRate = rate('cacheReadPerMTok', inputRate)
  return (
    (billedInput / 1_000_000) * inputRate +
    (cacheRead / 1_000_000) * cacheReadRate +
    (output / 1_000_000) * outputRate
  )
}