import fs from 'node:fs/promises'
import path from 'node:path'
import { runDsh } from './dsh.js'
import { writeFile } from './util.js'

/**
 * Ask a fresh headless DSH turn to score one attempt against a rubric.
 * The judge gets no workspace tools: it reads only the evidence in the prompt.
 */
export async function judgeAttempt({
  check,
  suite,
  caseDef,
  attempt,
  workDir,
  caseDir,
  env,
  signal,
}) {
  const judgeDir = path.join(caseDir, 'judge')
  await fs.mkdir(judgeDir, { recursive: true })

  const prompt = buildJudgePrompt({ check, caseDef, attempt })
  await writeFile(path.join(judgeDir, 'judge-prompt.txt'), prompt)

  const judgeDsh = {
    ...suite.dsh,
    permissionMode: suite.judge.permissionMode ?? undefined,
    approvalPolicy: undefined,
  }
  const run = await runDsh({
    task: prompt,
    cwd: judgeDir,
    dsh: judgeDsh,
    env,
    signal,
    timeoutMs: suite.judge.timeoutMs,
  })

  const raw = run.summary.finalText || run.summary.streamedText
  await writeFile(
    path.join(judgeDir, 'judge-transcript.jsonl'),
    `${run.process.stdout}${run.process.stdout.endsWith('\n') || run.process.stdout === '' ? '' : '\n'}`,
  )
  if (run.process.stderr) {
    await writeFile(path.join(judgeDir, 'judge-stderr.log'), run.process.stderr)
  }

  if (run.process.timedOut || run.process.aborted) {
    return {
      score: 0,
      reason: run.process.timedOut ? 'judge timeout' : 'judge aborted',
      timedOut: run.process.timedOut,
      aborted: run.process.aborted,
      usage: run.summary.usage,
      durationMs: run.process.durationMs,
    }
  }
  const parsed = parseScore(raw)
  if (parsed === null) {
    return {
      score: 0,
      reason: run.process.exitCode === 0
        ? `judge returned no parseable JSON score: ${preview(raw, 500)}`
        : `judge exited ${run.process.exitCode ?? 'unknown'}: ${preview(run.process.stderr || raw, 500)}`,
      usage: run.summary.usage,
      durationMs: run.process.durationMs,
    }
  }

  return {
    score: parsed.score,
    reason: preview(parsed.reason, 1000),
    usage: run.summary.usage,
    durationMs: run.process.durationMs,
  }
}

function buildJudgePrompt({ check, caseDef, attempt }) {
  const toolLines = attempt.toolCalls.length === 0
    ? '(no tool calls)'
    : attempt.toolCalls
        .map(call => {
          const input = preview(JSON.stringify(call.input), 500)
          return `- ${call.tool}(${input}) -> ${call.status}`
        })
        .join('\n')

  return [
    'You are an independent evaluator for an AI agent regression test.',
    'Score the agent attempt against the rubric. Be strict and evidence-based.',
    '',
    '## Task given to the agent',
    preview(caseDef.task, 6000),
    '',
    '## Agent final answer',
    preview(attempt.finalText || '(empty)', 6000),
    '',
    '## Tool activity',
    preview(toolLines, 6000),
    '',
    '## Rubric',
    check.rubric,
    '',
    'Return ONLY one JSON object, with no markdown fence and no prose:',
    '{"score": <integer 1-5>, "reason": "<one short paragraph citing evidence>"}',
  ].join('\n')
}

function parseScore(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  const candidates = []
  const trimmed = text.trim()
  candidates.push(trimmed)

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced) candidates.push(fenced[1].trim())

  for (const match of trimmed.matchAll(/\{[\s\S]*?\}/g)) {
    candidates.push(match[0])
  }

  for (let index = candidates.length - 1; index >= 1; index -= 1) {
    const candidate = candidates[index]
    if (!candidate) continue
    try {
      const value = JSON.parse(candidate)
      const score = Number(value.score)
      if (Number.isFinite(score)) {
        return {
          score: Math.max(0, Math.min(5, Math.round(score))),
          reason: typeof value.reason === 'string' ? value.reason : '',
        }
      }
    } catch {
      // try the next candidate
    }
  }
  return null
}

function preview(value, max) {
  if (typeof value !== 'string') return String(value)
  return value.length > max ? `${value.slice(0, max)}…` : value
}