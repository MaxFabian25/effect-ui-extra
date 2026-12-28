// Real-browser check for the shadcn variable adapter in Chromium:
// 1. Cascade: the adapter beats stock shadcn `.dark` in both import orders on
//    `<html>`, `<body>`, and a `.dark` subtree, and Fibre UI's default theme in
//    light and dark with and without `data-theme`, together with the README's
//    block for Fibre UI. An element inside the page with a `data-theme` of its
//    own keeps Fibre UI's colours.
// 2. Painted contrast: tightest alpha pairs pass WCAG 2.1 AA (4.5:1) from real
//    Chromium PNG pixels under both `--force-color-profile=srgb` and
//    `--force-color-profile=display-p3-d65`.
// Usage: bun scripts/check-shadcn-browser.ts
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { inflateSync } from "node:zlib"
import { Effect, Schema } from "effect"
import { chromium } from "playwright"
import {
  generateShadcnCss,
  shadcnContrastPairs,
  shadcnTheme
} from "../src/presets/shadcn.js"

const ROOT = resolve(import.meta.dirname, "..")

class SourceReadError extends Schema.TaggedError<
  SourceReadError,
  { readonly brand: unique symbol }
>()("SourceReadError", {
  message: Schema.String
}) {}

const readSource = Effect.fn("readSource")(function* (path: string) {
  return yield* Effect.tryPromise({
    try: (signal) =>
      readFile(resolve(ROOT, path), { encoding: "utf8", signal }),
    catch: (error) =>
      new SourceReadError({ message: `${path}: ${String(error)}` })
  })
})

const [shadcnInit, fibreCss, readme] = await Effect.runPromise(
  Effect.all(
    [
      readSource("tests/presets/fixtures/shadcn-effect-init.json"),
      readSource("tests/presets/fixtures/fibre-ui-theme.css"),
      readSource("README.md")
    ],
    { concurrency: 3 }
  )
)

const ColorVars = Schema.Record(Schema.String, Schema.String)
const fixture = Schema.decodeUnknownSync(
  Schema.Struct({
    source: Schema.String,
    commit: Schema.String,
    savedOn: Schema.String,
    cssVars: Schema.Struct({ light: ColorVars, dark: ColorVars })
  }),
  { onExcessProperty: "error" }
)(JSON.parse(shadcnInit))

const stockShadcnCss = (): string => {
  const light = Object.entries(fixture.cssVars.light)
    .map(([k, v]) => `  --${k}: ${v};`)
    .join("\n")
  const dark = Object.entries(fixture.cssVars.dark)
    .map(([k, v]) => `  --${k}: ${v};`)
    .join("\n")
  return `:root {\n${light}\n}\n.dark {\n${dark}\n}\n`
}

const decodePng = (png: Buffer) => {
  let pos = 8
  let width = 0
  let height = 0
  let colorType = 6
  const idat: Array<Buffer> = []
  while (pos < png.length) {
    const len = png.readUInt32BE(pos)
    const type = png.subarray(pos + 4, pos + 8).toString("ascii")
    const chunk = png.subarray(pos + 8, pos + 8 + len)
    pos += 12 + len
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      colorType = chunk[9] ?? 6
    } else if (type === "IDAT") {
      idat.push(chunk)
    } else if (type === "IEND") {
      break
    }
  }
  const raw = inflateSync(Buffer.concat(idat))
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const pixels = new Uint8Array(height * stride)
  let rpos = 0
  for (let y = 0; y < height; y++) {
    const ft = raw[rpos++] ?? 0
    const rowStart = y * stride
    for (let x = 0; x < stride; x++) {
      const byte = raw[rpos++] ?? 0
      const a = x >= bpp ? (pixels[rowStart + x - bpp] ?? 0) : 0
      const b = y > 0 ? (pixels[rowStart - stride + x] ?? 0) : 0
      const c =
        y > 0 && x >= bpp ? (pixels[rowStart - stride + x - bpp] ?? 0) : 0
      let val = byte
      if (ft === 1) val = (byte + a) & 255
      else if (ft === 2) val = (byte + b) & 255
      else if (ft === 3) val = (byte + ((a + b) >> 1)) & 255
      else if (ft === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        val = (byte + pr) & 255
      }
      pixels[rowStart + x] = val
    }
  }
  return (x: number, y: number): readonly [number, number, number] => {
    const idx = y * stride + x * bpp
    return [pixels[idx] ?? 0, pixels[idx + 1] ?? 0, pixels[idx + 2] ?? 0]
  }
}

const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4

