import { describe, expect, test } from "vite-plus/test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  composeVisualPreset,
  generatePresetCss,
  listVisualPresets,
  VISUAL_PRESETS
} from "../../src/presets/index.js"
import {
  DEFAULT_DARK_TOKENS,
  DEFAULT_LIGHT_TOKENS,
  SCALE_STEPS,
  TOKEN_CSS_NAMES,
  apcaContrast,
  auditThemeContrast,
  clampToGamut,
  deltaEOK,
  formatHex,
  formatOklch,
  generateScale,
  generateThemeCss,
  isInP3Gamut,
  isInSrgbGamut,
  meetsUiControlContrast,
  meetsWcagAA,
  meetsWcagAAA,
  mixOklch,
  parseColor,
  resolveCssNamedColor,
  themeContrastPairs,
  wcagContrast
} from "../../src/theme/index.js"

const cssPath = resolve(import.meta.dirname, "../../styles/effect-ui.css")
const stylesheet = readFileSync(cssPath, "utf8")

describe("OKLCH / sRGB / Display-P3 color engine", () => {
  test("hex <-> OKLCH round-trip preserves exact sRGB hex", () => {
    for (const hex of [
      "#000000",
      "#ffffff",
      "#2563eb",
      "#dc2626",
      "#16a34a",
      "#f59e0b"
    ]) {
      const parsed = parseColor(hex)
      expect(parsed).toBeDefined()
      if (parsed !== undefined) {
        expect(formatHex(parsed)).toBe(hex)
      }
    }
  })

  test("parseColor handles oklch, percentage L, alpha, rgb, and rejects invalid strings", () => {
    const a = parseColor("oklch(50% 0.16 260 / 50%)")
    expect(a).toEqual({ l: 0.5, c: 0.16, h: 260, alpha: 0.5 })
    if (a !== undefined) {
      expect(formatOklch(a)).toBe("oklch(0.5 0.16 260 / 0.5)")
    }

    const b = parseColor("rgba(37, 99, 235, 0.8)")
    expect(b).toBeDefined()
    expect(b?.alpha).toBe(0.8)

    expect(parseColor("not-a-color")).toBeUndefined()
    expect(parseColor("#12345")).toBeUndefined()
  })

  test.each([
    ["oklch(0.5 0.1 -20)", { l: 0.5, c: 0.1, h: 340, alpha: 1 }],
    ["oklch(+.5 1e-1 -20deg)", { l: 0.5, c: 0.1, h: 340, alpha: 1 }],
    ["oklch(50% 40% 260)", { l: 0.5, c: 0.16, h: 260, alpha: 1 }],
    ["oklch(0.5 0.1 0.25turn)", { l: 0.5, c: 0.1, h: 90, alpha: 1 }],
    ["oklch(0.5 0.1 100grad)", { l: 0.5, c: 0.1, h: 90, alpha: 1 }],
    ["oklch(0.5 0.1 0rad)", { l: 0.5, c: 0.1, h: 0, alpha: 1 }],
    ["oklch(1 0 none)", { l: 1, c: 0, h: 0, alpha: 1 }],
    ["oklch(none none none / none)", { l: 0, c: 0, h: 0, alpha: 0 }],
    ["oklch(120% -0.1 380 / 150%)", { l: 1, c: 0, h: 20, alpha: 1 }]
  ])("parseColor reads the CSS form %s", (input, expected) => {
    expect(parseColor(input)).toEqual(expected)
  })

  test("parseColor converts a hue in radians to degrees", () => {
    expect(parseColor(`oklch(0.5 0.1 ${Math.PI / 2}rad)`)?.h).toBeCloseTo(90, 9)
  })

  test.each([
    ["#2af", "#22aaff"],
    ["#2AF8", "#22aaff88"],
    ["rgb(100% 0% 20%)", "#ff0033"],
    ["rgb(-20 none 300 / 60%)", "#0000ff99"]
  ])("parseColor reads %s as %s", (input, hex) => {
    const parsed = parseColor(input)
    expect(parsed && formatHex(parsed)).toBe(hex)
  })

  test.each([
    "#1g1g1g",
    "#12345g",
    "#+1+1+1",
    "#12g",
    "#1234567",
    "oklch(0.5 0.1 20%)",
    "oklch(0.5 0.1 20px)",
    "oklch(0.5.5 0.1 20)",
    "oklch(0.5 0.1)",
    "oklch(0.5 1e999 20)",
    "oklch(0.5 0.1 nonedeg)",
    "rgb(1.2.3 0 0)",
    "rgb(none, 0, 0)"
  ])("parseColor rejects the invalid color %s", (input) => {
    expect(parseColor(input)).toBeUndefined()
  })

  test("names of Object.prototype properties are not colors", () => {
    expect(resolveCssNamedColor("constructor")).toBeUndefined()
    expect(deltaEOK("constructor", "#fff")).toBeUndefined()
  })

  test("clampToGamut removes out-of-gamut chroma without hue or lightness drift", () => {
    const vivid = { l: 0.65, c: 0.35, h: 145, alpha: 1 }
    expect(isInSrgbGamut(vivid)).toBe(false)

    const srgbClamped = clampToGamut(vivid, "srgb")
    const p3Clamped = clampToGamut(vivid, "p3")

    expect(isInSrgbGamut(srgbClamped)).toBe(true)
    expect(isInP3Gamut(p3Clamped)).toBe(true)
    expect(srgbClamped.l).toBe(vivid.l)
    expect(srgbClamped.h).toBe(vivid.h)
    expect(p3Clamped.c).toBeGreaterThan(srgbClamped.c)
  })

  test("mixOklch interpolates along the shorter hue arc", () => {
    const a = { l: 0.6, c: 0.15, h: 350, alpha: 1 }
    const b = { l: 0.6, c: 0.15, h: 10, alpha: 1 }
    const mid = mixOklch(a, b, 0.5)
    expect(mid.h).toBe(0)
    expect(mid.l).toBe(0.6)
  })

  test("generateScale produces 11 strictly descending lightness steps all in sRGB gamut", () => {
    const scale = generateScale(260, 0.19, "srgb")
    let prevL = 1
    for (const step of SCALE_STEPS) {
      const color = scale[step]
      expect(isInSrgbGamut(color)).toBe(true)
      expect(color.l).toBeLessThan(prevL)
      expect(color.h).toBe(260)
      prevL = color.l
    }
  })
})

