/**
 * Lenient JSON parser for LLM output.
 *
 * Tries strict JSON first, then tolerates the common quirks models produce:
 * prose/markdown around the JSON, single-quoted keys & strings, unquoted keys,
 * trailing commas, and Python literals (True/False/None).
 */

export const LOOKS_LIKE_PROMPT = /\bLatitude,Longitude\b|Search Radius\b/i

function extractJsonRegion(text) {
  let start = -1
  const firstBrace = text.indexOf('{')
  const firstBracket = text.indexOf('[')
  if (firstBrace === -1 && firstBracket === -1) return text
  start =
    firstBrace === -1
      ? firstBracket
      : firstBracket === -1
        ? firstBrace
        : Math.min(firstBrace, firstBracket)
  const open = text[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === open) depth++
    else if (c === close) {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return text
}

function normalizeLenient(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      let j = i + 1
      out += ch
      while (j < text.length) {
        const c = text[j]
        out += c
        if (c === '\\' && j + 1 < text.length) {
          out += text[j + 1]
          j += 2
          continue
        }
        if (c === '"') {
          i = j + 1
          break
        }
        j++
      }
      if (j >= text.length) i = j
      continue
    }
    if (ch === "'") {
      out += '"'
      let j = i + 1
      while (j < text.length) {
        const c = text[j]
        if (c === '\\' && j + 1 < text.length) {
          const n = text[j + 1]
          out += n === "'" ? "'" : `\\${n}`
          j += 2
          continue
        }
        if (c === "'") {
          out += '"'
          i = j + 1
          break
        }
        if (c === '"') out += '\\"'
        else out += c
        j++
      }
      if (j >= text.length) i = j
      continue
    }
    const m = /^([A-Za-z_$][\w$]*)\s*:/.exec(text.slice(i))
    if (m) {
      const prev = out.trimEnd().slice(-1)
      if (prev === '{' || prev === '[' || prev === ',') {
        out += `"${m[1]}":`
        i += m[0].length
        continue
      }
    }
    out += ch
    i++
  }
  return out
}

/**
 * Parse LLM JSON. Throws an Error whose `.hint` explains what was wrong when
 * the input could not be recovered.
 */
export function parseLenientJson(rawText) {
  const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim()
  const region = extractJsonRegion(cleaned)
  let firstError = null
  try {
    return JSON.parse(region)
  } catch (err) {
    firstError = err
  }
  const fixed = normalizeLenient(region)
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null')
    .replace(/,\s*([}\]])/g, '$1')
  try {
    return JSON.parse(fixed)
  } catch {
    const hints = []
    if (/[\u2018\u2019']/.test(cleaned)) {
      hints.push('I see single quotes — JSON needs double quotes (e.g. {"name": "x"}).')
    }
    if (/,\s*[}\]][\s\S]*$/.test(cleaned)) {
      hints.push('Remove any trailing commas before } or ].')
    }
    if (/[A-Za-z_$][\w$]*\s*:/.test(cleaned.replace(/"([^"]*)":/g, ''))) {
      hints.push('Keys must be wrapped in double quotes.')
    }
    if (hints.length === 0) {
      hints.push('Make sure the response is pure JSON with no extra text around it.')
    }
    const err = new Error(firstError?.message || 'invalid JSON')
    err.hint = hints.join(' ')
    throw err
  }
}
