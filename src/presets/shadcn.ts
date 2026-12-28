import { auditThemeContrast, paintLayers } from "../theme/contrast.js"
import type { ContrastPair } from "../theme/contrast.js"
import { clampToGamut, formatOklch } from "../theme/color.js"
import type { ThemeTokens } from "../theme/tokens.js"
import {
  composeVisualPreset,
  decodePresetCode,
  encodePresetCode,
  isPresetCode,
  parsePresetColor,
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

/** `color` with its alpha set to `alpha`, as a Tailwind `text-foreground/60` class draws it. */
const withAlpha = (color: string, alpha: number): string =>
  formatOklch({ ...parsePresetColor(color), alpha })

/**
 * `color` moved in steps of 0.005 lightness away from `awayFrom` until every
 * pair `pairsFor` builds with it passes; `color` itself when it already does.
 * Only the shadcn output uses this; the `--eui-*` output keeps the preset.
 */
const nudge = (
  color: string,
  awayFrom: string,
  pairsFor: (candidate: string) => ReadonlyArray<ContrastPair>
): string => {
  const base = parsePresetColor(color)
  const step = base.l >= parsePresetColor(awayFrom).l ? 0.005 : -0.005
  for (let i = 0; i <= 40; i++) {
    let candidate = color
    if (i > 0) {
      const clamped = clampToGamut({ ...base, l: base.l + step * i }, "srgb")
      // Floor trimmed chroma to formatOklch's 4-decimal precision so rounding
      // never pushes a clamped colour back across the sRGB gamut boundary.
      const c =
        clamped.c < base.c ? Math.floor(clamped.c * 1e4) / 1e4 : clamped.c
      candidate = formatOklch({ ...clamped, c })
    }
    if (auditThemeContrast(pairsFor(candidate)).length === 0) return candidate
  }
  throw new Error(`No color near "${color}" passes the pairs drawn with it.`)
}

const text = (
  fg: string,
  bg: string,
  bgLayers?: ReadonlyArray<string>
): ContrastPair => ({
  name: `${fg} on ${bg}`,
  fg,
  bg,
  ...(bgLayers !== undefined ? { bgLayers } : {}),
  minRatio: 4.5,
  painted: true
})

/** `color` at `alpha` painted over the opaque `bg`, as an opaque colour. */
const tint = (color: string, alpha: number, bg: string): string =>
  paintLayers([bg, withAlpha(color, alpha)])

/**
 * `foreground` darkened in light mode until the tab labels shadcn-effect
 * draws pass: tabs.ts:60 uses text-foreground/60 on bg-muted. Darkening the
 * text keeps the gap between `muted` and the card that lightening `muted`
 * would close. Dark mode draws those labels in muted-foreground instead.
 */
const shadcnForeground = (t: ThemeTokens, dark: boolean): string =>
  nudge(t.foreground, t.muted, (foreground) => [
    ...(dark ? [] : [text(withAlpha(foreground, 0.6), t.muted)]),
    text(foreground, t.muted),
    text(foreground, t.background),
    text(foreground, t.surface)
  ])

/**
 * `destructive` moved away from the surfaces until the error captions and
 * tinted destructive fills pass in both sRGB and Display P3: attachment.ts:83
 * uses text-destructive/80 on the page or a card.
 */
const shadcnDestructive = (t: ThemeTokens, dark: boolean): string => {
  const tintAlpha = dark ? 0.2 : 0.1
  return nudge(t.destructive, t.surface, (destructive) => [
    text(destructive, t.background),
    text(destructive, t.surface),
    text(destructive, tint(destructive, tintAlpha, t.background), [
      t.background,
      withAlpha(destructive, tintAlpha)
    ]),
    text(withAlpha(destructive, 0.8), t.background),
    text(withAlpha(destructive, 0.8), t.surface),
    text(withAlpha(destructive, 0.9), t.surface)
  ])
}

/**
 * `primary` moved away from `primary-foreground` until the default button's
 * hover passes in both sRGB and Display P3: button.ts:11 draws
 * text-primary-foreground on hover:bg-primary/80 over the page or a card
 * (also badge.ts:10, bubble.ts:16).
 */
const shadcnPrimary = (t: ThemeTokens): string =>
  nudge(t.primary, t.primaryForeground, (primary) => [
    text(t.primaryForeground, primary),
    text(t.primaryForeground, tint(primary, 0.8, t.background), [
      t.background,
      withAlpha(primary, 0.8)
    ]),
    text(t.primaryForeground, tint(primary, 0.8, t.surface), [
      t.surface,
      withAlpha(primary, 0.8)
    ]),
    text(primary, t.background)
  ])

const toShadcnColors = (
  t: ThemeTokens,
  chart: VisualPreset["chartLight"],
  dark: boolean
): ShadcnColors => {
  const foreground = shadcnForeground(t, dark)
  const primary = shadcnPrimary(t)
  return {
    background: t.background,
    foreground,
    card: t.surface,
    "card-foreground": foreground,
    popover: t.surface,
    "popover-foreground": foreground,
    primary,
    "primary-foreground": t.primaryForeground,
    secondary: t.muted,
    "secondary-foreground": foreground,
    muted: t.muted,
    "muted-foreground": t.mutedForeground,
    accent: t.accent,
    "accent-foreground": t.accentForeground,
    destructive: shadcnDestructive(t, dark),
    border: t.border,
    input: t.inputBorder,
    ring: t.ring,
    "chart-1": chart[0],
    "chart-2": chart[1],
    "chart-3": chart[2],
    "chart-4": chart[3],
    "chart-5": chart[4],
    sidebar: t.surface,
    "sidebar-foreground": foreground,
    "sidebar-primary": primary,
    "sidebar-primary-foreground": t.primaryForeground,
    "sidebar-accent": t.accent,
    "sidebar-accent-foreground": t.accentForeground,
    "sidebar-border": t.border,
    "sidebar-ring": t.ring
  }
}

const resolvePreset = (
  styleOrCode: string
): { readonly label: string; readonly preset: VisualPreset } => {
  if (isPresetCode(styleOrCode)) {
    const spec = decodePresetCode(styleOrCode)
    return { label: encodePresetCode(spec), preset: composeVisualPreset(spec) }
  }
  const name = decodePresetName(styleOrCode)
  return { label: name, preset: VISUAL_PRESETS[name] }
}

/**
 * Maps one of the 8 audited styles or a `v1-...` preset code onto shadcn's
 * variable names for light and dark. Pure and browser-safe; browser-only apps
 * without Node types can import it directly from `effect-ui-extra/presets`.
 * Throws when the style or code is invalid.
 */
export const shadcnTheme = (styleOrCode: string): ShadcnTheme => {
  const { label, preset } = resolvePreset(styleOrCode)
  return {
    preset: label,
    radius: preset.radiusLg,
    light: toShadcnColors(preset.light, preset.chartLight, false),
    dark: toShadcnColors(preset.dark, preset.chartDark, true)
  }
}

/**
 * The contrast pairs shadcn-effect's components draw from one colour set:
 * text at 4.5:1 and control borders, focus rings and chart marks at 3:1.
 * Every pair is measured as a browser paints it, from 8-bit pixels in both
 * sRGB and Display P3 output spaces.
 * shadcn-effect's destructive button and badge draw `text-destructive` on
 * `bg-destructive/10` (light) and `/20` (dark), so `dark` picks that tint.
 */
export const shadcnContrastPairs = (
  colors: ShadcnColors,
  options: { readonly dark?: boolean } = {}
): ReadonlyArray<ContrastPair> => {
  const pair =
    (minRatio: number) =>
    (fg: ShadcnColorVariable, bg: ShadcnColorVariable) => ({
      name: `${fg} on ${bg}`,
      fg: colors[fg],
      bg: colors[bg],
      minRatio,
      painted: true
    })
  const text = pair(4.5)
  const ui = pair(3)
  // Text drawn with an alpha (such as text-foreground/60), composited over its background.
  const faded = (
    fg: ShadcnColorVariable,
    alpha: number,
    bg: ShadcnColorVariable
  ) => ({
    name: `${fg}/${Math.round(alpha * 100)} on ${bg}`,
    fg: withAlpha(colors[fg], alpha),
    bg: colors[bg],
    minRatio: 4.5,
    painted: true
  })
  // Opaque text on a fill drawn with an alpha over a surface.
  const onTint = (
    fg: ShadcnColorVariable,
    fill: ShadcnColorVariable,
    alpha: number,
    over: ShadcnColorVariable
  ) => ({
    name: `${fg} on ${fill}/${Math.round(alpha * 100)} over ${over}`,
    fg: colors[fg],
    bg: tint(colors[fill], alpha, colors[over]),
    bgLayers: [colors[over], withAlpha(colors[fill], alpha)],
    minRatio: 4.5,
    painted: true
  })
  const destructiveAlpha = options.dark === true ? 0.2 : 0.1
  return [
    // tabs.ts:60 draws inactive labels as text-foreground/60 on bg-muted in
    // light mode and as text-muted-foreground in dark mode.
    ...(options.dark === true ? [] : [faded("foreground", 0.6, "muted")]),
    // sidebar.ts:320 group labels.
    faded("sidebar-foreground", 0.7, "sidebar"),
    // alert.ts:9 destructive alert descriptions on bg-card.
    faded("destructive", 0.9, "card"),
    // attachment.ts:83 error captions.
    faded("destructive", 0.8, "background"),
    faded("destructive", 0.8, "card"),
    // button.ts:11 default hover, also badge.ts:10 and bubble.ts:16.
    onTint("primary-foreground", "primary", 0.8, "background"),
    onTint("primary-foreground", "primary", 0.8, "card"),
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
      bgLayers: [
        colors.background,
        withAlpha(colors.destructive, destructiveAlpha)
      ],
      minRatio: 4.5,
      painted: true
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
 * Writes a shadcn theme as CSS for a shadcn-effect or Fibre UI app. The file
 * wins in either import order whether `.dark` sits on `<html>`, `<body>`, or a
 * subtree. On `<html>`, `:root:root` and `:root.dark.dark.dark` are more
 * specific than the `:root` and `.dark` rules shadcn's `init` writes, and than
 * the `:root.dark:not([data-theme])` of Fibre UI's default theme. Below it,
 * `html .dark` beats `.dark` but not `[data-theme="<name>"].dark`, so an element
 * that picks a Fibre UI theme of its own keeps that theme.
 * `:root[data-color-scheme="dark"]` and `"system"` match effect-ui-extra/page's
 * `preferencesScript()`. Without that attribute only `.dark` turns the theme
 * dark, because an app that uses the class alone may be light on a dark system.
 * The attribute changes only these variables: shadcn's `dark:` classes still
 * wait for `.dark`.
 */
export const generateShadcnCss = (styleOrCode: string): string => {
  const theme = shadcnTheme(styleOrCode)
  return `/* effect-ui-extra preset for shadcn-effect: ${theme.preset} */
:root:root {
  --radius: ${theme.radius};
${declarations(theme.light, "  ")}
}

:root.dark.dark.dark,
html .dark,
:root[data-color-scheme="dark"] {
${declarations(theme.dark, "  ")}
}

@media (prefers-color-scheme: dark) {
  :root[data-color-scheme="system"] {
${declarations(theme.dark, "    ")}
  }
}
`
}
