import { describe, expect, it } from "vite-plus/test"
import { Schema } from "effect"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  composeVisualPreset,
  decodePresetCode,
  generateShadcnCss,
  PresetNameSchema,
  SHADCN_COLOR_VARIABLES,
  shadcnContrastPairs,
  shadcnTheme,
  VISUAL_PRESETS
} from "../../src/presets/index.js"
import type { ShadcnColors } from "../../src/presets/index.js"
import { readProjectUiConfig, runCli } from "../../src/presets/cli.js"
import { paintLayers } from "../../src/theme/contrast.js"
import {
  auditThemeContrast,
  formatOklch,
  isInSrgbGamut,
  parseColor
} from "../../src/theme/index.js"
import { ALL_CODES } from "./allCodes.js"

const ROOT = resolve(import.meta.dirname, "../..")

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
      join(import.meta.dirname, "fixtures/shadcn-effect-init.json"),
      "utf8"
    )
  )
)

const STYLES = PresetNameSchema.literals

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
    expect(fixture.commit).toMatch(/^3fc495d/u)
    const sorted = (names: ReadonlyArray<string>) => [...names].sort()
    const light = sorted(Object.keys(fixture.cssVars.light))
    const dark = sorted(Object.keys(fixture.cssVars.dark))
    // Light holds the 31 colours plus `radius`; dark holds the colours only.
    expect([light.length, dark.length]).toEqual([32, 31])
    const css = generateShadcnCss("nova")
    expect(sorted(declaredNames(css, ":root:root"))).toEqual(light)
    expect(css).toContain(
      '.dark.dark.dark.dark,\n:root[data-color-scheme="dark"] {'
    )
    expect(css).not.toContain(":root.dark")
    expect(
      sorted(declaredNames(css, ':root[data-color-scheme="dark"]'))
    ).toEqual(dark)
    // preferencesScript() writes "system" until the user picks a scheme.
    expect(css).toContain("@media (prefers-color-scheme: dark) {")
    expect(
      sorted(declaredNames(css, ':root[data-color-scheme="system"]'))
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

  it("passes the text shadcn-effect draws with an alpha, as a browser paints it, for every style and code", () => {
    // Classes at shadcn-effect 3fc495d, registry/new-york/ui. Each is drawn
    // with Tailwind's color-mix(... N%, transparent) over the named surface
    // and measured from 8-bit pixels.
    const fade = (color: string, alpha: number) => {
      const parsed = parseColor(color)
      if (parsed === undefined) throw new Error(color)
      return formatOklch({ ...parsed, alpha })
    }
    const pair = (
      name: string,
      fg: string,
      bg: string,
      bgLayers?: ReadonlyArray<string>
    ) => ({
      name,
      fg,
      bg,
      ...(bgLayers !== undefined ? { bgLayers } : {}),
      minRatio: 4.5,
      painted: true
    })
    const failures = [...STYLES, ...ALL_CODES].flatMap((preset) => {
      const theme = shadcnTheme(preset)
      const pairs = (c: ShadcnColors, light: boolean) => [
        // tabs.ts:60, light mode only (dark uses text-muted-foreground).
        ...(light
          ? [
              pair(
                "tabs foreground/60 on muted",
                fade(c.foreground, 0.6),
                c.muted
              )
            ]
          : []),
        // sidebar.ts:320 group labels.
        pair(
          "sidebar-foreground/70 on sidebar",
          fade(c["sidebar-foreground"], 0.7),
          c.sidebar
        ),
        // alert.ts:9 destructive descriptions.
        pair("destructive/90 on card", fade(c.destructive, 0.9), c.card),
        // attachment.ts:83 error captions.
        pair(
          "destructive/80 on background",
          fade(c.destructive, 0.8),
          c.background
        ),
        pair("destructive/80 on card", fade(c.destructive, 0.8), c.card),
        // button.ts:11 default hover: text on bg-primary/80 over the page or a card.
        pair(
          "primary-foreground on primary/80 over background",
          c["primary-foreground"],
          paintLayers([c.background, fade(c.primary, 0.8)]),
          [c.background, fade(c.primary, 0.8)]
        ),
        pair(
          "primary-foreground on primary/80 over card",
          c["primary-foreground"],
          paintLayers([c.card, fade(c.primary, 0.8)]),
          [c.card, fade(c.primary, 0.8)]
        )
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
    const nova = shadcnTheme("nova")
    const names = (dark: boolean) =>
      shadcnContrastPairs(dark ? nova.dark : nova.light, { dark }).map(
        (p) => p.name
      )
    const alphaPairs = [
      "foreground/60 on muted",
      "sidebar-foreground/70 on sidebar",
      "destructive/90 on card",
      "destructive/80 on background",
      "destructive/80 on card",
      "primary-foreground on primary/80 over background",
      "primary-foreground on primary/80 over card"
    ]
    expect(names(false).filter((name) => alphaPairs.includes(name))).toEqual(
      alphaPairs
    )
    expect(names(true)).not.toContain("foreground/60 on muted")
    expect(names(true)).toContain(
      "primary-foreground on primary/80 over background"
    )
    expect(names(true)).toContain("primary-foreground on primary/80 over card")
    const painted = shadcnContrastPairs(nova.light).map((p) => p.painted)
    expect(painted.every((p) => p === true)).toBe(true)
  })

  it("asks for 4.5:1 on text and 3:1 on controls, and names a colour it can't read", () => {
    const nova = shadcnTheme("nova")
    const isControl = /^(input|ring|sidebar-ring|chart-\d) on /
    for (const { name, minRatio } of shadcnContrastPairs(nova.light)) {
      expect({ name, minRatio }).toEqual({
        name,
        minRatio: isControl.test(name) ? 3 : 4.5
      })
    }
    expect(() =>
      shadcnContrastPairs({ ...nova.light, foreground: "red" })
    ).toThrow('Invalid color string: "red"')
  })

  it("fails the values the previous heads wrote where Chromium paints below 4.5:1 in sRGB or Display P3", () => {
    // 694750f's light values (sRGB failures) and a73c704's rhea light
    // destructive/80 on card (passes sRGB at 4.632:1, paints 4.283:1 in Display P3).
    const miraTab = {
      name: "mira foreground/60 on muted",
      fg: "oklch(0.19 0.018 245 / 0.6)",
      bg: "oklch(0.93 0.008 240)",
      minRatio: 4.5
    }
    const novaHover = {
      name: "nova primary-foreground on primary/80 over background",
      fg: "oklch(0.99 0.002 260)",
      bg: paintLayers(["oklch(0.99 0.002 260)", "oklch(0.46 0.16 260 / 0.8)"]),
      bgLayers: ["oklch(0.99 0.002 260)", "oklch(0.46 0.16 260 / 0.8)"],
      minRatio: 4.5
    }
    const rheaP3Attachment = {
      name: "rhea destructive/80 on card (Display P3)",
      fg: "oklch(0.49 0.19 25 / 0.8)",
      bg: "oklch(0.96 0.008 345)",
      minRatio: 4.5
    }
    expect(auditThemeContrast([miraTab, novaHover, rheaP3Attachment])).toEqual(
      []
    )
    expect(
      auditThemeContrast([
        { ...miraTab, painted: true },
        { ...novaHover, painted: true },
        { ...rheaP3Attachment, painted: true }
      ]).map((f) => f.name)
    ).toEqual([miraTab.name, novaHover.name, rheaP3Attachment.name])
  })

  it("keeps maia's muted at the preset's value, so tab lists stay visible on cards", () => {
    const theme = shadcnTheme("maia").light
    expect(theme.muted).toBe(VISUAL_PRESETS.maia.light.muted)
    expect([theme.muted, theme.card]).toEqual([
      "oklch(0.925 0.012 75)",
      "oklch(0.958 0.01 75)"
    ])
  })

  it("carries the same colours and radius as the --eui-* theme for every preset code", () => {
    const oklch = (color: string) => {
      const parsed = parseColor(color)
      if (parsed === undefined) throw new Error(color)
      return parsed
    }
    // `primary` keeps the preset's hue and stays in sRGB gamut; its lightness
    // may only move away from primary-foreground (the hover fix), with chroma
    // trimmed only when needed to stay inside sRGB.
    const primaryFollows = (
      primary: string,
      preset: string,
      label: string
    ): boolean => {
      const [p, e, f] = [oklch(primary), oklch(preset), oklch(label)]
      return (
        p.h === e.h &&
        p.c <= e.c + 1e-6 &&
        isInSrgbGamut(p) &&
        Math.abs(p.l - f.l) >= Math.abs(e.l - f.l) &&
        Math.abs(p.l - e.l) <= 0.05
      )
    }
    const mismatches = ALL_CODES.flatMap((code) => {
      const eui = composeVisualPreset(decodePresetCode(code))
      const theme = shadcnTheme(code)
      const primaryOk = (["light", "dark"] as const).every((mode) =>
        primaryFollows(
          theme[mode].primary,
          eui[mode].primary,
          theme[mode]["primary-foreground"]
        )
      )
      const expected = {
        radius: eui.radiusLg,
        light: [
          eui.light.background,
          eui.light.surface,
          eui.light.accent,
          eui.light.inputBorder,
          eui.light.ring,
          ...eui.chartLight.slice(0, 5)
        ],
        dark: [
          eui.dark.background,
          eui.dark.surface,
          eui.dark.accent,
          eui.dark.inputBorder,
          eui.dark.ring,
          ...eui.chartDark.slice(0, 5)
        ]
      }
      const pick = (c: ShadcnColors) => [
        c.background,
        c.card,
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
      return primaryOk && Bun.deepEquals(actual, expected) ? [] : [code]
    })
    expect(mismatches).toEqual([])
  })

  it("keeps every shadcn colour inside sRGB gamut across all styles and preset codes", () => {
    const outOfGamut = [...STYLES, ...ALL_CODES].flatMap((preset) => {
      const theme = shadcnTheme(preset)
      return (["light", "dark"] as const).flatMap((mode) =>
        SHADCN_COLOR_VARIABLES.flatMap((name) => {
          const parsed = parseColor(theme[mode][name])
          return parsed !== undefined && isInSrgbGamut(parsed)
            ? []
            : [`${preset} ${mode} ${name}=${theme[mode][name]}`]
        })
      )
    })
    expect(outOfGamut).toEqual([])
  })

  it("typechecks and bundles cleanly from effect-ui-extra/presets in a browser-only project without Node types", async () => {
    const dir = mkdtempSync(join(tmpdir(), "effect-ui-shadcn-browser-"))
    try {
      const nm = join(dir, "node_modules")
      mkdirSync(nm, { recursive: true })
      symlinkSync(ROOT, join(nm, "effect-ui-extra"))
      symlinkSync(join(ROOT, "node_modules/effect"), join(nm, "effect"))
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              module: "ESNext",
              moduleResolution: "bundler",
              lib: ["ES2022", "DOM", "DOM.Iterable"],
              types: [],
              strict: true,
              noEmit: true,
              skipLibCheck: true
            },
            include: ["main.ts"]
          },
          null,
          2
        )
      )
      writeFileSync(
        join(dir, "main.ts"),
        `import { generateShadcnCss, shadcnTheme } from "effect-ui-extra/presets"\ndocument.documentElement.style.setProperty("--radius", shadcnTheme("mira").radius)\nexport const css = generateShadcnCss("mira")\n`
      )
      const tsc = Bun.spawnSync(
        [join(ROOT, "node_modules/.bin/tsc"), "--noEmit"],
        { cwd: dir, stdout: "pipe", stderr: "pipe" }
      )
      expect(tsc.exitCode).toBe(0)
      const built = await Bun.build({
        entrypoints: [join(dir, "main.ts")],
        target: "browser",
        format: "esm",
        minify: true
      })
      expect(built.success).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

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

/** The declarations of the first block that `selector` opens, by name. */
const declarationsOf = (
  css: string,
  selector: string
): Readonly<Record<string, string>> => {
  const start = css.indexOf(selector)
  expect({ selector, found: start >= 0 }).toEqual({ selector, found: true })
  const block = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start))
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [
      m[1] ?? "",
      m[2] ?? ""
    ])
  )
}

