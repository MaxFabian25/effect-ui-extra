import type { Point } from "./selection.js"
import { snapTimeValue } from "./spans.js"

export interface Box2D {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"

export interface Move2DOptions {
  /** Grid increment in pixels (`<= 0` disables snapping). */
  readonly grid?: number | undefined
  /** Locks motion to the dominant axis (e.g. while holding `Shift`). */
  readonly lockAxis?: boolean | undefined
  /** Optional bounding box the moved box must stay inside. */
  readonly bounds?: Box2D | undefined
}

/**
 * Pure 2D free-move step supporting grid snapping, dominant-axis locking
 * (`Shift`), and container bounds clamping.
 */
export const stepMove2D = (
  start: Box2D,
  dx: number,
  dy: number,
  options: Move2DOptions = {}
): Box2D => {
  const locked = options.lockAxis === true
  const horizontal = Math.abs(dx) >= Math.abs(dy)
  let x =
    locked && !horizontal ? start.x : snapTimeValue(start.x + dx, options.grid)
  let y =
    locked && horizontal ? start.y : snapTimeValue(start.y + dy, options.grid)

  if (options.bounds !== undefined) {
    const b = options.bounds
    const maxX = Math.max(b.x, b.x + b.width - start.width)
    const maxY = Math.max(b.y, b.y + b.height - start.height)
    x = Math.max(b.x, Math.min(maxX, x))
    y = Math.max(b.y, Math.min(maxY, y))
  }

  return { x, y, width: start.width, height: start.height }
}

export interface ResizeBoxOptions {
  readonly minWidth?: number | undefined
  readonly minHeight?: number | undefined
  readonly maxWidth?: number | undefined
  readonly maxHeight?: number | undefined
  readonly grid?: number | undefined
  /** Locks the box to `start.width / start.height` (or `aspectRatio` if provided). */
  readonly preserveAspectRatio?: boolean | undefined
  readonly aspectRatio?: number | undefined
  /** Resizes symmetrically around the box center (e.g. while holding `Alt`). */
  readonly fromCenter?: boolean | undefined
  readonly bounds?: Box2D | undefined
}

/**
 * Cuts one axis of a box to its bounds, but never below `min`. `anchor` is the
 * part of the axis that stays in place: `0` its start, `0.5` its center, `1` its
 * end.
 */
const fitAxis = (
  start: number,
  size: number,
  boundStart: number,
  boundSize: number,
  min: number,
  anchor: number
): { readonly start: number; readonly size: number } => {
  const boundEnd = boundStart + boundSize
  if (anchor === 0.5) {
    const center = start + size / 2
    const room = 2 * Math.min(center - boundStart, boundEnd - center)
    if (room < size) {
      size = Math.max(min, room)
      start = center - size / 2
    }
  }
  if (start < boundStart) {
    if (anchor === 1) size = Math.max(min, size - (boundStart - start))
    start = boundStart
  }
  if (start + size > boundEnd) size = Math.max(min, boundEnd - start)
  return { start, size }
}

/**
 * Pure 8-handle 2D box resize supporting minimum/maximum dimensions, grid
 * snapping, aspect-ratio locking, center-anchored resize (`Alt`), and bounds
 * clamping.
 */
export const stepResizeBox = (
  start: Box2D,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: ResizeBoxOptions = {}
): Box2D => {
  const minW = Math.max(1, options.minWidth ?? 16)
  const minH = Math.max(1, options.minHeight ?? 16)
  const maxW = options.maxWidth ?? Number.POSITIVE_INFINITY
  const maxH = options.maxHeight ?? Number.POSITIVE_INFINITY
  const scale = options.fromCenter === true ? 2 : 1

  const hasW = handle.includes("w")
  const hasE = handle.includes("e")
  const hasN = handle.includes("n")
  const hasS = handle.includes("s")

  let width = start.width
  let height = start.height
  if (hasE || hasW)
    width = snapTimeValue(width + (hasE ? dx : -dx) * scale, options.grid)
  if (hasN || hasS)
    height = snapTimeValue(height + (hasS ? dy : -dy) * scale, options.grid)

  width = Math.max(minW, Math.min(maxW, width))
  height = Math.max(minH, Math.min(maxH, height))

  const ratio =
    options.aspectRatio ??
    (options.preserveAspectRatio !== true
      ? 0
      : start.height > 0
        ? start.width / start.height
        : 1)
  if (ratio > 0) {
    const widthLeads =
      (hasE || hasW) &&
      (!(hasN || hasS) ||
        Math.abs(width - start.width) >= Math.abs(height - start.height))
    if (widthLeads) {
      height = Math.max(minH, Math.min(maxH, width / ratio))
      width = height * ratio
    } else {
      width = Math.max(minW, Math.min(maxW, height * ratio))
      height = width / ratio
    }
  }

  const centered = options.fromCenter === true
  const anchorX = centered ? 0.5 : hasW ? 1 : 0
  const anchorY = centered ? 0.5 : hasN ? 1 : 0
  const x = start.x + (start.width - width) * anchorX
  const y = start.y + (start.height - height) * anchorY
  if (options.bounds === undefined) return { x, y, width, height }

  const b = options.bounds
  const h = fitAxis(
    x,
    width,
    b.x,
    b.width,
    minW,
    hasE || hasW || ratio > 0 ? anchorX : 0
  )
  const v = fitAxis(
    y,
    height,
    b.y,
    b.height,
    minH,
    hasN || hasS || ratio > 0 ? anchorY : 0
  )
  if (ratio > 0 && (h.size < width || v.size < height)) {
    width = Math.min(
      width,
      Math.max(minW, minH * ratio, Math.min(h.size, v.size * ratio))
    )
    height = width / ratio
    return {
      x: Math.max(b.x, h.start + (h.size - width) * anchorX),
      y: Math.max(b.y, v.start + (v.size - height) * anchorY),
      width,
      height
    }
  }
  return { x: h.start, y: v.start, width: h.size, height: v.size }
}

/**
 * Draws a new box from a press at `from` on empty space to a pointer `dx` and
 * `dy` away, in any direction. Call it once the pointer has passed your drag
 * threshold, because the box is never smaller than `minWidth` and `minHeight`.
 * With `grid`, `from` snaps too. `preserveAspectRatio` (e.g. while holding
 * `Shift`) draws a square, and `fromCenter` draws around `from`. Close to an
 * edge of `bounds`, the smallest box moves away from `from` to stay inside. As
 * in `stepResizeBox`, the minimum size wins over `bounds` that are too small for
 * it: the box then starts at their top or left edge and reaches past the other.
 */
export const stepDrawBox = (
  from: Point,
  dx: number,
  dy: number,
  options: ResizeBoxOptions = {}
): Box2D => {
  const box = stepResizeBox(
    {
      x: snapTimeValue(from.x, options.grid),
      y: snapTimeValue(from.y, options.grid),
      width: 0,
      height: 0
    },
    `${dy < 0 ? "n" : "s"}${dx < 0 ? "w" : "e"}`,
    dx,
    dy,
    options
  )
  return stepMove2D(box, 0, 0, { bounds: options.bounds })
}

export interface DragPreviewGeometry {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly transform: string
}

/**
 * Computes clamped floating drag-ghost geometry and its GPU `translate3d(...)`
 * transform from the current pointer position and initial grab offset.
 */
export const computeDragPreview = (input: {
  readonly pointer: Point
  readonly grabOffset: Point
  readonly width: number
  readonly height: number
  readonly viewport?: Box2D | undefined
}): DragPreviewGeometry => {
  let x = input.pointer.x - input.grabOffset.x
  let y = input.pointer.y - input.grabOffset.y
  if (input.viewport !== undefined) {
    const v = input.viewport
    x = Math.max(v.x, Math.min(v.x + v.width - input.width, x))
    y = Math.max(v.y, Math.min(v.y + v.height - input.height, y))
  }
  const tx = Number(x.toFixed(2))
  const ty = Number(y.toFixed(2))
  return {
    x,
    y,
    width: input.width,
    height: input.height,
    transform: `translate3d(${tx}px, ${ty}px, 0)`
  }
}
