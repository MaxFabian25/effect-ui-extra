import { describe, expect, it, test } from "@effect/vitest"
import * as Effect from "effect/Effect"
import {
  bindBeforeMatch,
  blendThemeColor,
  chunkFindableRows,
  createThemeColorDimmer,
  panelHiddenAttr
} from "../../src/page/index.js"
import { installHappyDom } from "./installHappyDom.js"

describe("hidden='until-found' and beforematch helpers", () => {
  test("computes panelHiddenAttr across open, findable, and unsupported runtimes", () => {
    expect(
      panelHiddenAttr({ open: true, findable: true, untilFoundSupported: true })
    ).toBeUndefined()
    expect(
      panelHiddenAttr({
        open: false,
        findable: true,
        untilFoundSupported: true
      })
    ).toBe("until-found")
    expect(
      panelHiddenAttr({
        open: false,
        findable: true,
        untilFoundSupported: false
      })
    ).toBe("")
    expect(
      panelHiddenAttr({
        open: false,
        findable: false,
        untilFoundSupported: true
      })
    ).toBe("")
  })

  test("chunks virtualized rows into stand-in groups and binds/unbinds beforematch", () => {
    const groups = chunkFindableRows(["a", "b", "c", "d", "e"], 2)
    expect(groups).toEqual([
      { groupIndex: 0, startIndex: 0, items: ["a", "b"] },
      { groupIndex: 1, startIndex: 2, items: ["c", "d"] },
      { groupIndex: 2, startIndex: 4, items: ["e"] }
    ])

    const target = new EventTarget()
    let revealed = 0
    const off = bindBeforeMatch(target, () => {
      revealed += 1
    })
    target.dispatchEvent(new Event("beforematch"))
    expect(revealed).toBe(1)
    off()
    target.dispatchEvent(new Event("beforematch"))
    expect(revealed).toBe(1)
  })
})

describe("blendThemeColor and createThemeColorDimmer", () => {
  it.effect(
    "blends hex, rgb, and oklch theme colors toward black and re-snapshots meta tags across theme changes",
    () =>
      Effect.gen(function* () {
        expect(blendThemeColor("#ffffff", 1, 0.5)).toBe("#808080")
        expect(blendThemeColor("rgb(200, 100, 50)", 1, 0.5)).toBe("#643219")
        expect(blendThemeColor("oklch(0.99 0.002 260)", 1, 0.5)).toMatch(
          /^#[0-9a-f]{6}$/
        )
        // A color's own transparency is ignored, in every form.
        for (const white of ["#fff", "#ffff", "#ffffff80", "rgb(300 255 255)"])
          expect(blendThemeColor(white, 1, 0.5)).toBe("#808080")
        for (const unreadable of ["not-a-color", "rgb(1, 2, 3", "#12345g"])
          expect(blendThemeColor(unreadable, 1, 0.5)).toBeUndefined()

        yield* installHappyDom("document")
        const meta = document.createElement("meta")
        meta.name = "theme-color"
        meta.content = "#ffffff"
        document.head.appendChild(meta)

        const dimmer = createThemeColorDimmer(document, 0.5)
        dimmer.write(1)
        expect(meta.content).toBe("#808080")
        dimmer.restore()
        expect(meta.content).toBe("#ffffff")

        // Theme toggled while modal closed -> next dim snapshots the new dark color
        meta.content = "#101010"
        dimmer.write(1)
        expect(meta.content).toBe("#080808")
        dimmer.restore()
        expect(meta.content).toBe("#101010")
      })
  )
})
