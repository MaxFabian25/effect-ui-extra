export interface TextEditResult {
  readonly value: string
  readonly selectionStart: number
  readonly selectionEnd: number
}

const clampOffset = (text: string, offset: number): number =>
  Math.max(0, Math.min(text.length, Math.floor(offset)))

/**
 * Replaces `[start, end)` in `text` with `replacement` and places the caret
 * cleanly at the end of the inserted text.
 */
export const replaceTextRange = (
  text: string,
  start: number,
  end: number,
  replacement: string
): TextEditResult => {
  const s = clampOffset(text, Math.min(start, end))
  const e = clampOffset(text, Math.max(start, end))
  const value = `${text.slice(0, s)}${replacement}${text.slice(e)}`
  const caret = s + replacement.length
  return { value, selectionStart: caret, selectionEnd: caret }
}

/**
 * Wraps the active selection `[start, end)` with `before` and `after` (which
 * defaults to `before`), keeping the inner text selected.
 */
export const wrapSelection = (
  text: string,
  start: number,
  end: number,
  before: string,
  after: string = before
): TextEditResult => {
  const s = clampOffset(text, Math.min(start, end))
  const e = clampOffset(text, Math.max(start, end))
  const inner = text.slice(s, e)
  const value = `${text.slice(0, s)}${before}${inner}${after}${text.slice(e)}`
  return {
    value,
    selectionStart: s + before.length,
    selectionEnd: s + before.length + inner.length
  }
}

// Marks and joiners belong to a word only after a letter, because emoji hold them too.
const WORD = /[\p{L}\p{N}_][\p{L}\p{N}\p{M}\p{Join_Control}_]*/gu

/**
 * Finds the start of the previous word or the end of the next one from `offset`
 * across Unicode letters with their combining marks, digits, whitespace, and
 * punctuation.
 */
export const findWordBoundary = (
  text: string,
  offset: number,
  direction: "backward" | "forward"
): number => {
  const from = clampOffset(text, offset)
  let previousStart = 0
  for (const { 0: word, index } of text.matchAll(WORD)) {
    if (direction === "forward" && index + word.length > from)
      return index + word.length
    if (direction === "backward" && index >= from) break
    previousStart = index
  }
  return direction === "forward" ? text.length : previousStart
}

/**
 * Toggles a line `prefix` (such as `"- "` or `"> "`) across every line touched
 * by `[start, end)`, preserving selection bounds.
 */
export const toggleLinePrefix = (
  text: string,
  start: number,
  end: number,
  prefix: string
): TextEditResult => {
  const s = clampOffset(text, Math.min(start, end))
  const e = clampOffset(text, Math.max(start, end))
  const blockStart = s === 0 ? 0 : text.lastIndexOf("\n", s - 1) + 1
  const endsAfterNl = e > s && text.charAt(e - 1) === "\n"
  const nextNl = text.indexOf("\n", endsAfterNl ? e - 1 : e)
  const blockEnd = nextNl === -1 ? text.length : nextNl

  const lines = text.slice(blockStart, blockEnd).split("\n")
  const allPrefixed = lines.every((l) => l.startsWith(prefix))
  const updated = lines.map((l) =>
    allPrefixed ? l.slice(prefix.length) : `${prefix}${l}`
  )
  const replaced = updated.join("\n")
  const value = `${text.slice(0, blockStart)}${replaced}${text.slice(blockEnd)}`
  const firstDelta = allPrefixed ? -prefix.length : prefix.length
  const totalDelta = replaced.length - (blockEnd - blockStart)

  return {
    value,
    selectionStart: Math.max(blockStart, s + firstDelta),
    selectionEnd: Math.max(blockStart, e + totalDelta)
  }
}