describe("WCAG 2.1 and APCA contrast math", () => {
  test("wcagContrast matches WCAG reference bounds and alpha compositing", () => {
    expect(wcagContrast("#000000", "#ffffff")).toBe(21)
    expect(wcagContrast("#ffffff", "#ffffff")).toBe(1)
    expect(meetsWcagAA("#000000", "#ffffff")).toBe(true)
    expect(meetsWcagAAA("#000000", "#ffffff")).toBe(true)
    expect(meetsUiControlContrast("#767676", "#ffffff")).toBe(true)

    const opaque = wcagContrast(
      "oklch(0.18 0.014 260)",
      "oklch(0.99 0.002 260)"
    )
    const translucent = wcagContrast(
      "oklch(0.18 0.014 260 / 0.35)",
      "oklch(0.99 0.002 260)"
    )
    expect(translucent).toBeLessThan(opaque)
    expect(translucent).toBeGreaterThan(1)
  })

  test("apcaContrast preserves polarity (+ dark on light, - light on dark)", () => {
    const darkOnLight = apcaContrast("#111111", "#ffffff")
    const lightOnDark = apcaContrast("#ffffff", "#111111")
    expect(darkOnLight).toBeGreaterThan(95)
    expect(lightOnDark).toBeLessThan(-95)
  })

  test("meetsWcagAA and meetsUiControlContrast reject sub-threshold ratios instead of rounding up", () => {
    const almostAA = "oklch(0.5681 0 0)"
    expect(wcagContrast(almostAA, "#ffffff")).toBe(4.5)
    expect(meetsWcagAA(almostAA, "#ffffff")).toBe(false)

    const almostUI = "oklch(0.6695 0 0)"
    expect(wcagContrast(almostUI, "#ffffff")).toBe(3)
    expect(meetsUiControlContrast(almostUI, "#ffffff")).toBe(false)
  })

  test("DEFAULT_DARK_TOKENS meet APCA >= Lc 60 for mutedForeground and destructive controls", () => {
    expect(
      Math.abs(
        apcaContrast(
          DEFAULT_DARK_TOKENS.mutedForeground,
          DEFAULT_DARK_TOKENS.background
        )
      )
    ).toBeGreaterThanOrEqual(60)
    expect(
      Math.abs(
        apcaContrast(
          DEFAULT_DARK_TOKENS.mutedForeground,
          DEFAULT_DARK_TOKENS.muted
        )
      )
    ).toBeGreaterThanOrEqual(60)
    expect(
      Math.abs(
        apcaContrast(
          DEFAULT_DARK_TOKENS.destructiveForeground,
          DEFAULT_DARK_TOKENS.destructive
        )
      )
    ).toBeGreaterThanOrEqual(60)
    expect(
      Math.abs(
        apcaContrast(
          DEFAULT_DARK_TOKENS.destructive,
          DEFAULT_DARK_TOKENS.background
        )
      )
    ).toBeGreaterThanOrEqual(60)
  })
})

