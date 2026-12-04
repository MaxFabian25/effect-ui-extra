import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AccentColorSchema,
  BaseColorSchema,
  composeVisualPreset,
  decodePresetCode,
  generateShadcnCss,
  PresetNameSchema,
  RadiusScaleSchema,
  SHADCN_COLOR_VARIABLES,
  shadcnContrastPairs,
  shadcnTheme
} from "../../src/presets/index.js"
import type { ShadcnColors } from "../../src/presets/index.js"
import { readProjectUiConfig, runCli } from "../../src/presets/cli.js"
import {
  auditThemeContrast,
  formatOklch,
  parseColor
} from "../../src/theme/index.js"

const ColorVars = Schema.Record(Schema.String, Schema.String)
// Saved from shadcn-effect's registry/init.ts at the commit the fixture names.
const fixture = Schema.decodeUnknownSync(
  Schema.Struct({
    source: Schema.String,
    commit: Schema.String,
    savedOn: Schema.String,
    cssVars: Schema.Struct({ light: ColorVars, dark: ColorVars })
  }),
  { onExcessProperty: "error" }
)(
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "fixtures/shadcn-effect-init.json"),
      "utf8"
    )
  )
)

const STYLES = PresetNameSchema.literals
const BASES = BaseColorSchema.literals
const ACCENTS = AccentColorSchema.literals
const RADII = RadiusScaleSchema.literals
const ALL_CODES = STYLES.flatMap((style) =>
  BASES.flatMap((base) =>
    ACCENTS.flatMap((accent) =>
      RADII.map((radius) => `v1-${style}-${base}-${accent}-${radius}`)
    )
  )
)

const audit = (styleOrCode: string) => {
  const theme = shadcnTheme(styleOrCode)
  return [
    ...auditThemeContrast(shadcnContrastPairs(theme.light)).map((f) => ({
      mode: "light",
      ...f
    })),
    ...auditThemeContrast(shadcnContrastPairs(theme.dark, { dark: true })).map(
      (f) => ({ mode: "dark", ...f })
    )
  ]
}

/** Every `--name: value;` declaration inside the first block `selector` opens. */
const declaredNames = (
  css: string,
  selector: string
): ReadonlyArray<string> => {
  const start = css.indexOf(`${selector} {`)
  const block = css.slice(start, css.indexOf("}", start))
  return [...block.matchAll(/--([\w-]+):/g)].map((m) => m[1] ?? "")
}

