import { describe, expect, it } from "vite-plus/test"
import {
  computeDragPreview,
  findWordBoundary,
  replaceTextRange,
  stepDrawBox,
  stepMove2D,
  stepResizeBox,
  toggleLinePrefix,
  wrapSelection
} from "../../src/direct/index.js"

describe("2D move, 8-handle resize, and drag preview", () => {
  const start = { x: 100, y: 100, width: 200, height: 100 }

  it("moves with grid snap, Shift axis lock, and bounds clamping", () => {
    const snapped = stepMove2D(start, 17, 29, { grid: 10 })
    expect(snapped).toEqual({ x: 120, y: 130, width: 200, height: 100 })

    const locked = stepMove2D(start, 45, 12, { lockAxis: true })
    expect(locked).toEqual({ x: 145, y: 100, width: 200, height: 100 })

    const clamped = stepMove2D(start, 500, -500, {
      bounds: { x: 0, y: 0, width: 400, height: 300 }
    })
    expect(clamped).toEqual({ x: 200, y: 0, width: 200, height: 100 })
  })

  it("resizes from northwest, southeast, and center-anchored handles", () => {
    const nw = stepResizeBox(start, "nw", -20, -10)
    expect(nw).toEqual({ x: 80, y: 90, width: 220, height: 110 })

    const centered = stepResizeBox(start, "e", 25, 0, { fromCenter: true })
    expect(centered).toEqual({ x: 75, y: 100, width: 250, height: 100 })

    const minClamped = stepResizeBox(start, "se", -500, -500, {
      minWidth: 40,
      minHeight: 30
    })
    expect(minClamped.width).toBe(40)
    expect(minClamped.height).toBe(30)
  })

  it("draws a new box from the press in any direction", () => {
    const from = { x: 100, y: 100 }
    for (const [dx, dy, expected] of [
      [60, 40, { x: 100, y: 100, width: 60, height: 40 }],
      [-60, 40, { x: 40, y: 100, width: 60, height: 40 }],
      [60, -40, { x: 100, y: 60, width: 60, height: 40 }],
      [-60, -40, { x: 40, y: 60, width: 60, height: 40 }],
      [60, 0, { x: 100, y: 100, width: 60, height: 16 }],
      [0, 40, { x: 100, y: 100, width: 16, height: 40 }]
    ] as const) {
      expect(stepDrawBox(from, dx, dy), `${dx}, ${dy}`).toEqual(expected)
    }

    expect(stepDrawBox(from, -60, 40, { preserveAspectRatio: true })).toEqual({
      x: 40,
      y: 100,
      width: 60,
      height: 60
    })
    expect(
      stepDrawBox(from, -500, 40, {
        bounds: { x: 20, y: 0, width: 400, height: 400 }
      })
    ).toEqual({ x: 20, y: 100, width: 80, height: 40 })
    // Both corners land on the grid, also when the press doesn't.
    expect(stepDrawBox({ x: 103, y: 98 }, 58, -41, { grid: 10 })).toEqual({
      x: 100,
      y: 60,
      width: 60,
      height: 40
    })
  })

  it("draws inside the bounds, also from a press close to an edge", () => {
    const bounds = { x: 0, y: 0, width: 100, height: 100 }
    expect(stepDrawBox({ x: 95, y: 50 }, 60, 30, { bounds })).toEqual({
      x: 84,
      y: 50,
      width: 16,
      height: 30
    })
    expect(stepDrawBox({ x: 50, y: 95 }, 30, 60, { bounds })).toEqual({
      x: 50,
      y: 84,
      width: 30,
      height: 16
    })

    // Bounds away from 0 and off the grid, and every edge, drag and option.
    const area = { x: 20, y: 30, width: 98, height: 77 }
    for (const option of [
      {},
      { preserveAspectRatio: true },
      { aspectRatio: 2 },
      { aspectRatio: 0.5 },
      { fromCenter: true },
      { fromCenter: true, aspectRatio: 2 },
      { grid: 10 },
      { grid: 10, minWidth: 1, minHeight: 1 },
      { minWidth: 40, minHeight: 30 }
    ]) {
      for (const px of [0, 3, 49, 95, 98]) {
        for (const py of [0, 3, 40, 74, 77]) {
          for (const dx of [-200, -5, 5, 200]) {
            for (const dy of [-200, -5, 5, 200]) {
              const from = { x: area.x + px, y: area.y + py }
              const box = stepDrawBox(from, dx, dy, { ...option, bounds: area })
              const inside =
                box.x >= area.x &&
                box.y >= area.y &&
                box.x + box.width <= area.x + area.width + 1e-9 &&
                box.y + box.height <= area.y + area.height + 1e-9
              expect(
                inside,
                JSON.stringify({ option, from, dx, dy, box })
              ).toBe(true)
            }
          }
        }
      }
    }
  })

  it("keeps the minimum size of a drawn box when the bounds are too small for it", () => {
    const from = { x: 5, y: 5 }
    expect(
      stepDrawBox(from, 20, 20, {
        bounds: { x: 0, y: 0, width: 10, height: 10 }
      })
    ).toEqual({ x: 0, y: 0, width: 16, height: 16 })
    // Only the width is too long here, because the ratio needs 64 for a height of 16.
    expect(
      stepDrawBox(from, 20, 20, {
        aspectRatio: 4,
        bounds: { x: 0, y: 0, width: 40, height: 40 }
      })
    ).toEqual({ x: 0, y: 5, width: 64, height: 16 })
  })

  it("snaps only the axes that the drag changes", () => {
    const offGrid = { x: 103, y: 105, width: 203, height: 107 }
    const grid = { grid: 10 }
    const locked = { grid: 10, lockAxis: true }
    expect(stepMove2D(offGrid, 45, 12, locked)).toMatchObject({
      x: 150,
      y: 105
    })
    expect(stepMove2D(offGrid, 12, 45, locked)).toMatchObject({
      x: 103,
      y: 150
    })

    // An empty number field parses to NaN, which means no grid.
    const noGrid = { grid: Number.NaN }
    expect(stepMove2D(offGrid, 1, 2, noGrid)).toMatchObject({ x: 104, y: 107 })

    for (const [handle, width, height] of [
      ["e", 220, 107],
      ["w", 190, 107],
      ["s", 203, 120],
      ["n", 203, 90],
      ["se", 220, 120]
    ] as const) {
      expect(
        stepResizeBox(offGrid, handle, 15, 15, grid),
        handle
      ).toMatchObject({ width, height })
    }
  })

  it("keeps the center in place when a center-anchored resize reaches a bound", () => {
    const bounds = { x: 0, y: 0, width: 400, height: 400 }
    const box = { x: 10, y: 20, width: 200, height: 100 }
    const far = { x: 190, y: 280, width: 200, height: 100 }
    for (const [from, handle, dx, dy, expected] of [
      [box, "e", 50, 0, { x: 0, y: 20, width: 220, height: 100 }],
      [box, "w", -50, 0, { x: 0, y: 20, width: 220, height: 100 }],
      [box, "n", 0, -50, { x: 10, y: 0, width: 200, height: 140 }],
      [far, "e", 50, 0, { x: 180, y: 280, width: 220, height: 100 }],
      [far, "s", 0, 50, { x: 190, y: 260, width: 200, height: 140 }]
    ] as const) {
      expect(
        stepResizeBox(from, handle, dx, dy, { fromCenter: true, bounds }),
        handle
      ).toEqual(expected)
    }

    // The top edge is outside the bounds, but the east handle leaves the height alone.
    expect(
      stepResizeBox({ ...box, y: -10 }, "e", 5, 0, { fromCenter: true, bounds })
    ).toEqual({
      x: 5,
      y: 0,
      width: 210,
      height: 100
    })
    // The left edge is outside the bounds, but the south handle leaves the width alone.
    expect(
      stepResizeBox({ ...box, x: -10 }, "s", 0, 5, { fromCenter: true, bounds })
    ).toEqual({ x: 0, y: 15, width: 200, height: 110 })
  })

  it("lets the side that a handle drags most lead a locked aspect ratio", () => {
    for (const [handle, dx, dy, width, height] of [
      ["se", 10, 100, 400, 200],
      ["se", 100, 10, 300, 150],
      ["se", 50, 50, 250, 125],
      ["e", 100, 0, 300, 150],
      ["s", 0, 50, 300, 150]
    ] as const) {
      expect(
        stepResizeBox(start, handle, dx, dy, { preserveAspectRatio: true }),
        handle
      ).toMatchObject({ width, height })
    }
  })

  it("keeps the aspect ratio when the side that follows reaches its maximum", () => {
    for (const [handle, dx, dy, max] of [
      ["e", 100, 0, { maxHeight: 120 }],
      ["s", 0, 50, { maxWidth: 240 }]
    ] as const) {
      expect(
        stepResizeBox(start, handle, dx, dy, {
          preserveAspectRatio: true,
          ...max
        }),
        handle
      ).toMatchObject({ width: 240, height: 120 })
    }
  })

  it("keeps the aspect ratio when a locked resize reaches a bound", () => {
    const bounds = { x: 0, y: 0, width: 400, height: 400 }
    const low = { x: 100, y: 280, width: 200, height: 100 }
    const locked = { preserveAspectRatio: true, bounds }
    for (const [from, handle, dx, dy, expected] of [
      [start, "se", 500, 0, { x: 100, y: 100, width: 300, height: 150 }],
      [start, "nw", -500, 0, { x: 0, y: 50, width: 300, height: 150 }],
      [low, "e", 100, 0, { x: 100, y: 280, width: 240, height: 120 }],
      [start, "e", 40, 0, { x: 100, y: 100, width: 240, height: 120 }]
    ] as const) {
      expect(stepResizeBox(from, handle, dx, dy, locked), handle).toEqual(
        expected
      )
    }

    expect(
      stepResizeBox(low, "e", 100, 0, { ...locked, fromCenter: true })
    ).toEqual({
      x: 60,
      y: 260,
      width: 280,
      height: 140
    })

    // A minimum size still wins over the bounds.
    expect(
      stepResizeBox({ ...start, x: 390 }, "se", 50, 0, {
        ...locked,
        minHeight: 40
      })
    ).toEqual({ x: 390, y: 100, width: 80, height: 40 })
  })

  it("computes clamped floating drag preview geometry", () => {
    const ghost = computeDragPreview({
      pointer: { x: 490, y: 20 },
      grabOffset: { x: 10, y: 30 },
      width: 120,
      height: 40,
      viewport: { x: 0, y: 0, width: 500, height: 400 }
    })
    expect(ghost.x).toBe(380)
    expect(ghost.y).toBe(0)
    expect(ghost.transform).toBe("translate3d(380px, 0px, 0)")

    const subpixel = computeDragPreview({
      pointer: { x: 120.756, y: 45.254 },
      grabOffset: { x: 10.5, y: 5.1 },
      width: 100,
      height: 40
    })
    expect(subpixel.transform).toBe("translate3d(110.26px, 40.15px, 0)")
  })
})

