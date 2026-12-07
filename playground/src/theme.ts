import {
  AccentColorSchema,
  BaseColorSchema,
  decodePresetCode,
  encodePresetCode,
  generateShadcnCss,
  PresetNameSchema,
  RadiusScaleSchema,
  shadcnContrastPairs,
  shadcnTheme
} from "effect-ui-extra/presets"
import type { PresetSpec } from "effect-ui-extra/presets"
import {
  apcaContrast,
  auditThemeContrast,
  wcagContrast
} from "effect-ui-extra/theme"

export type Mode = "light" | "dark"

export const STYLES = PresetNameSchema.literals
export const BASES = BaseColorSchema.literals
export const ACCENTS = AccentColorSchema.literals
export const RADII = RadiusScaleSchema.literals

export const DEFAULT_SPEC: PresetSpec = {
  style: "vega",
  baseColor: "neutral",
  accent: "default",
  radius: "md"
}

export const codeOf = (spec: PresetSpec): string => encodePresetCode(spec)

/**
 * Decodes a URL `preset` query value, falling back to `DEFAULT_SPEC` with a
 * user-facing status notice when the value is invalid.
 */
export const readCode = (
  raw: string | null
): { readonly spec: PresetSpec; readonly notice: string | null } => {
  if (raw === null || raw.trim() === "") {
    return { spec: DEFAULT_SPEC, notice: null }
  }
  try {
    return { spec: decodePresetCode(raw.trim()), notice: null }
  } catch {
    return {
      spec: DEFAULT_SPEC,
      notice: `"${raw}" is not a valid preset code. Showing the default style (${codeOf(DEFAULT_SPEC)}).`
    }
  }
}

export const readMode = (raw: string | null): Mode =>
  raw === "dark" ? "dark" : "light"

export const rootCss = (spec: PresetSpec): string =>
  generateShadcnCss(codeOf(spec))

export interface AuditRow {
  readonly name: string
  readonly fg: string
  readonly bg: string
  readonly ratio: number
  readonly minRatio: number
  readonly apca: number
  readonly pass: boolean
}

export interface Audit {
  readonly rows: ReadonlyArray<AuditRow>
  readonly failures: number
}

export const auditFor = (spec: PresetSpec, mode: Mode): Audit => {
  const theme = shadcnTheme(codeOf(spec))
  const pairs = shadcnContrastPairs(theme[mode], { dark: mode === "dark" })
  const failed = new Set(
    auditThemeContrast(pairs).map((failure) => failure.name)
  )
  return {
    rows: pairs.map((pair) => ({
      name: pair.name,
      fg: pair.fg,
      bg: pair.bg,
      ratio: wcagContrast(pair.fg, pair.bg),
      minRatio: pair.minRatio,
      apca: apcaContrast(pair.fg, pair.bg),
      pass: !failed.has(pair.name)
    })),
    failures: failed.size
  }
}