describe("Default OKLCH theme tokens and @layer effect-ui stylesheet", () => {
  test("every default light and dark token lies inside sRGB gamut", () => {
    for (const [mode, tokens] of [
      ["light", DEFAULT_LIGHT_TOKENS],
      ["dark", DEFAULT_DARK_TOKENS]
    ] as const) {
      for (const [name, value] of Object.entries(tokens)) {
        if (typeof value !== "string") continue
        const parsed = parseColor(value)
        expect(parsed, `${mode}.${name} should parse`).toBeDefined()
        if (parsed !== undefined) {
          expect(
            isInSrgbGamut(parsed),
            `${mode}.${name} (${value}) should be in sRGB gamut`
          ).toBe(true)
        }
      }
    }
  })

  test("DEFAULT_LIGHT_TOKENS and DEFAULT_DARK_TOKENS pass 100% of WCAG AA and UI contrast pairs", () => {
    const lightFailures = auditThemeContrast(
      themeContrastPairs(DEFAULT_LIGHT_TOKENS)
    )
    const darkFailures = auditThemeContrast(
      themeContrastPairs(DEFAULT_DARK_TOKENS)
    )
    expect(lightFailures).toEqual([])
    expect(darkFailures).toEqual([])
  })

  test("planted-error check: auditThemeContrast catches low-contrast text, control border, and focus ring", () => {
    const plantedLight = {
      ...DEFAULT_LIGHT_TOKENS,
      mutedForeground: "oklch(0.75 0.01 260)", // fails >= 4.5:1 on light surfaces
      inputBorder: "oklch(0.85 0.008 260)" // fails >= 3.0:1 on light background/surface
    }
    const lightFailures = auditThemeContrast(themeContrastPairs(plantedLight))
    const lightNames = lightFailures.map((f) => f.name)
    expect(lightNames).toContain("mutedForeground on background")
    expect(lightNames).toContain("mutedForeground on muted")
    expect(lightNames).toContain("inputBorder on background")

    const plantedDark = {
      ...DEFAULT_DARK_TOKENS,
      ring: "oklch(0.32 0.04 260)" // fails >= 3.0:1 on dark background/surface
    }
    const darkFailures = auditThemeContrast(themeContrastPairs(plantedDark))
    const darkNames = darkFailures.map((f) => f.name)
    expect(darkNames).toContain("ring on background")
    expect(darkNames).toContain("ring on surface")
  })

  test("styles/effect-ui.css stays in sync with DEFAULT_LIGHT_TOKENS and DEFAULT_DARK_TOKENS", () => {
    expect(stylesheet).toContain("@layer effect-ui {")
    expect(stylesheet).toContain(':root[data-color-scheme="light"]')
    expect(stylesheet).toContain(':root[data-color-scheme="dark"]')
    expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)")
    expect(stylesheet).not.toContain("0.01ms !important")
    expect(stylesheet).toContain("@media (prefers-color-scheme: dark)")
    expect(stylesheet).toContain(
      "@supports not (color: light-dark(white, black))"
    )
    expect(stylesheet).toContain("@supports (color: light-dark(white, black))")
    expect(stylesheet).toContain("@media (hover: hover) and (pointer: fine)")
    expect(stylesheet).toContain("@media (pointer: coarse)")
    expect(stylesheet).toContain("overscroll-behavior: contain")
    expect(stylesheet).toContain('[data-highlighted="true"]')
    expect(stylesheet).toContain('[data-highlighted=""]')
    expect(stylesheet).toContain("[data-overlay-viewport]")
    expect(stylesheet).toContain("[data-overlay-actions]")
    expect(stylesheet).toMatch(
      /\[data-overlay-popup\]\[role="dialog"\]\s*\{[^}]*scroll-snap-type:\s*y proximity;/
    )
    expect(stylesheet).toMatch(
      /\[data-overlay-popup\]\[role="dialog"\] :focus\s*\{[^}]*scroll-snap-align:\s*center;/
    )
    expect(stylesheet).toContain('[role="switch"] > span')
    expect(stylesheet).toContain("translateX(1rem)")
    expect(stylesheet).toContain("rotate(180deg)")
    expect(stylesheet).toContain("--eui-duration-fast: 100ms")
    expect(stylesheet).toContain("--eui-duration-motion: 0ms")
    expect(stylesheet).toContain("color-mix(in oklab,")
    expect(stylesheet).not.toContain("color-mix(in oklch,")
    expect(stylesheet).not.toContain("font-synthesis: none")
    expect(stylesheet).not.toContain("scrollbar-color:")
    expect(stylesheet).toContain("--eui-chart-1:")
    expect(stylesheet).toContain("--eui-chart-6:")
    expect(stylesheet).toContain("--eui-z-dropdown: 100")
    expect(stylesheet).toContain("[data-image-cropper]")
    expect(stylesheet).toContain("[data-area-picker]")
    expect(stylesheet).toContain("[data-waterfall]")
    expect(stylesheet).toContain("[data-carousel]")
    expect(stylesheet).toContain("[data-timeline]")
    expect(stylesheet).toContain("[data-scroll-picker]")
    expect(stylesheet).toContain("[data-datetime-picker]")
    expect(stylesheet).toContain("[data-trigger-menu]")
    expect(stylesheet).toContain("direction: ltr")
    expect(stylesheet).toContain("[data-segmented-control]")
    expect(stylesheet).toContain("[data-rating]")
    expect(stylesheet).toContain("[data-resize-handle]")
    expect(stylesheet).toContain("[data-time-input]")
    expect(stylesheet).toContain('[aria-current="page"]')
    expect(stylesheet).toContain("@media (forced-colors: active)")
    expect(stylesheet).toContain("forced-color-adjust: none")

    // Zero ::before/::after icon-content hacks (universal box-sizing selector is allowed).
    expect(stylesheet).not.toMatch(/(?<![\w-])content\s*:/)

    const tokenPairs: ReadonlyArray<readonly [string, string, string]> = [
      [
        TOKEN_CSS_NAMES.background,
        DEFAULT_LIGHT_TOKENS.background,
        DEFAULT_DARK_TOKENS.background
      ],
      [
        TOKEN_CSS_NAMES.surface,
        DEFAULT_LIGHT_TOKENS.surface,
        DEFAULT_DARK_TOKENS.surface
      ],
      [
        TOKEN_CSS_NAMES.muted,
        DEFAULT_LIGHT_TOKENS.muted,
        DEFAULT_DARK_TOKENS.muted
      ],
      [
        TOKEN_CSS_NAMES.foreground,
        DEFAULT_LIGHT_TOKENS.foreground,
        DEFAULT_DARK_TOKENS.foreground
      ],
      [
        TOKEN_CSS_NAMES.mutedForeground,
        DEFAULT_LIGHT_TOKENS.mutedForeground,
        DEFAULT_DARK_TOKENS.mutedForeground
      ],
      [
        TOKEN_CSS_NAMES.border,
        DEFAULT_LIGHT_TOKENS.border,
        DEFAULT_DARK_TOKENS.border
      ],
      [
        TOKEN_CSS_NAMES.inputBorder,
        DEFAULT_LIGHT_TOKENS.inputBorder,
        DEFAULT_DARK_TOKENS.inputBorder
      ],
      [
        TOKEN_CSS_NAMES.primary,
        DEFAULT_LIGHT_TOKENS.primary,
        DEFAULT_DARK_TOKENS.primary
      ],
      [
        TOKEN_CSS_NAMES.primaryForeground,
        DEFAULT_LIGHT_TOKENS.primaryForeground,
        DEFAULT_DARK_TOKENS.primaryForeground
      ],
      [
        TOKEN_CSS_NAMES.accent,
        DEFAULT_LIGHT_TOKENS.accent,
        DEFAULT_DARK_TOKENS.accent
      ],
      [
        TOKEN_CSS_NAMES.accentForeground,
        DEFAULT_LIGHT_TOKENS.accentForeground,
        DEFAULT_DARK_TOKENS.accentForeground
      ],
      [
        TOKEN_CSS_NAMES.destructive,
        DEFAULT_LIGHT_TOKENS.destructive,
        DEFAULT_DARK_TOKENS.destructive
      ],
      [
        TOKEN_CSS_NAMES.destructiveForeground,
        DEFAULT_LIGHT_TOKENS.destructiveForeground,
        DEFAULT_DARK_TOKENS.destructiveForeground
      ],
      [
        TOKEN_CSS_NAMES.ring,
        DEFAULT_LIGHT_TOKENS.ring,
        DEFAULT_DARK_TOKENS.ring
      ]
    ]
    for (const [cssVar, lightVal, darkVal] of tokenPairs) {
      const expected = `${cssVar}: light-dark(${lightVal}, ${darkVal});`
      expect(stylesheet).toContain(expected)
    }
  })

  test.each([
    { pointer: "fine", css: stylesheet.split("@media (pointer: coarse)")[0] },
    { pointer: "coarse", css: stylesheet.split("@media (pointer: coarse)")[1] }
  ])(
    "a switch thumb travels exactly the free width of its track ($pointer pointer)",
    ({ css = "" }) => {
      const rem = (pattern: RegExp) => Number(pattern.exec(css)?.[1])
      const track = rem(/ {2}\[role="switch"\] \{[^}]*?\bwidth: ([\d.]+)rem/)
      const padding = rem(/ {2}\[role="switch"\] \{[^}]*?padding: ([\d.]+)rem/)
      const thumb = rem(
        / {2}\[role="switch"\] > span \{[^}]*?\bwidth: ([\d.]+)rem/
      )
      const borders = 2 / 16
      const travel = track - 2 * padding - borders - thumb
      expect(travel).toBeGreaterThan(0)

      const checked = '[role="switch"][aria-checked="true"] > span {'
      const travels = css
        .split("\n")
        .filter((line) => line.includes(checked))
        .map((line) => /translateX\(([-\d.]+)rem\)/.exec(line)?.[1])
      expect(travels).toEqual([String(travel), String(-travel)])
    }
  )

  test("generateThemeCss outputs valid @layer light-dark CSS with fallbacks for custom tokens", () => {
    const css = generateThemeCss(DEFAULT_LIGHT_TOKENS, DEFAULT_DARK_TOKENS, {
      layer: "brand-theme"
    })
    expect(css).toContain("@layer brand-theme {")
    expect(css).toContain("@supports not (color: light-dark(white, black))")
    expect(css).toContain("@media (prefers-color-scheme: dark)")
    expect(css).toContain("@supports (color: light-dark(white, black))")
    expect(css).toContain(`--eui-primary: ${DEFAULT_LIGHT_TOKENS.primary};`)
    expect(css).toContain(`--eui-primary: ${DEFAULT_DARK_TOKENS.primary};`)
    expect(css).toContain(
      `--eui-primary: light-dark(${DEFAULT_LIGHT_TOKENS.primary}, ${DEFAULT_DARK_TOKENS.primary});`
    )
  })

  test("all 8 visual presets, chart palettes, and 240 composed combos stay inside sRGB gamut and pass WCAG AA", () => {
    const presets = listVisualPresets()
    expect(presets.length).toBe(8)

    // Maia light primary and destructive hues stay separated by >= 15 degrees
    const maiaPrimary = parseColor(VISUAL_PRESETS.maia.light.primary)
    const maiaDest = parseColor(VISUAL_PRESETS.maia.light.destructive)
    if (maiaPrimary === undefined || maiaDest === undefined) {
      throw new Error(
        "Expected Maia light primary and destructive colors to parse"
      )
    }
    expect(maiaPrimary.h).toBeGreaterThanOrEqual(42)
    expect(maiaDest.h).toBeLessThanOrEqual(22)
    expect(Math.abs(maiaPrimary.h - maiaDest.h)).toBeGreaterThanOrEqual(15)

    for (const preset of presets) {
      for (const chart of [...preset.chartLight, ...preset.chartDark]) {
        const parsed = parseColor(chart)
        expect(
          parsed !== undefined && isInSrgbGamut(parsed),
          `${preset.name} chart ${chart}`
        ).toBe(true)
      }
      const css = generatePresetCss(preset.name)
      expect(css).toContain("@media (prefers-reduced-motion: reduce)")
      expect(css).toContain("@media (forced-colors: active)")
      expect(css).toContain("@media (pointer: coarse)")
      expect(css).toContain("--ease-eui:")
      expect(css).toContain("--ease-sheet:")
      expect(css).toContain("--z-dropdown: 100")
    }

    const styles = [
      "nova",
      "vega",
      "maia",
      "lyra",
      "mira",
      "luma",
      "rhea",
      "sera"
    ] as const
    const bases = ["neutral", "slate", "zinc", "stone", "gray"] as const
    const accents = [
      "default",
      "blue",
      "emerald",
      "amber",
      "rose",
      "violet"
    ] as const
    for (const style of styles) {
      for (const baseColor of bases) {
        for (const accent of accents) {
          const composed = composeVisualPreset({
            style,
            baseColor,
            accent,
            radius: "md"
          })
          for (const mode of ["light", "dark"] as const) {
            const entries: ReadonlyArray<readonly [string, unknown]> =
              Object.entries(composed[mode])
            for (const [k, v] of entries) {
              const parsed = typeof v === "string" ? parseColor(v) : undefined
              expect(
                parsed !== undefined && isInSrgbGamut(parsed),
                `${style}/${baseColor}/${accent} ${mode}.${k}=${String(v)}`
              ).toBe(true)
            }
            expect(
              auditThemeContrast(themeContrastPairs(composed[mode])),
              `${style}/${baseColor}/${accent} ${mode}`
            ).toEqual([])
          }
        }
      }
    }
  })
})