describe("textEditor caret-preserving helpers", () => {
  it("replaces ranges, wraps selections, navigates word boundaries, and toggles line prefixes", () => {
    const rep = replaceTextRange("Hello world", 6, 11, "Effect")
    expect(rep).toEqual({
      value: "Hello Effect",
      selectionStart: 12,
      selectionEnd: 12
    })

    const wrapped = wrapSelection("Make bold text", 5, 9, "**")
    expect(wrapped).toEqual({
      value: "Make **bold** text",
      selectionStart: 7,
      selectionEnd: 11
    })

    expect(findWordBoundary("alpha beta-gamma", 16, "backward")).toBe(11)
    expect(findWordBoundary("alpha beta-gamma", 0, "forward")).toBe(5)

    const prefixed = toggleLinePrefix("one\ntwo\nthree", 0, 7, "- ")
    expect(prefixed.value).toBe("- one\n- two\nthree")
    const unprefixed = toggleLinePrefix(prefixed.value, 0, 11, "- ")
    expect(unprefixed.value).toBe("one\ntwo\nthree")
  })

  it("moves over whole words in any script", () => {
    for (const [text, offset, forward, backward] of [
      ["हिन्दी भाषा", 0, 6, 0],
      ["हिन्दी भाषा", 11, 11, 7],
      ["cafe\u0301s x", 0, 6, 0],
      ["cafe\u0301s x", 6, 8, 0],
      ["𝒳𝒴 a", 0, 4, 0],
      ["𝒳𝒴 a", 4, 6, 0],
      // Persian writes a zero-width non-joiner inside a word.
      ["می\u200cخواهم x", 0, 8, 0],
      // The variation selector and joiner of an emoji don't start a word.
      ["❤\uFE0F abc", 0, 6, 0],
      ["a 👩\u200d💻 b", 1, 9, 0],
      ["a 👩\u200d💻 b", 8, 9, 0],
      ["snake_case2 --", 11, 14, 0],
      ["-- ab", 3, 5, 0]
    ] as const) {
      const at = `${text} at ${offset}`
      expect(findWordBoundary(text, offset, "forward"), at).toBe(forward)
      expect(findWordBoundary(text, offset, "backward"), at).toBe(backward)
    }
  })

  it("prefixes exactly the lines that the selection touches", () => {
    for (const [text, start, end, value, selectionStart, selectionEnd] of [
      ["\nabc", 0, 0, "- \nabc", 2, 2],
      ["\nabc", 1, 1, "\n- abc", 3, 3],
      ["one\ntwo\nthree", 0, 4, "- one\ntwo\nthree", 2, 6],
      ["one\ntwo\nthree", 4, 4, "one\n- two\nthree", 6, 6],
      ["one\ntwo\nthree", 0, 5, "- one\n- two\nthree", 2, 9],
      ["- one\ntwo", 0, 6, "one\ntwo", 0, 4]
    ] as const) {
      expect(
        toggleLinePrefix(text, start, end, "- "),
        `${JSON.stringify(text)} [${start}, ${end})`
      ).toEqual({ value, selectionStart, selectionEnd })
    }
  })
})
