import { oklchToP3, oklchToSrgb, parseColor, srgbToLinear } from "./color.js"
import type { OklchColor } from "./color.js"

const resolve = (input: OklchColor | string): OklchColor => {
  if (typeof input !== "string") return input
  const parsed = parseColor(input)
  if (parsed === undefined) {
    throw new Error(`Invalid color string: "${input}"`)
  }
  return parsed
}

/**
 * WCAG 2.1 relative luminance in `[0, 1]`.
 */
export const relativeLuminance = (input: OklchColor | string): number => {
  const rgb = oklchToSrgb(resolve(input))
  const r = srgbToLinear(rgb.r)
  const g = srgbToLinear(rgb.g)
  const b = srgbToLinear(rgb.b)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Composites a semi-transparent foreground color over an opaque background.
 */
export const compositeOver = (
  fg: OklchColor | string,
  bg: OklchColor | string
): { readonly r: number; readonly g: number; readonly b: number } => {
  const f = oklchToSrgb(resolve(fg))
  const b = oklchToSrgb(resolve(bg))
  const a = f.alpha
  return {
    r: f.r * a + b.r * (1 - a),
    g: f.g * a + b.g * (1 - a),
    b: f.b * a + b.b * (1 - a)
  }
}

interface Rgb {
  readonly r: number
  readonly g: number
  readonly b: number
}

type PaintSpace = "srgb" | "p3"

/** Relative luminance of sRGB or Display P3 channels in `[0, 1]`. */
const luminance = (c: Rgb, space: PaintSpace = "srgb"): number =>
  space === "p3"
    ? 0.22897456 * srgbToLinear(c.r) +
      0.69173852 * srgbToLinear(c.g) +
      0.07928691 * srgbToLinear(c.b)
    : 0.2126 * srgbToLinear(c.r) +
      0.7152 * srgbToLinear(c.g) +
      0.0722 * srgbToLinear(c.b)

const ratioOf = (fg: Rgb, bg: Rgb, space: PaintSpace = "srgb"): number => {
  const l1 = luminance(fg, space)
  const l2 = luminance(bg, space)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const rawWcagContrast = (
  fg: OklchColor | string,
  bg: OklchColor | string
): number => ratioOf(compositeOver(fg, bg), oklchToSrgb(resolve(bg)))

const to8Bit = (c: number): number => Math.round(c * 255)

/** `layers` painted bottom to top in 8-bit sRGB or Display P3; the bottom layer is opaque. */
const paint = (
  layers: ReadonlyArray<OklchColor | string>,
  space: PaintSpace = "srgb"
): Rgb => {
  let px: Rgb = { r: 0, g: 0, b: 0 }
  layers.forEach((layer, i) => {
    const resolved = resolve(layer)
    const c = space === "p3" ? oklchToP3(resolved) : oklchToSrgb(resolved)
    const a = i === 0 ? 255 : to8Bit(c.alpha)
    const blend = (src: number, dst: number) =>
      Math.round((to8Bit(src) * a + dst * (255 - a)) / 255)
    px = { r: blend(c.r, px.r), g: blend(c.g, px.g), b: blend(c.b, px.b) }
  })
  return px
}

/**
 * `layers` painted bottom to top, each over the result so far, the way a
 * browser paints them: every colour and alpha is rounded to 8-bit sRGB, and
 * each blend is rounded to 8 bits. The bottom layer is taken as opaque.
 * Returns the painted colour as `#rrggbb`.
 */
export const paintLayers = (
  layers: ReadonlyArray<OklchColor | string>
): string => {
  const { b, g, r } = paint(layers, "srgb")
  const hex = (v: number) => v.toString(16).padStart(2, "0")
  return `#${hex(r)}${hex(g)}${hex(b)}`
}

const paintedWcagContrastIn = (
  fg: OklchColor | string,
  bgLayers: ReadonlyArray<OklchColor | string>,
  space: PaintSpace
): number => {
  // 8-bit pixel `c` with each channel moved `by` steps, as channels in [0, 1].
  const step = (c: Rgb, by: number): Rgb => {
    const move = (v: number) => Math.min(255, Math.max(0, v + by)) / 255
    return { r: move(c.r), g: move(c.g), b: move(c.b) }
  }
  const text = paint([...bgLayers, fg], space)
  const back = paint(bgLayers, space)
  const [light, dark] =
    luminance(step(text, 0), space) >= luminance(step(back, 0), space)
      ? [text, back]
      : [back, text]
  return ratioOf(step(light, -1), step(dark, 1), space)
}

/**
 * Worst-case WCAG 2.1 ratio of `fg` painted over `bgLayers` across both 8-bit
 * sRGB and 8-bit Display P3 displays. Browsers round alpha blends their own
 * way (up to one 8-bit step per channel), and wide-gamut Display P3 blends
 * saturated colours differently from sRGB, so both output spaces are measured
 * with a one-step safety margin and the lower ratio wins.
 */
const paintedWcagContrast = (
  fg: OklchColor | string,
  bg: OklchColor | string,
  bgLayers?: ReadonlyArray<OklchColor | string>
): number => {
  const stack = bgLayers !== undefined && bgLayers.length > 0 ? bgLayers : [bg]
  return Math.min(
    paintedWcagContrastIn(fg, stack, "srgb"),
    paintedWcagContrastIn(fg, stack, "p3")
  )
}

/**
 * WCAG 2.1 contrast ratio in `[1, 21]`, compositing alpha foregrounds over `bg`.
 */
export const wcagContrast = (
  fg: OklchColor | string,
  bg: OklchColor | string
): number => Math.round(rawWcagContrast(fg, bg) * 100) / 100

export const meetsWcagAA = (
  fg: OklchColor | string,
  bg: OklchColor | string,
  largeText = false
): boolean => rawWcagContrast(fg, bg) >= (largeText ? 3.0 : 4.5)

export const meetsWcagAAA = (
  fg: OklchColor | string,
  bg: OklchColor | string,
  largeText = false
): boolean => rawWcagContrast(fg, bg) >= (largeText ? 4.5 : 7.0)

export const meetsUiControlContrast = (
  control: OklchColor | string,
  bg: OklchColor | string
): boolean => rawWcagContrast(control, bg) >= 3.0

/**
 * APCA W3 0.0.98G-4g perceptual lightness contrast (`Lc`), signed:
 * positive = dark text on light background, negative = light text on dark background.
 */
export const apcaContrast = (
  text: OklchColor | string,
  bg: OklchColor | string
): number => {
  const t = compositeOver(text, bg)
  const b = oklchToSrgb(resolve(bg))

  const yOf = (rgb: {
    readonly r: number
    readonly g: number
    readonly b: number
  }) =>
    0.2126729 * Math.pow(rgb.r, 2.4) +
    0.7151522 * Math.pow(rgb.g, 2.4) +
    0.072175 * Math.pow(rgb.b, 2.4)

  const softClamp = (y: number) =>
    y > 0.022 ? y : y + Math.pow(0.022 - y, 1.414)

  const txtY = softClamp(yOf(t))
  const bgY = softClamp(yOf(b))

  if (Math.abs(bgY - txtY) < 0.0005) return 0

  if (bgY > txtY) {
    const sapc = (Math.pow(bgY, 0.56) - Math.pow(txtY, 0.57)) * 1.14
    const out = sapc < 0.1 ? 0 : (sapc - 0.027) * 100
    return Math.round(out * 10) / 10
  }
  const sapc = (Math.pow(bgY, 0.65) - Math.pow(txtY, 0.62)) * 1.14
  const out = sapc > -0.1 ? 0 : (sapc + 0.027) * 100
  return Math.round(out * 10) / 10
}

export interface ContrastPair {
  readonly name: string
  readonly fg: string
  readonly bg: string
  /**
   * Optional bottom-to-top background stack (opaque surface followed by any
   * translucent fills) used when `painted` is true so both sRGB and Display P3
   * composite the stack natively without collapsing intermediate layers to sRGB.
   */
  readonly bgLayers?: ReadonlyArray<string>
  readonly minRatio: number
  /**
   * Measure the pair from 8-bit pixels in both sRGB and Display P3, as a
   * browser paints it, with a one-step rounding margin in each space, taking
   * the lower ratio. Rounding and wide-gamut alpha blending can push a pair
   * below its minimum even when full-precision sRGB math passes.
   */
  readonly painted?: boolean
}

export interface ContrastFailure {
  readonly name: string
  readonly fg: string
  readonly bg: string
  readonly ratio: number
  readonly minRatio: number
}

/**
 * Audits a list of semantic color token pairs and returns every pair that
 * falls below its minimum WCAG 2.1 contrast ratio.
 */
export const auditThemeContrast = (
  pairs: ReadonlyArray<ContrastPair>
): ReadonlyArray<ContrastFailure> => {
  const failures: Array<ContrastFailure> = []
  for (const pair of pairs) {
    const raw =
      pair.painted === true
        ? paintedWcagContrast(pair.fg, pair.bg, pair.bgLayers)
        : rawWcagContrast(pair.fg, pair.bg)
    if (raw < pair.minRatio) {
      failures.push({
        name: pair.name,
        fg: pair.fg,
        bg: pair.bg,
        ratio: Math.round(raw * 100) / 100,
        minRatio: pair.minRatio
      })
    }
  }
  return failures
}
