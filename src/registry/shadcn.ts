import { compositeOver } from "../theme/contrast.js"
import type { ContrastPair } from "../theme/contrast.js"
import { formatOklch, parseColor, srgbToOklch } from "../theme/color.js"
import type { ThemeTokens } from "../theme/tokens.js"
import {
  composeVisualPreset,
  decodePresetCode,
  encodePresetCode,
  VISUAL_PRESETS
} from "./presets.js"
import type { VisualPreset } from "./presets.js"
import { decodePresetName } from "./schema.js"

/**
 * The 31 colour variables shadcn-effect's `init` writes for light and dark
 * (`registry/init.ts` at shadcn-labs/shadcn-effect@3fc495d). `radius` is the
 * 32nd light variable and is not a colour.
 */
export const SHADCN_COLOR_VARIABLES = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring"
] as const

export type ShadcnColorVariable = (typeof SHADCN_COLOR_VARIABLES)[number]

export type ShadcnColors = Readonly<Record<ShadcnColorVariable, string>>

/** A preset written in shadcn's variable names, as shadcn-effect reads them. */
export interface ShadcnTheme {
  /** Preset label: a style name or a normalised `v1-...` code. */
  readonly preset: string
  /** shadcn's `--radius`, the large corner radius it derives the others from. */
  readonly radius: string
  readonly light: ShadcnColors
  readonly dark: ShadcnColors
}

const toShadcnColors = (
  t: ThemeTokens,
  chart: VisualPreset["chartLight"]
): ShadcnColors => ({
  background: t.background,
  foreground: t.foreground,
  card: t.surface,
  "card-foreground": t.foreground,
  popover: t.surface,
  "popover-foreground": t.foreground,
  primary: t.primary,
  "primary-foreground": t.primaryForeground,
  secondary: t.muted,
  "secondary-foreground": t.foreground,
  muted: t.muted,
  "muted-foreground": t.mutedForeground,
  accent: t.accent,
  "accent-foreground": t.accentForeground,
  destructive: t.destructive,
  border: t.border,
  input: t.inputBorder,
  ring: t.ring,
  "chart-1": chart[0],
  "chart-2": chart[1],
  "chart-3": chart[2],
  "chart-4": chart[3],
  "chart-5": chart[4],
  sidebar: t.surface,
  "sidebar-foreground": t.foreground,
  "sidebar-primary": t.primary,
  "sidebar-primary-foreground": t.primaryForeground,
  "sidebar-accent": t.accent,
  "sidebar-accent-foreground": t.accentForeground,
  "sidebar-border": t.border,
  "sidebar-ring": t.ring
})

const resolvePreset = (
  styleOrCode: string
): { readonly label: string; readonly preset: VisualPreset } => {
  if (styleOrCode.trim().toLowerCase().startsWith("v1-")) {
    const spec = decodePresetCode(styleOrCode)
    return { label: encodePresetCode(spec), preset: composeVisualPreset(spec) }
  }
  const name = decodePresetName(styleOrCode)
  return { label: name, preset: VISUAL_PRESETS[name] }
}

/**
 * Maps one of the 8 audited styles or a `v1-...` preset code onto shadcn's
 * variable names for light and dark. Pure, so a browser page can call it.
 * Throws when the style or code is invalid.
 */
export const shadcnTheme = (styleOrCode: string): ShadcnTheme => {
  const { label, preset } = resolvePreset(styleOrCode)
  return {
    preset: label,
    radius: preset.radiusLg,
    light: toShadcnColors(preset.light, preset.chartLight),
    dark: toShadcnColors(preset.dark, preset.chartDark)
  }
}

/** `color` at `alpha` composited over the opaque `bg`, as an opaque colour. */
const tint = (color: string, alpha: number, bg: string): string => {
  const parsed = parseColor(color)
  if (parsed === undefined) throw new Error(`Invalid color string: "${color}"`)
  const rgb = compositeOver({ ...parsed, alpha }, bg)
  return formatOklch(srgbToOklch({ ...rgb, alpha: 1 }))
}

/**
 * The contrast pairs shadcn-effect's components draw from one colour set:
 * text at 4.5:1 and control borders, focus rings and chart marks at 3:1.
 * shadcn-effect's destructive button and badge draw `text-destructive` on
 * `bg-destructive/10` (light) and `/20` (dark), so `dark` picks that tint.
 */
export const shadcnContrastPairs = (
  colors: ShadcnColors,
  options: { readonly dark?: boolean } = {}
): ReadonlyArray<ContrastPair> => {
  const text = (fg: ShadcnColorVariable, bg: ShadcnColorVariable) => ({
    name: `${fg} on ${bg}`,
    fg: colors[fg],
    bg: colors[bg],
    minRatio: 4.5
  })
  const ui = (fg: ShadcnColorVariable, bg: ShadcnColorVariable) => ({
    name: `${fg} on ${bg}`,
    fg: colors[fg],
    bg: colors[bg],
    minRatio: 3
  })
  const destructiveAlpha = options.dark === true ? 0.2 : 0.1
  return [
    text("foreground", "background"),
    text("card-foreground", "card"),
    text("popover-foreground", "popover"),
    text("primary-foreground", "primary"),
    text("primary", "background"),
    text("secondary-foreground", "secondary"),
    text("muted-foreground", "muted"),
    text("muted-foreground", "background"),
    text("muted-foreground", "card"),
    text("accent-foreground", "accent"),
    text("destructive", "background"),
    text("destructive", "card"),
    {
      name: `destructive on destructive/${destructiveAlpha * 100}`,
      fg: colors.destructive,
      bg: tint(colors.destructive, destructiveAlpha, colors.background),
      minRatio: 4.5
    },
    text("sidebar-foreground", "sidebar"),
    text("sidebar-primary-foreground", "sidebar-primary"),
    text("sidebar-accent-foreground", "sidebar-accent"),
    ui("input", "background"),
    ui("input", "card"),
    ui("ring", "background"),
    ui("ring", "card"),
    ui("sidebar-ring", "sidebar"),
    ui("chart-1", "background"),
    ui("chart-2", "background"),
    ui("chart-3", "background"),
    ui("chart-4", "background"),
    ui("chart-5", "background")
  ]
}

const declarations = (colors: ShadcnColors, indent: string): string =>
  SHADCN_COLOR_VARIABLES.map(
    (name) => `${indent}--${name}: ${colors[name]};`
  ).join("\n")

/**
 * Writes a shadcn theme as CSS for a shadcn-effect app. The selectors are
 * `:root:root` and `:root.dark`, one step more specific than the `:root` and
 * `.dark` rules shadcn's `init` writes, so this file wins wherever the app
 * imports it. `[data-color-scheme="dark"]` matches effect-ui-extra/page's
 * `preferencesScript()`.
 */
export const generateShadcnCss = (styleOrCode: string): string => {
  const theme = shadcnTheme(styleOrCode)
  return `/* effect-ui-extra preset for shadcn-effect: ${theme.preset} */
:root:root {
  --radius: ${theme.radius};
${declarations(theme.light, "  ")}
}

:root.dark,
:root[data-color-scheme="dark"] {
${declarations(theme.dark, "  ")}
}
`
}
