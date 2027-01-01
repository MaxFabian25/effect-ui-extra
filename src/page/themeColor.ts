import { oklchToSrgb, parseColor } from "../theme/color.js"

/**
 * Blends a hex, `rgb(...)` or `oklch(...)` theme color toward black by
 * `clamp01(dim) * clamp01(alpha)`, matching a modal or sheet backdrop overlay.
 * The transparency of the color itself is ignored.
 */
export const blendThemeColor = (
  baseColor: string,
  dim: number,
  alpha = 0.45
): string | undefined => {
  const color = parseColor(baseColor)
  if (color === undefined) return undefined
  const shade = Math.max(0, Math.min(1, dim)) * Math.max(0, Math.min(1, alpha))
  const { b, g, r } = oklchToSrgb(color)
  // The way through OKLCH moves a channel by a tiny fraction, which the first rounding takes out.
  const byte = (channel: number) =>
    Math.round(
      Math.max(0, Math.min(255, Math.round(channel * 255))) * (1 - shade)
    )
      .toString(16)
      .padStart(2, "0")
  return `#${byte(r)}${byte(g)}${byte(b)}`
}

export interface ThemeColorDimmer {
  readonly write: (dim: number) => void
  readonly restore: () => void
}

/**
 * Dims existing `<meta name="theme-color">` tags in `doc` so mobile browser
 * chrome darkens with an open modal or sheet backdrop. Writes only when the
 * rounded shade changes (avoiding expensive per-frame Safari chrome re-tints),
 * and leaves pages without a `theme-color` meta tag untouched.
 */
export const createThemeColorDimmer = (
  doc: Pick<Document, "querySelectorAll">,
  alpha = 0.45
): ThemeColorDimmer => {
  let metas: Array<HTMLMetaElement> = []
  let originals: Array<string> = []
  let active = false
  let lastShade = -1

  return {
    write: (dim: number) => {
      if (!active) {
        metas = Array.from(
          doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
        )
        originals = metas.map((m) => m.content)
        active = true
      }
      const shade =
        Math.round(Math.max(0, Math.min(1, dim)) * alpha * 100) / 100
      if (shade === lastShade) return
      lastShade = shade
      for (let i = 0; i < metas.length; i++) {
        const meta = metas[i]
        const orig = originals[i]
        if (meta === undefined || orig === undefined) continue
        const blended = blendThemeColor(orig, dim, alpha)
        if (blended !== undefined) {
          meta.content = blended
        }
      }
    },
    restore: () => {
      if (!active) return
      active = false
      lastShade = -1
      for (let i = 0; i < metas.length; i++) {
        const meta = metas[i]
        const orig = originals[i]
        if (meta !== undefined && orig !== undefined) {
          meta.content = orig
        }
      }
    }
  }
}