const ratioFromRgb = (
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  weights: readonly [number, number, number]
): number => {
  const lum = (rgb: readonly [number, number, number]) =>
    weights[0] * srgbToLinear(rgb[0] / 255) +
    weights[1] * srgbToLinear(rgb[1] / 255) +
    weights[2] * srgbToLinear(rgb[2] / 255)
  const l1 = lum(a)
  const l2 = lum(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const toCssColor = (spec: string): string => {
  const m = /^oklch\(([^/]+?)\s*\/\s*([0-9.]+)\)$/.exec(spec.trim())
  if (m === null) return spec
  const pct = Math.round(Number(m[2]) * 10000) / 100
  return `color-mix(in oklab, oklch(${(m[1] ?? "").trim()}) ${pct}%, transparent)`
}

const wrapLayers = (layers: ReadonlyArray<string>): string => {
  let inner = ""
  for (let i = layers.length - 1; i >= 0; i--) {
    inner = `<div style="width:100%;height:100%;background:${toCssColor(layers[i] ?? "")}">${inner}</div>`
  }
  return inner
}

const failures: Array<string> = []

// 1. Cascade against each component source's own theme, in both import orders.
const miraCss = generateShadcnCss("mira")
const mira = shadcnTheme("mira")
const stockCss = stockShadcnCss()

type Colors = Readonly<Record<string, string>>
/** The hex colours and `var()` references that a block of CSS declares. */
const colorsIn = (block: string): Colors =>
  Object.fromEntries(
    [...block.matchAll(/--([\w-]+): (#[0-9a-f]+|var\(--[\w-]+\));/gu)].map(
      (m) => [m[1] ?? "", m[2] ?? ""]
    )
  )
const [fibreLight = "", fibreDark = ""] = fibreCss.split(
  '[data-theme="fibre"].dark'
)
const fibre = { light: colorsIn(fibreLight), dark: colorsIn(fibreDark) }
const rolesCss =
  readme
    .split("\n## Presets with Fibre UI\n")[1]
    ?.split("```css\n")[1]
    ?.split("```")[0] ?? ""
const roles = colorsIn(rolesCss)
if (
  Object.keys(roles).length === 0 ||
  Object.keys(fibre.light).length === 0 ||
  Object.keys(fibre.dark).length === 0
) {
  failures.push("found no colours in Fibre UI's theme or in the README's block")
}
/** The preset with the README's roles, which may name a colour that only Fibre UI has. */
const beside = (theirs: Colors, preset: Colors): Colors => {
  const all: Colors = { ...theirs, ...preset }
  return {
    ...preset,
    ...Object.fromEntries(
      Object.entries(roles).map(([name, value]) => [
        name,
        all[value.slice("var(--".length, -1)] ?? value
      ])
    )
  }
}
const besideFibre = {
  light: beside(fibre.light, mira.light),
  dark: beside(fibre.dark, mira.dark),
  // Fibre UI's own colours turn dark only with the class on `<html>`.
  darkBelowHtml: beside(fibre.light, mira.dark)
}

const CASCADES = [
  {
    name: "stock html",
    own: stockCss,
    html: ' class="dark"',
    expected: mira.dark
  },
  {
    name: "stock body",
    own: stockCss,
    body: ' class="dark"',
    expected: mira.dark
  },
  {
    name: "stock subtree",
    own: stockCss,
    div: ' class="dark"',
    expected: mira.dark
  },
  { name: "fibre light", own: fibreCss, expected: besideFibre.light },
  {
    name: "fibre dark",
    own: fibreCss,
    html: ' class="dark"',
    expected: besideFibre.dark
  },
  {
    name: "fibre data-theme light",
    own: fibreCss,
    html: ' data-theme="fibre"',
    expected: besideFibre.light
  },
  {
    name: "fibre data-theme dark",
    own: fibreCss,
    html: ' data-theme="fibre" class="dark"',
    expected: besideFibre.dark
  },
  {
    name: "fibre body",
    own: fibreCss,
    body: ' class="dark"',
    expected: besideFibre.darkBelowHtml
  },
  {
    name: "fibre subtree",
    own: fibreCss,
    div: ' class="dark"',
    expected: besideFibre.darkBelowHtml
  },
  {
    name: "fibre panel on a light page",
    own: fibreCss,
    div: ' data-theme="fibre"',
    expected: fibre.light
  },
  {
    name: "fibre panel on a dark page",
    own: fibreCss,
    html: ' class="dark"',
    div: ' data-theme="fibre"',
    expected: fibre.dark
  },
  {
    name: "light fibre panel on a dark page",
    own: fibreCss,
    html: ' class="dark"',
    div: ' data-theme="fibre" class="light"',
    expected: fibre.light
  },
  {
    name: "dark fibre panel on a light page",
    own: fibreCss,
    div: ' data-theme="fibre" class="dark"',
    expected: fibre.dark
  }
] satisfies ReadonlyArray<{
  readonly name: string
  readonly own: string
  readonly html?: string
  readonly body?: string
  readonly div?: string
  readonly expected: Colors
}>
const cascadeBrowser = await chromium.launch({
  args: [
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--force-color-profile=srgb"
  ]
})
try {
  const page = await cascadeBrowser.newPage()
  for (const order of ["adapter first", "adapter last"] as const) {
    for (const cascade of CASCADES) {
      const { name, own, expected, html = "", body = "", div = "" } = cascade
      const adapter = own === fibreCss ? `${miraCss}\n${rolesCss}` : miraCss
      const styles =
        order === "adapter first"
          ? `<style>${adapter}</style><style>${own}</style>`
          : `<style>${own}</style><style>${adapter}</style>`
      await page.setContent(
        `<!doctype html><html${html}><head>${styles}</head><body${body}><div id="target"${div}><button id="btn">Hi</button></div></body></html>`
      )
      const mismatches = await page.evaluate((wanted) => {
        const el = document.getElementById("btn")
        if (el === null) return ["missing #btn"]
        const cs = getComputedStyle(el)
        const bad: Array<string> = []
        for (const [name, want] of wanted) {
          const actual = cs.getPropertyValue(`--${name}`).trim()
          if (actual !== want) {
            bad.push(`--${name}: got "${actual}", want "${want}"`)
          }
        }
        return bad
      }, Object.entries<string>(expected))
      if (mismatches.length > 0) {
        failures.push(
          `cascade ${order}, ${name}: ${mismatches.length} mismatch(es) (${mismatches[0] ?? ""})`
        )
      }
      console.log(
        `${mismatches.length === 0 ? "PASS" : "FAIL"} cascade ${order}, ${name} (${mismatches.length}/${Object.keys(expected).length} mismatches)`
      )
    }
  }
} finally {
  await cascadeBrowser.close()
}

// 2. Real-pixel WCAG contrast under both sRGB and Display P3 profiles across
// all 8 named styles plus tightest composed codes (including `rhea` light
// destructive/80 on card and `v1-nova-stone-default-none` hover button).
const SAMPLE_PRESETS = [
  "vega",
  "nova",
  "maia",
  "lyra",
  "mira",
  "luma",
  "sera",
  "rhea",
  "v1-nova-stone-default-none",
  "v1-nova-neutral-rose-sm",
  "v1-mira-neutral-default-none",
  "v1-mira-slate-default-none",
  "v1-lyra-slate-rose-none"
] as const

const rows = SAMPLE_PRESETS.flatMap((preset) => {
  const theme = shadcnTheme(preset)
  return (["light", "dark"] as const).flatMap((mode) =>
    shadcnContrastPairs(theme[mode], { dark: mode === "dark" }).map((p) => ({
      preset,
      mode,
      name: p.name,
      minRatio: p.minRatio,
      fg: p.fg,
      bgLayers: p.bgLayers ?? [p.bg]
    }))
  )
})

const COLS = 50
const TILE = 4
const gridRows = Math.ceil(rows.length / COLS)
const tiles = rows
  .map(
    (r) =>
      `<div style="display:flex;width:${TILE * 2}px;height:${TILE}px"><div style="width:${TILE}px;height:${TILE}px">${wrapLayers([...r.bgLayers, r.fg])}</div><div style="width:${TILE}px;height:${TILE}px">${wrapLayers(r.bgLayers)}</div></div>`
  )
  .join("")
const swatchHtml = `<!doctype html><html><body style="margin:0;background:#000"><div style="display:grid;grid-template-columns:repeat(${COLS},${TILE * 2}px)">${tiles}</div></body></html>`

for (const profile of ["srgb", "display-p3-d65"] as const) {
  const weights: readonly [number, number, number] =
    profile === "display-p3-d65"
      ? [0.22897456, 0.69173852, 0.07928691]
      : [0.2126, 0.7152, 0.0722]
  const browser = await chromium.launch({
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      `--force-color-profile=${profile}`
    ]
  })
  try {
    const page = await browser.newPage({
      viewport: { width: COLS * TILE * 2, height: gridRows * TILE }
    })
    await page.setContent(swatchHtml)
    const p3Media = await page.evaluate(
      () => matchMedia("(color-gamut: p3)").matches
    )
    if (profile === "display-p3-d65" && !p3Media) {
      failures.push("display-p3-d65: matchMedia('(color-gamut: p3)') was false")
    }
    const getPx = decodePng(await page.screenshot())
    let profileFails = 0
    let worstMargin = Number.POSITIVE_INFINITY
    let worstDesc = ""
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (r === undefined) continue
      const col = i % COLS
      const row = Math.floor(i / COLS)
      const y = row * TILE + 2
      const fgPx = getPx(col * TILE * 2 + 2, y)
      const bgPx = getPx(col * TILE * 2 + TILE + 2, y)
      const ratio = ratioFromRgb(fgPx, bgPx, weights)
      if (ratio - r.minRatio < worstMargin) {
        worstMargin = ratio - r.minRatio
        worstDesc = `${r.preset} ${r.mode} ${r.name} ${ratio.toFixed(3)}:1 (min ${r.minRatio})`
      }
      if (ratio < r.minRatio) {
        profileFails += 1
        if (profileFails <= 5) {
          failures.push(
            `${profile}: ${r.preset} ${r.mode} ${r.name} painted ${ratio.toFixed(3)}:1 < ${r.minRatio}:1`
          )
        }
      }
    }
    console.log(
      `${profileFails === 0 ? "PASS" : "FAIL"} contrast ${profile} (p3Media=${p3Media}, ${rows.length} rows, ${profileFails} failures, tightest: ${worstDesc})`
    )
  } finally {
    await browser.close()
  }
}

if (failures.length > 0) {
  for (const f of failures) console.error(`  ${f}`)
  process.exit(1)
}
console.log("shadcn browser: all checks passed")
