// Real-browser check for the CSS fluid hover recipe in styles/effect-ui.css.
// happy-dom does not lay out anchor positioning, so this drives Chromium and WebKit through Playwright.
// Usage: bun scripts/check-fluid-hover.ts [--engines chromium,webkit] [--css PATH] [--fixture-fault gap|listeners]
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { Effect, Schema } from "effect"
import { chromium, webkit } from "playwright"
import type { Browser, BrowserContextOptions, Page } from "playwright"

const { values } = parseArgs({
  options: {
    engines: { type: "string", default: "chromium,webkit" },
    css: { type: "string", default: "styles/effect-ui.css" },
    "fixture-fault": { type: "string", default: "" }
  }
})
const ROOT = resolve(import.meta.dirname, "..")
const css = readFileSync(resolve(ROOT, values.css), "utf8")
const { engineNames, fault } = await Effect.runPromise(
  Schema.decodeUnknownEffect(
    Schema.Struct({
      engineNames: Schema.Array(Schema.Literals(["chromium", "webkit"])),
      fault: Schema.Literals(["", "gap", "listeners"])
    }),
    { onExcessProperty: "error" }
  )({
    engineNames: values.engines.split(",").map((name) => name.trim()),
    fault: values["fixture-fault"]
  })
)

// The page follows the README contract: the highlight span is the container's last child, and the
// visual gap between pills lives in the links' padding, matched by the two inset variables.
// Fixture faults for proving the checks: "gap" breaks that contract with a real 24px gap, and
// "listeners" adds a real gap plus the no-op click and pointermove listeners that broke taps for a
// script-driven highlight (pull request #20, round 1 B1 and the WebKit click-listener case).
const realGap = fault === "gap" || fault === "listeners"
const layout = realGap
  ? "#nav { gap: 24px; } #nav a { padding: 6px 10px; }"
  : "#nav { margin: -4px -12px; --eui-fluid-hover-inset-inline: 12px; --eui-fluid-hover-inset-block: 4px; } #nav a { padding: 10px 22px; }"
const listeners =
  fault === "listeners"
    ? `<script>for (const t of ["click", "pointermove"]) document.getElementById("nav").addEventListener(t, () => {})</script>`
    : ""