describe("presets on Fibre UI's components", () => {
  const fibreCss = readFileSync(
    join(import.meta.dirname, "fixtures/fibre-ui-theme.css"),
    "utf8"
  )
  const fibre = {
    light: declarationsOf(fibreCss, ':root,\n[data-theme="fibre"]'),
    dark: declarationsOf(fibreCss, '[data-theme="fibre"].dark')
  }
  // The block the README tells Fibre UI users to add after the preset.
  const roles = declarationsOf(
    readFileSync(resolve(ROOT, "README.md"), "utf8"),
    ":root:root,\n.dark.dark.dark.dark {"
  )

  type Mode = "light" | "dark"
  const colorsOf = (
    code: string,
    mode: Mode,
    extra: Readonly<Record<string, string>>
  ) => {
    const all: Record<string, string> = {
      ...fibre[mode],
      ...shadcnTheme(code)[mode],
      ...extra
    }
    return (name: string): string => {
      const value = all[name] ?? ""
      const reference = /^var\(--([\w-]+)\)$/.exec(value)?.[1]
      return reference === undefined ? value : (all[reference] ?? "")
    }
  }

  // Read from Fibre UI's `Theme.checks` and the classes in its ui/ folder at 33f34ef.
  const TEXT = [
    ["foreground", ["background", "card", "brand-wash"]],
    ["muted-foreground", ["background", "card", "muted", "brand-wash"]],
    ["primary-foreground", ["primary"]],
    ["secondary-foreground", ["secondary"]],
    ["accent-foreground", ["accent"]],
    ["brand", ["background", "card", "brand-wash"]],
    ["brand-foreground", ["brand"]],
    ["brand-soft-foreground", ["brand-soft"]],
    ["destructive-foreground", ["destructive"]],
    ["success", ["background", "card"]],
    ["warning", ["background", "card"]],
    ...["working", "waiting", "done", "failed"].map(
      (state) =>
        [
          `agent-${state}`,
          ["background", "card", `agent-${state}-wash`]
        ] as const
    )
  ] as const
  // Text on a fill with an alpha, mostly a button under the pointer.
  const TINTS = [
    ["primary-foreground", "primary", 0.88],
    ["secondary-foreground", "secondary", 0.75],
    ["brand-foreground", "brand", 0.88],
    ["destructive-foreground", "destructive", 0.88],
    ["foreground", "success", 0.1],
    ["foreground", "warning", 0.12],
    ["foreground", "destructive", 0.1]
  ] as const

  const failuresOf = (
    codes: ReadonlyArray<string>,
    extra: Readonly<Record<string, string>>
  ): ReadonlyArray<string> =>
    codes.flatMap((code) =>
      (["light", "dark"] as const).flatMap((mode) => {
        const color = colorsOf(code, mode, extra)
        const pairs = [
          ...TEXT.flatMap(([fg, bgs]) =>
            bgs.map((bg) => ({
              name: `${fg} on ${bg}`,
              fg: color(fg),
              bg: color(bg),
              minRatio: 4.5,
              painted: true
            }))
          ),
          ...TINTS.flatMap(([fg, fill, alpha]) =>
            ["background", "card"].map((over) => {
              const parsed = parseColor(color(fill))
              if (parsed === undefined) throw new Error(`No color for ${fill}`)
              const bgLayers = [color(over), formatOklch({ ...parsed, alpha })]
              return {
                name: `${fg} on ${fill}/${alpha * 100} over ${over}`,
                fg: color(fg),
                bg: paintLayers(bgLayers),
                bgLayers,
                minRatio: 4.5,
                painted: true
              }
            })
          )
        ]
        return auditThemeContrast(pairs).map((f) => `${mode} ${f.name}`)
      })
    )

  it("passes with the README's roles, for every style and code", () => {
    expect(failuresOf([...STYLES, ...ALL_CODES], roles)).toEqual([])
  })

  it("needs those roles, because Fibre UI's own ones fail beside a preset", () => {
    const failed = new Set(failuresOf(STYLES, {}))
    expect(failed).toContain("light agent-done on card")
    expect(failed).toContain("light brand-foreground on brand/88 over card")
  })

  it("maps only roles that Fibre UI has and the preset doesn't write", () => {
    expect(Object.keys(roles).length).toBeGreaterThan(0)
    for (const name of Object.keys(roles)) {
      expect(fibre.light).toHaveProperty(name)
      expect(SHADCN_COLOR_VARIABLES).not.toContain(name)
    }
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

  it("accepts --format=shadcn and --format=eui equals forms", () => {
    withTmp((dir) => {
      const initRes = runCli(
        ["init", "--preset", "mira", "--format=shadcn"],
        dir
      )
      expect(initRes.exitCode).toBe(0)
      expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toBe(
        generateShadcnCss("mira")
      )
      expect(readProjectUiConfig(dir).format).toBe("shadcn")

      const applyRes = runCli(["preset", "apply", "nova", "--format=eui"], dir)
      expect(applyRes.exitCode).toBe(0)
      expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toContain(
        "--eui-bg:"
      )
      expect(readProjectUiConfig(dir).format).toBeUndefined()
    })
  })

  it.each([
    [["init", "--format", "tailwind"]],
    [["init", "--format"]],
    [["init", "--format=garbage"]],
    [["init", "--format="]],
    [["init", "--format", "eui", "--format", "shadcn"]],
    [["init", "--format=eui", "--format=garbage"]],
    [["preset", "apply", "nova", "--format", "css"]],
    [["preset", "apply", "nova", "--format=garbage"]],
    [["preset", "apply", "nova", "--format", "eui", "--format", "garbage"]],
    [["preset", "apply", "nova", "--format=eui", "--format", "shadcn"]]
  ])("rejects %j and writes nothing", (args) => {
    withTmp((dir) => {
      const res = runCli(args, dir)
      expect(res.exitCode).toBe(1)
      expect(res.stderr).toContain("--format")
      expect(res.stderr).toContain('"eui" | "shadcn"')
      expect(existsSync(join(dir, "src/ui/theme.css"))).toBe(false)
      expect(existsSync(join(dir, "effect-ui.json"))).toBe(false)
    })
  })

  it("leaves an initialized app untouched when preset apply gets a bad or duplicate --format", () => {
    withTmp((dir) => {
      expect(
        runCli(["init", "--preset", "mira", "--format", "shadcn"], dir).exitCode
      ).toBe(0)
      const beforeCss = readFileSync(join(dir, "src/ui/theme.css"), "utf8")
      const beforeCfg = readFileSync(join(dir, "effect-ui.json"), "utf8")
      for (const bad of [
        ["preset", "apply", "nova", "--format=garbage"],
        ["preset", "apply", "nova", "--format", "eui", "--format", "garbage"]
      ]) {
        const res = runCli(bad, dir)
        expect(res.exitCode).toBe(1)
        expect(res.stderr).toContain("--format")
        expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toBe(
          beforeCss
        )
        expect(readFileSync(join(dir, "effect-ui.json"), "utf8")).toBe(
          beforeCfg
        )
      }
    })
  })
})