const withTmp = <A>(f: (dir: string) => A): A => {
  const dir = mkdtempSync(join(tmpdir(), "effect-ui-shadcn-"))
  try {
    return f(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("shadcn variable adapter", () => {
  it("writes exactly the variables shadcn-effect's init defines, in light and dark", () => {
    expect(fixture.commit).toStartWith("3fc495d")
    const sorted = (names: ReadonlyArray<string>) => [...names].sort()
    const light = sorted(Object.keys(fixture.cssVars.light))
    const dark = sorted(Object.keys(fixture.cssVars.dark))
    // Light holds the 31 colours plus `radius`; dark holds the colours only.
    expect([light.length, dark.length]).toEqual([32, 31])
    const css = generateShadcnCss("nova")
    expect(sorted(declaredNames(css, ":root:root"))).toEqual(light)
    expect(
      sorted(declaredNames(css, ':root[data-color-scheme="dark"]'))
    ).toEqual(dark)
    const theme = shadcnTheme("nova")
    expect(sorted(Object.keys(theme.light))).toEqual(dark)
    expect(sorted(Object.keys(theme.dark))).toEqual(dark)
  })

  it.each(STYLES)(
    "audits the %s style with 0 failures in light and dark",
    (style) => {
      expect(audit(style)).toEqual([])
    }
  )

  it("audits every preset code with 0 failures, covering each base color and accent", () => {
    expect(ALL_CODES.length).toBe(1200)
    const failures = ALL_CODES.flatMap((code) =>
      audit(code).map((f) => `${code} ${f.mode} ${f.name} ${f.ratio}`)
    )
    expect(failures).toEqual([])
  })

  it("passes the text shadcn-effect draws with an alpha, for every style and code", () => {
    // Classes at shadcn-effect 3fc495d, registry/new-york/ui. Each is drawn
    // with Tailwind's color-mix(... N%, transparent) over the named surface.
    const fade = (color: string, alpha: number) => {
      const parsed = parseColor(color)
      if (parsed === undefined) throw new Error(color)
      return formatOklch({ ...parsed, alpha })
    }
    const failures = [...STYLES, ...ALL_CODES].flatMap((preset) => {
      const theme = shadcnTheme(preset)
      const pairs = (c: ShadcnColors, light: boolean) => [
        // tabs.ts:60, light mode only (dark uses text-muted-foreground).
        ...(light
          ? [
              {
                name: "tabs foreground/60 on muted",
                fg: fade(c.foreground, 0.6),
                bg: c.muted,
                minRatio: 4.5
              }
            ]
          : []),
        // sidebar.ts:320 group labels.
        {
          name: "sidebar-foreground/70 on sidebar",
          fg: fade(c["sidebar-foreground"], 0.7),
          bg: c.sidebar,
          minRatio: 4.5
        },
        // alert.ts:9 destructive descriptions.
        {
          name: "destructive/90 on card",
          fg: fade(c.destructive, 0.9),
          bg: c.card,
          minRatio: 4.5
        },
        // attachment.ts:83 error captions.
        {
          name: "destructive/80 on background",
          fg: fade(c.destructive, 0.8),
          bg: c.background,
          minRatio: 4.5
        },
        {
          name: "destructive/80 on card",
          fg: fade(c.destructive, 0.8),
          bg: c.card,
          minRatio: 4.5
        }
      ]
      return [
        ...auditThemeContrast(pairs(theme.light, true)).map(
          (f) => `${preset} light ${f.name} ${f.ratio}`
        ),
        ...auditThemeContrast(pairs(theme.dark, false)).map(
          (f) => `${preset} dark ${f.name} ${f.ratio}`
        )
      ]
    })
    expect(failures).toEqual([])
  })

  it("audits the alpha-text pairs in shadcnContrastPairs, light and dark", () => {
    const names = (dark: boolean) =>
      shadcnContrastPairs(shadcnTheme("nova").light, { dark }).map(
        (p) => p.name
      )
    const alphaPairs = [
      "foreground/60 on muted",
      "sidebar-foreground/70 on sidebar",
      "destructive/90 on card",
      "destructive/80 on background",
      "destructive/80 on card"
    ]
    expect(names(false).filter((name) => alphaPairs.includes(name))).toEqual(
      alphaPairs
    )
    expect(names(true)).not.toContain("foreground/60 on muted")
  })

  it("carries the same colours and radius as the --eui-* theme for every preset code", () => {
    const mismatches = ALL_CODES.flatMap((code) => {
      const eui = composeVisualPreset(decodePresetCode(code))
      const theme = shadcnTheme(code)
      const expected = {
        radius: eui.radiusLg,
        light: [
          eui.light.background,
          eui.light.surface,
          eui.light.primary,
          eui.light.accent,
          eui.light.inputBorder,
          eui.light.ring,
          ...eui.chartLight.slice(0, 5)
        ],
        dark: [
          eui.dark.background,
          eui.dark.surface,
          eui.dark.primary,
          eui.dark.accent,
          eui.dark.inputBorder,
          eui.dark.ring,
          ...eui.chartDark.slice(0, 5)
        ]
      }
      const pick = (c: ShadcnColors) => [
        c.background,
        c.card,
        c.primary,
        c.accent,
        c.input,
        c.ring,
        c["chart-1"],
        c["chart-2"],
        c["chart-3"],
        c["chart-4"],
        c["chart-5"]
      ]
      const actual = {
        radius: theme.radius,
        light: pick(theme.light),
        dark: pick(theme.dark)
      }
      return Bun.deepEquals(actual, expected) ? [] : [code]
    })
    expect(mismatches).toEqual([])
  })

  it("audits the colours the CSS writes, so a failing colour set is caught", () => {
    // shadcn-effect's own neutral theme, read through the same pairs.
    const own = Schema.decodeUnknownSync(
      Schema.Record(Schema.Literals(SHADCN_COLOR_VARIABLES), Schema.String),
      { onExcessProperty: "error" }
    )(
      Object.fromEntries(
        SHADCN_COLOR_VARIABLES.map((name) => [
          name,
          fixture.cssVars.light[name] ?? ""
        ])
      )
    ) satisfies ShadcnColors
    const failed = auditThemeContrast(shadcnContrastPairs(own)).map(
      (f) => f.name
    )
    expect(failed).toContain("input on background")
    expect(failed).toContain("ring on background")
  })

  it("names the preset and normalises codes, and rejects an invalid one", () => {
    expect(shadcnTheme("V1-Sera-Slate-Emerald-LG").preset).toBe(
      "v1-sera-slate-emerald-lg"
    )
    expect(generateShadcnCss("v1-lyra-zinc-rose-none")).toContain(
      "--radius: 0px;"
    )
    expect(() => shadcnTheme("v1-nova-slate-purple-md")).toThrow(
      'at ["accent"]'
    )
  })
})

describe("effect-ui-extra --format shadcn", () => {
  it("init --format shadcn writes shadcn variables and records the format", () => {
    withTmp((dir) => {
      const res = runCli(
        ["init", "--preset", "sera", "--format", "shadcn"],
        dir
      )
      expect(res).toEqual({
        exitCode: 0,
        stdout:
          "Initialized effect-ui-extra (sera) -> src/ui/theme.css, effect-ui.json\n",
        stderr: ""
      })
      expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toBe(
        generateShadcnCss("sera")
      )
      expect(readProjectUiConfig(dir)).toEqual({
        preset: "sera",
        dir: "src/ui",
        cssPath: "src/ui/theme.css",
        format: "shadcn"
      })
    })
  })

  it("preset apply --format shadcn writes shadcn variables, and later applies keep the format until --format eui", () => {
    withTmp((dir) => {
      const css = () => readFileSync(join(dir, "src/ui/theme.css"), "utf8")
      expect(runCli(["init"], dir).exitCode).toBe(0)
      expect(
        runCli(
          ["preset", "apply", "v1-sera-slate-emerald-lg", "--format", "shadcn"],
          dir
        )
      ).toEqual({
        exitCode: 0,
        stdout:
          'Applied preset "v1-sera-slate-emerald-lg" in shadcn variables -> src/ui/theme.css\n',
        stderr: ""
      })
      expect(css()).toBe(generateShadcnCss("v1-sera-slate-emerald-lg"))
      expect(readProjectUiConfig(dir).format).toBe("shadcn")

      expect(runCli(["preset", "apply", "maia"], dir).exitCode).toBe(0)
      expect(css()).toBe(generateShadcnCss("maia"))

      expect(
        runCli(["preset", "apply", "maia", "--format", "eui"], dir).exitCode
      ).toBe(0)
      expect(css()).toContain("--eui-bg:")
      expect(readProjectUiConfig(dir)).toEqual({
        preset: "maia",
        dir: "src/ui",
        cssPath: "src/ui/theme.css"
      })
    })
  })

  it.each([
    [["init", "--format", "tailwind"]],
    [["init", "--format"]],
    [["preset", "apply", "nova", "--format", "css"]]
  ])("rejects %p and writes nothing", (args) => {
    withTmp((dir) => {
      const res = runCli(args, dir)
      expect(res.exitCode).toBe(1)
      expect(res.stderr).toContain('"eui" | "shadcn"')
      expect(readProjectUiConfig(dir).format).toBeUndefined()
    })
  })
})