// `siteCss` is extra unlayered page CSS, such as a site's own `--eui-fluid-hover-glide`.
const html = (
  siteCss = ""
) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>
${siteCss}
body { margin: 0; padding: 40px; font: 16px/1.4 sans-serif; }
#nav { display: flex; width: max-content; }
#nav a, #toc a { color: inherit; text-decoration: none; }
${layout}
#toc { display: flex; flex-direction: column; width: 220px; margin-top: 48px; --eui-fluid-hover-inset-block: 2px; }
#toc a { padding: 8px 12px; }
</style></head><body>
<nav id="nav" aria-label="Site" data-fluid-hover><a href="#home">Home</a><a href="#blog" aria-current="page">Blog</a><a href="#guides">Guides</a><a href="#about">About</a><span data-fluid-hover-highlight aria-hidden="true"></span></nav>
<nav id="toc" aria-label="On this page" data-fluid-hover><a href="#intro">Intro</a><a href="#setup">Setup</a><a href="#faq">FAQ</a><span data-fluid-hover-highlight aria-hidden="true"></span></nav>
${listeners}
<script>document.addEventListener("click", (e) => { e.preventDefault(); const a = e.target.closest("a"); document.body.dataset.clicks = (document.body.dataset.clicks || "") + " " + (a ? a.textContent : e.target.id || e.target.tagName.toLowerCase()); }, true)</script>
</body></html>`

interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

// Which item the container's highlight sits on, once its transitions finish: an item name, "hidden" or "elsewhere".
const lit = (page: Page, container: string): Promise<string> =>
  page.evaluate((sel) => {
    for (const a of document.getAnimations()) a.finish()
    const box = document.querySelector(sel)
    const hl = box?.querySelector<HTMLElement>("[data-fluid-hover-highlight]")
    if (!box || !hl) return "missing"
    if (Number(getComputedStyle(hl).opacity) < 0.5) return "hidden"
    const h = hl.getBoundingClientRect()
    const style = getComputedStyle(box)
    const ix =
      parseFloat(style.getPropertyValue("--eui-fluid-hover-inset-inline")) || 0
    const iy =
      parseFloat(style.getPropertyValue("--eui-fluid-hover-inset-block")) || 0
    for (const a of box.querySelectorAll("a")) {
      const r = a.getBoundingClientRect()
      const near = (x: number, y: number) => Math.abs(x - y) <= 1
      if (
        near(h.left, r.left + ix) &&
        near(h.right, r.right - ix) &&
        near(h.top, r.top + iy) &&
        near(h.bottom, r.bottom - iy)
      )
        return a.textContent ?? ""
    }
    return "elsewhere"
  }, container)

const rect = (page: Page, sel: string): Promise<Box> =>
  page.evaluate((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect()
    if (!r) throw new Error(`missing ${s}`)
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  }, sel)

const center = async (page: Page, sel: string) => {
  const r = await rect(page, sel)
  return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }
}

// Distinct positions the highlight's left edge takes strictly between its start and end while the
// pointer jumps Home -> About, sampled once per animation frame for 500 ms into data-xs.
const glideFrames = async (page: Page): Promise<number> => {
  const home = await center(page, "#nav a[href='#home']")
  const about = await center(page, "#nav a[href='#about']")
  await page.mouse.move(home.x, home.y)
  await lit(page, "#nav")
  await page.evaluate(() => {
    const hl = document.querySelector("#nav [data-fluid-hover-highlight]")
    const t0 = performance.now()
    document.body.dataset.xs = ""
    const step = () => {
      if (hl)
        document.body.dataset.xs += ` ${Math.round(hl.getBoundingClientRect().left)}`
      if (performance.now() - t0 < 500) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  await page.waitForTimeout(30)
  await page.mouse.move(about.x, about.y)
  await page.waitForTimeout(600)
  const xs = (await page.evaluate(() => document.body.dataset.xs ?? ""))
    .trim()
    .split(" ")
    .map(Number)
  const start = xs[0] ?? 0
  const end = xs.at(-1) ?? 0
  return new Set(xs.filter((x) => x > start && x < end)).size
}

// Offsets into the 24px visual gap between the Guides and About pills, and the pill each should light.
const GAP_POINTS: ReadonlyArray<readonly [number, string]> = [
  [2, "Guides"],
  [6, "Guides"],
  [10, "Guides"],
  [14, "About"],
  [18, "About"],
  [22, "About"]
]
const gapStart = async (page: Page) => {
  const r = await rect(page, "#nav a[href='#guides']")
  const inset = realGap ? 0 : 12
  return { x: r.right - inset, y: (r.top + r.bottom) / 2 }
}

type Check = (
  open: (o?: BrowserContextOptions, siteCss?: string) => Promise<Page>
) => Promise<Array<string>>

const expectLit = async (
  page: Page,
  sel: string,
  want: string,
  label: string
) => {
  const got = await lit(page, sel)
  return got === want ? [] : [`${label}: ${sel} lit ${got}, want ${want}`]
}

const checks: Record<string, Check> = {
  rest: async (open) => {
    const page = await open()
    return [
      ...(await expectLit(page, "#nav", "Blog", "at rest")),
      ...(await expectLit(page, "#toc", "hidden", "at rest"))
    ]
  },
  hover: async (open) => {
    const page = await open()
    const out: Array<string> = []
    for (const [sel, name] of [
      ["#nav a[href='#home']", "Home"],
      ["#nav a[href='#guides']", "Guides"],
      ["#nav a[href='#about']", "About"],
      ["#toc a[href='#setup']", "Setup"]
    ] as const) {
      const c = await center(page, sel)
      await page.mouse.move(c.x, c.y)
      out.push(
        ...(await expectLit(page, sel.slice(0, 4), name, `hover ${name}`))
      )
    }
    return out
  },
  leave: async (open) => {
    const page = await open()
    const guides = await center(page, "#nav a[href='#guides']")
    await page.mouse.move(guides.x, guides.y)
    await page.mouse.move(5, 5)
    const out = await expectLit(page, "#nav", "Blog", "after leaving the nav")
    const setup = await center(page, "#toc a[href='#setup']")
    await page.mouse.move(setup.x, setup.y)
    await page.mouse.move(5, 5)
    return [
      ...out,
      ...(await expectLit(page, "#toc", "hidden", "after leaving the list"))
    ]
  },
  tab: async (open) => {
    const page = await open()
    await page.mouse.move(5, 5)
    const out: Array<string> = []
    for (const name of ["Home", "Blog", "Guides", "About"]) {
      await page.keyboard.press("Tab")
      out.push(...(await expectLit(page, "#nav", name, `Tab to ${name}`)))
    }
    await page.keyboard.press("Tab")
    out.push(...(await expectLit(page, "#nav", "Blog", "Tab out of the nav")))
    out.push(...(await expectLit(page, "#toc", "Intro", "Tab to Intro")))
    return out
  },
  glide: async (open) => {
    const frames = await glideFrames(await open())
    return frames >= 3
      ? []
      : [`glide: ${frames} intermediate positions, want at least 3`]
  },
  "reduced-motion": async (open) => {
    const out: Array<string> = []
    // The second page sets the glide in its own unlayered CSS, as the README invites a site to do.
    for (const [label, siteCss] of [
      ["default glide", ""],
      ["site glide 110ms", "#nav { --eui-fluid-hover-glide: 110ms; }"]
    ] as const) {
      const page = await open({ reducedMotion: "reduce" }, siteCss)
      const frames = await glideFrames(page)
      if (frames !== 0)
        out.push(
          `reduced motion, ${label}: ${frames} intermediate positions, want 0`
        )
    }
    return out
  },
  gap: async (open) => {
    const page = await open()
    const start = await gapStart(page)
    const out: Array<string> = []
    for (const [dx, want] of GAP_POINTS) {
      await page.mouse.move(start.x - 20, start.y)
      await page.mouse.move(start.x + dx, start.y, { steps: 2 })
      await page.waitForTimeout(200)
      out.push(
        ...(await expectLit(page, "#nav", want, `pointer ${dx}px into the gap`))
      )
    }
    return out
  },
  taps: async (open) => {
    const page = await open({ hasTouch: true })
    const start = await gapStart(page)
    const out: Array<string> = []
    for (const [dx, want] of GAP_POINTS) {
      await page.touchscreen.tap(start.x + dx, start.y)
      await page.waitForTimeout(150)
      const got = await page.evaluate(() => {
        const log = document.body.dataset.clicks ?? ""
        document.body.dataset.clicks = ""
        return log.trim()
      })
      if (got !== want)
        out.push(
          `tap ${dx}px into the gap reached ${got || "nothing"}, want ${want}`
        )
    }
    return out
  }
}

const engines = { chromium, webkit } as const
let failed = 0
for (const name of engineNames) {
  const browser: Browser = await engines[name].launch()
  for (const [check, run] of Object.entries(checks)) {
    const contexts: Array<{ close: () => Promise<void> }> = []
    const open = async (o: BrowserContextOptions = {}, siteCss = "") => {
      const ctx = await browser.newContext({
        viewport: { width: 900, height: 600 },
        ...o
      })
      contexts.push(ctx)
      const page = await ctx.newPage()
      await page.setContent(html(siteCss))
      return page
    }
    const problems = await run(open).catch((e: unknown) => [
      `threw ${String(e)}`
    ])
    for (const ctx of contexts) await ctx.close()
    if (problems.length > 0) failed += 1
    console.log(
      `${problems.length === 0 ? "PASS" : "FAIL"} ${name} ${check}${problems.map((p) => `\n    ${p}`).join("")}`
    )
  }
  await browser.close()
}
console.log(
  failed === 0
    ? "fluid hover: all checks passed"
    : `fluid hover: ${failed} check(s) failed`
)
process.exit(failed === 0 ? 0 : 1)
