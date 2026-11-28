/**
 * Parse the newline-delimited run events emitted by
 * `dsh --profile headless --json`.
 *
 * The stream is documented by the headless package: session, status, thinking,
 * text, tool_call, tool_result, final. Unknown event types are kept out of the
 * summary but preserved in the raw transcript.
 */
export function parseJsonLines(text) {
  const events = []
  let badLines = 0
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
        events.push(parsed)
      } else {
        badLines += 1
      }
    } catch {
      badLines += 1
    }
  }
  return { events, badLines }
}

const USAGE_KEYS = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
]

function emptyUsage() {
  const usage = {}
  for (const key of USAGE_KEYS) usage[key] = 0
  return usage
}

function addUsage(target, sample) {
  if (!sample || typeof sample !== 'object') return
  for (const key of USAGE_KEYS) {
    const value = sample[key]
    if (typeof value === 'number' && Number.isFinite(value)) target[key] += value
  }
}

/** Summarize one attempt's parsed events without leaking unbounded payloads. */
export function summarizeEvents(events) {
  const usage = emptyUsage()
  const toolCalls = []
  const callsById = new Map()
  let finalText = ''
  let streamedText = ''
  let terminalReason = null
  let turns = 0
  let steps = 0
  let thinkingChars = 0

  for (const event of events) {
    switch (event.type) {
      case 'session':
        break
      case 'status':
        if (event.phase === 'turn_start') turns += 1
        if (event.phase === 'step_start') steps += 1
        if (event.phase === 'turn_end') terminalReason = event.reason ?? null
        if (event.usage) addUsage(usage, event.usage)
        break
      case 'thinking':
        thinkingChars += typeof event.text === 'string' ? event.text.length : 0
        break
      case 'text':
        if (typeof event.text === 'string') streamedText += event.text
        break
      case 'tool_call': {
        const call = {
          id: event.callId ?? '',
          tool: event.tool ?? 'unknown',
          input: event.input,
          status: 'pending',
          result: '',
        }
        toolCalls.push(call)
        if (call.id) callsById.set(call.id, call)
        break
      }
      case 'tool_result': {
        const call = callsById.get(event.callId)
        if (!call) break
        call.status = event.status === 'error' ? 'error' : 'completed'
        call.result = truncate(typeof event.result === 'string' ? event.result : '', 800)
        if (event.error !== undefined) call.error = truncate(JSON.stringify(event.error), 800)
        break
      }
      case 'final':
        if (typeof event.text === 'string') finalText = event.text
        if (event.reason !== undefined) terminalReason = event.reason
        break
      default:
        break
    }
  }

  const toolErrorCount = toolCalls.filter(call => call.status === 'error').length
  return {
    finalText,
    streamedText,
    terminalReason,
    turns,
    steps,
    thinkingChars,
    toolCalls,
    toolErrorCount,
    usage,
    eventCount: events.length,
  }
}

export function truncate(value, max) {
  if (typeof value !== 'string') return value
  return value.length > max ? `${value.slice(0, max)}…` : value
}