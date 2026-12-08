// Headless-browser smoke for the built, prerendered playground in playground/dist/.
// Usage: bun scripts/smoke.ts [--engine chromium|webkit] [--ws-endpoint ws://...] [--shots /abs/dir]
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { extname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { formatAgentPrompt } from "effect-ui-extra/presets"
import { chromium, webkit } from "playwright"
import type { BrowserContext, Page } from "playwright"
import { AUDITED_SPECIMEN_IDS } from "../src/specimens.ts"

const { values } = parseArgs({
  options: {
    engine: { type: "string", default: "chromium" },
    "ws-endpoint": { type: "string", default: "" },
    shots: { type: "string", default: "" }
  }
})

const ROOT = resolve(import.meta.dir, "..")
const DIST = resolve(ROOT, "dist")
if (!existsSync(join(DIST, "index.html"))) {
  throw new Error(
    `Missing ${join(DIST, "index.html")}. Run 'bun run build' first.`
  )
}

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
}

const useRemote = values["ws-endpoint"].length > 0
const server = Bun.serve({
  hostname: useRemote ? "0.0.0.0" : "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url)
    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1)
    const abs = resolve(DIST, rel)
    if (!abs.startsWith(DIST) || !existsSync(abs)) {
      return new Response("Not found", { status: 404 })
    }
    return new Response(readFileSync(abs), {
      headers: {
        "content-type": MIME[extname(abs)] ?? "application/octet-stream"
      }
    })
  }
})

const baseUrl = `http://${useRemote ? "host.docker.internal" : "127.0.0.1"}:${server.port}`
const engineType = values.engine === "webkit" ? webkit : chromium
const browser = useRemote
  ? await engineType.connect(values["ws-endpoint"])
  : await engineType.launch()

const shotsDir = values.shots.length > 0 ? resolve(values.shots) : ""
if (shotsDir.length > 0) mkdirSync(shotsDir, { recursive: true })

const enableClipboard = async (ctx: BrowserContext) => {
  if (values.engine === "chromium") {
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"])
  } else {
    // Headless WebKit denies navigator.clipboard.readText without interactive permission prompt;
    // record the exact string passed to navigator.clipboard.writeText during trusted clicks.
    await ctx.addInitScript(() => {
      const store = { lastText: "" }
      Object.defineProperty(window, "__smokeClipboard", {
        value: store,
        configurable: true
      })
      const clip = {
        writeText: (text: string) => {
          store.lastText = text
          return Promise.resolve()
        },
        readText: () => Promise.resolve(store.lastText)
      }
      Object.defineProperty(navigator, "clipboard", {
        value: clip,
        configurable: true
      })
    })
  }
}

try {
  // 1. Desktop 1280x800: preset switch changes computed button colour, URL persists across reload, dark mode works.
  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 }
  })
  await enableClipboard(desktopCtx)
  const page = await desktopCtx.newPage()
  const readClipboard = (targetPage: Page = page): Promise<string> =>
    targetPage.evaluate(() => navigator.clipboard.readText())
  const errors: Array<string> = []
  const initialJsRequests: Array<string> = []
  let trackingInitialJs = true
  const allJsRequests: Array<string> = []
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e)}`))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`)
  })
  page.on("request", (req) => {
    const pathname = new URL(req.url()).pathname
    if (pathname.endsWith(".js")) {
      allJsRequests.push(pathname)
      if (trackingInitialJs) initialJsRequests.push(pathname)
    }
  })

  await page.goto(baseUrl, { waitUntil: "networkidle" })
  trackingInitialJs = false

  // Lazy-load proof (#33): checker chunk must NOT be requested at first paint.
  if (initialJsRequests.length === 0) {
    throw new Error("Expected initial entry JS bundle request on first paint")
  }
  const eagerA11yRequests = initialJsRequests.filter((p) =>
    p.includes("a11yRunner")
  )
  if (eagerA11yRequests.length > 0 || initialJsRequests.length > 1) {
    throw new Error(
      `Expected only entry JS chunk at first paint (no lazy a11yRunner), got: ${JSON.stringify(initialJsRequests)}`
    )
  }

  const readPrimaryBg = () =>
    page.evaluate(() => {
      for (const anim of document.getAnimations()) anim.finish()
      const btn = document.querySelector<HTMLElement>(
        '#gallery [data-slot="button"]'
      )
      if (btn === null) throw new Error('Missing #gallery [data-slot="button"]')
      return getComputedStyle(btn).backgroundColor
    })

  const measureDeleteContrast = async (label: string) => {
    const deleteBtn = page.getByRole("button", { name: "Delete", exact: true })
    await deleteBtn.hover()
    const hoverRatio = await page.evaluate(() => {
      for (const anim of document.getAnimations()) anim.finish()
      const canvas = document.createElement("canvas")
      canvas.width = 1
      canvas.height = 1
      const ctx = canvas.getContext("2d")
      if (ctx === null) throw new Error("Missing 2d canvas context")
      const sample = (bg: string, fg?: string) => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, 1, 1)
        if (fg !== undefined) {
          ctx.fillStyle = fg
          ctx.fillRect(0, 0, 1, 1)
        }
        const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data
        const lin = (c: number) => {
          const s = c / 255
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
      }
      const ratio = (l1: number, l2: number) =>
        (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      const btn = Array.from(
        document.querySelectorAll<HTMLElement>('#gallery [data-slot="button"]')
      ).find((el) => el.textContent?.trim() === "Delete")
      if (btn === undefined) throw new Error("Missing Delete button")
      const card = btn.parentElement
      if (card === null) throw new Error("Missing Delete card parent")
      const cardBg = getComputedStyle(card).backgroundColor
      const btnStyle = getComputedStyle(btn)
      const bgLum = sample(cardBg, btnStyle.backgroundColor)
      const fgLum = sample(cardBg, btnStyle.color)
      return ratio(fgLum, bgLum)
    })
    if (hoverRatio < 4.5) {
      throw new Error(
        `Delete hover contrast failed (${label}): ${hoverRatio.toFixed(2)}:1 < 4.5:1`
      )
    }

    // Move keyboard focus from Ghost to Delete via Tab
    const ghostBtn = page.getByRole("button", { name: "Ghost", exact: true })
    await ghostBtn.focus()
    await page.keyboard.press("Tab")
    const focusMetrics = await page.evaluate(() => {
      for (const anim of document.getAnimations()) anim.finish()
      const active = document.activeElement
      if (!(active instanceof HTMLElement)) {
        throw new Error("No focused HTMLElement after Tab from Ghost")
      }
      const canvas = document.createElement("canvas")
      canvas.width = 1
      canvas.height = 1
      const ctx = canvas.getContext("2d")
      if (ctx === null) throw new Error("Missing 2d canvas context")
      const sample = (bg: string, fg?: string) => {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, 1, 1)
        if (fg !== undefined) {
          ctx.fillStyle = fg
          ctx.fillRect(0, 0, 1, 1)
        }
        const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data
        const lin = (c: number) => {
          const s = c / 255
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
      }
      const ratio = (l1: number, l2: number) =>
        (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      const card = active.parentElement
      if (card === null) throw new Error("Missing card parent")
      const cardBg = getComputedStyle(card).backgroundColor
      const style = getComputedStyle(active)
      const cardLum = sample(cardBg)
      const borderLum = sample(cardBg, style.borderTopColor)
      // Extract the ring color from the 3px focus-ring layer in computed boxShadow
      const ringLayer = style.boxShadow
        .split(/,(?![^(]*\))/)
        .find((part) => /\b3px\b/.test(part))
      const ringColor = ringLayer?.match(
        /(?:oklch|oklab|rgba?|color)\([^)]+\)/
      )?.[0]
      if (ringColor === undefined) {
        throw new Error(`Missing 3px focus ring box-shadow: ${style.boxShadow}`)
      }
      const ringLum = sample(cardBg, ringColor)
      return {
        text: active.textContent?.trim() ?? "",
        borderRatio: ratio(borderLum, cardLum),
        ringRatio: ratio(ringLum, cardLum)
      }
    })
    if (focusMetrics.text !== "Delete") {
      throw new Error(
        `Expected Tab from Ghost to focus Delete, got "${focusMetrics.text}"`
      )
    }
    if (focusMetrics.borderRatio < 3 || focusMetrics.ringRatio < 3) {
      throw new Error(
        `Delete focus indicator contrast failed (${label}): border=${focusMetrics.borderRatio.toFixed(2)}:1 ring=${focusMetrics.ringRatio.toFixed(2)}:1`
      )
    }
    return {
      hoverRatio: Number(hoverRatio.toFixed(2)),
      borderRatio: Number(focusMetrics.borderRatio.toFixed(2)),
      ringRatio: Number(focusMetrics.ringRatio.toFixed(2))
    }
  }

  const countClippedAuditLabels = (selector: string) =>
    page.evaluate((sel) => {
      const names = document.querySelectorAll<HTMLElement>(sel)
      if (names.length === 0) return -1
      let clipped = 0
      for (const el of names) {
        if (el.scrollWidth > el.clientWidth + 1) clipped += 1
      }
      return clipped
    }, selector)

  const defaultBg = await readPrimaryBg()
  const defaultFailures = await page
    .locator('[data-testid="audit-failures"]')
    .getAttribute("data-failures")
  if (defaultFailures !== "0") {
    throw new Error(
      `Expected 0 failures on default preset, got ${defaultFailures}`
    )
  }

  // B4: zero clipped audit pair names at 1280px
  const clippedDesktop = await countClippedAuditLabels(
    'aside[aria-label="Contrast audit"] ol li > div:nth-child(2) > div:first-child'
  )
  if (clippedDesktop !== 0) {
    throw new Error(
      `Expected 0 clipped desktop audit labels, got ${clippedDesktop}`
    )
  }

  if (shotsDir.length > 0) {
    await page.screenshot({
      path: join(shotsDir, "playground-1280-light.png"),
      fullPage: true
    })
  }

  // B5: Delete button contrast in Vega Light
  await measureDeleteContrast("vega-light")

  // B2: Both Input specimens accept typing and retain values across a preset switch
  const emailInput = page.locator("#gallery-email")
  await emailInput.click()
  await page.keyboard.type("review@example.test")
  if ((await emailInput.inputValue()) !== "review@example.test") {
    throw new Error(
      `Expected #gallery-email to retain typed text, got "${await emailInput.inputValue()}"`
    )
  }

  await page.getByRole("button", { name: "Edit profile", exact: true }).click()
  const displayNameInput = page.locator("#dialog-display-name")
  await displayNameInput.waitFor({ state: "visible" })
  await displayNameInput.fill("Riley Review")
  if ((await displayNameInput.inputValue()) !== "Riley Review") {
    throw new Error(
      `Expected #dialog-display-name to retain typed text, got "${await displayNameInput.inputValue()}"`
    )
  }
  await page.keyboard.press("Escape")
  await displayNameInput.waitFor({ state: "hidden" })

  // Switch preset: Sera + Emerald
  await page.getByRole("button", { name: "sera", exact: true }).click()
  await page.getByRole("button", { name: "emerald", exact: true }).click()

  // B2 retention after preset switch
  if ((await emailInput.inputValue()) !== "review@example.test") {
    throw new Error(
      `Expected #gallery-email to survive preset switch, got "${await emailInput.inputValue()}"`
    )
  }
  await page.getByRole("button", { name: "Edit profile", exact: true }).click()
  await displayNameInput.waitFor({ state: "visible" })
  if ((await displayNameInput.inputValue()) !== "Riley Review") {
    throw new Error(
      `Expected #dialog-display-name to survive preset switch, got "${await displayNameInput.inputValue()}"`
    )
  }
  await page.keyboard.press("Escape")
  await displayNameInput.waitFor({ state: "hidden" })

  const switchedBg = await readPrimaryBg()
  if (switchedBg === defaultBg) {
    throw new Error(
      `Expected primary button background to change after switching preset, stayed ${defaultBg}`
    )
  }

  const switchedSearch = await page.evaluate(() => location.search)
  if (!switchedSearch.includes("preset=v1-sera-neutral-emerald-md")) {
    throw new Error(`Expected URL to carry preset code, got ${switchedSearch}`)
  }

  // Reload reproduces the view
  await page.reload({ waitUntil: "networkidle" })
  const reloadedBg = await readPrimaryBg()
  if (reloadedBg !== switchedBg) {
    throw new Error(
      `Reload changed primary button background: ${switchedBg} -> ${reloadedBg}`
    )
  }

  // Switch to dark mode
  await page.getByRole("button", { name: "dark", exact: true }).click()
  const isDark = await page.evaluate(() =>
    document.documentElement.classList.contains("dark")
  )
  if (!isDark) throw new Error("Expected <html class='dark'> in dark mode")
  const darkBg = await readPrimaryBg()
  if (darkBg === switchedBg) {
    throw new Error(
      `Expected primary button background to change in dark mode, stayed ${switchedBg}`
    )
  }
  const darkFailures = await page
    .locator('[data-testid="audit-failures"]')
    .getAttribute("data-failures")
  if (darkFailures !== "0") {
    throw new Error(`Expected 0 failures in dark mode, got ${darkFailures}`)
  }

  // B5: Delete button contrast in Sera Dark and Vega Dark
  await measureDeleteContrast("sera-dark")
  await page.getByRole("button", { name: "vega", exact: true }).click()
  await page.getByRole("button", { name: "default", exact: true }).click()
  await measureDeleteContrast("vega-dark")
  await page.getByRole("button", { name: "sera", exact: true }).click()
  await page.getByRole("button", { name: "emerald", exact: true }).click()
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })

  if (shotsDir.length > 0) {
    await page.screenshot({
      path: join(shotsDir, "playground-1280-dark.png"),
      fullPage: true
    })
  }

  // Invalid URL fallback
  await page.goto(`${baseUrl}/?preset=v9-bogus`, { waitUntil: "networkidle" })
  const noticeText = await page
    .locator('[data-testid="url-notice"]')
    .textContent()
  if (noticeText === null || !noticeText.includes("v9-bogus")) {
    throw new Error(
      `Expected invalid-code fallback notice, got ${String(noticeText)}`
    )
  }
  const fallbackPreset = await page
    .locator("style[data-preset]")
    .getAttribute("data-preset")
  if (fallbackPreset !== "v1-vega-neutral-default-md") {
    throw new Error(
      `Expected fallback preset v1-vega-neutral-default-md, got ${fallbackPreset}`
    )
  }

  // Keyboard check & R3-1: on a fresh desktop page, Tab reaches Copy agent prompt, #section-nav links,
  // and #desktop-audit (where End scrolls to final pair).
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  await page.keyboard.press("Tab")
  const activeTag = await page.evaluate(() => document.activeElement?.tagName)
  if (activeTag !== "A" && activeTag !== "BUTTON") {
    throw new Error(
      `Expected Tab to focus skip link or button, got ${String(activeTag)}`
    )
  }
  let reachedDesktopAudit = false
  let reachedCopyPrompt = false
  const reachedSectionHrefs: Array<string> = []
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press("Tab")
    const info = await page.evaluate(() => {
      const el = document.activeElement
      return {
        id: el?.id ?? "",
        testId: el?.getAttribute("data-testid") ?? "",
        inSectionNav: el?.closest("#section-nav") !== null,
        href: el?.getAttribute("href") ?? ""
      }
    })
    if (info.testId === "copy-agent-prompt") reachedCopyPrompt = true
    if (info.inSectionNav && info.href.length > 0) {
      reachedSectionHrefs.push(info.href)
    }
    if (info.id === "desktop-audit") {
      reachedDesktopAudit = true
      break
    }
  }
  if (!reachedCopyPrompt) {
    throw new Error(
      "Expected ordinary desktop Tab order to reach Copy agent prompt button (#34)"
    )
  }
  if (
    reachedSectionHrefs.join(",") !==
    "#section-basics,#section-forms,#section-selection,#section-overlays"
  ) {
    throw new Error(
      `Expected Tab order to traverse all 4 #section-nav links, got ${JSON.stringify(reachedSectionHrefs)}`
    )
  }
  if (!reachedDesktopAudit) {
    throw new Error(
      "Expected ordinary desktop Tab order to reach #desktop-audit"
    )
  }
  await page.keyboard.press("End")
  await page.waitForFunction(
    () => {
      const panel = document.getElementById("desktop-audit")
      return (
        panel !== null &&
        panel.scrollTop > 0 &&
        panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 2
      )
    },
    undefined,
    { timeout: 5000 }
  )

  // #34 Copy agent prompt: exact formatAgentPrompt output for default and switched URL presets,
  // visible confirmation, and polite live-region announcement.
  const verifyCopyAgentPrompt = async (expectedCode: string) => {
    const expectedPrompt = formatAgentPrompt({ preset: expectedCode })
    if (!expectedPrompt.includes("bun add effect-ui-extra@")) {
      throw new Error(
        `Expected formatAgentPrompt to include npm install line from #30, got: ${expectedPrompt.slice(0, 200)}`
      )
    }
    await page.locator('[data-testid="copy-agent-prompt"]').click()
    await page
      .locator('[data-testid="agent-prompt-confirmation"]')
      .waitFor({ state: "visible", timeout: 5000 })
    const confirmationText =
      (await page
        .locator('[data-testid="agent-prompt-confirmation"]')
        .textContent()) ?? ""
    if (!confirmationText.includes(expectedCode)) {
      throw new Error(
        `Expected visible confirmation for ${expectedCode}, got "${confirmationText}"`
      )
    }
    const copyStatusText =
      (await page.locator('[data-testid="copy-status"]').textContent()) ?? ""
    if (
      !copyStatusText.includes(
        `Copied agent setup prompt for ${expectedCode} to clipboard.`
      )
    ) {
      throw new Error(
        `Expected polite live region to announce agent prompt copy for ${expectedCode}, got "${copyStatusText}"`
      )
    }
    const clipboardText = await readClipboard()
    if (clipboardText !== expectedPrompt) {
      throw new Error(
        `Clipboard text mismatch for ${expectedCode}: got ${clipboardText.length} chars, expected ${expectedPrompt.length} chars`
      )
    }
  }

  await verifyCopyAgentPrompt("v1-vega-neutral-default-md")
  await page.getByRole("button", { name: "sera", exact: true }).click()
  await page.getByRole("button", { name: "emerald", exact: true }).click()
  await verifyCopyAgentPrompt("v1-sera-neutral-emerald-md")
  // Restore default preset for downstream checks
  await page.getByRole("button", { name: "vega", exact: true }).click()
  await page.getByRole("button", { name: "default", exact: true }).click()

  // #34 Fluid hover section navigation: #20 CSS-only contract (gapless, highlight last child),
  // rest state, forward & reverse hover glides, mid-gap hover, forward & reverse Tab focus,
  // and reduced-motion 0-frame jump in both directions.
  const navLit = (targetPage: Page): Promise<string> =>
    targetPage.evaluate(() => {
      for (const a of document.getAnimations()) a.finish()
      const nav = document.getElementById("section-nav")
      const hl = nav?.querySelector<HTMLElement>("[data-fluid-hover-highlight]")
      if (nav === null || hl === null || hl === undefined) return "missing"
      if (Number(getComputedStyle(hl).opacity) < 0.5) return "hidden"
      const h = hl.getBoundingClientRect()
      const style = getComputedStyle(nav)
      const ix =
        parseFloat(style.getPropertyValue("--eui-fluid-hover-inset-inline")) ||
        0
      const iy =
        parseFloat(style.getPropertyValue("--eui-fluid-hover-inset-block")) || 0
      for (const a of nav.querySelectorAll("a")) {
        const r = a.getBoundingClientRect()
        const near = (x: number, y: number) => Math.abs(x - y) <= 1.5
        if (
          near(h.left, r.left + ix) &&
          near(h.right, r.right - ix) &&
          near(h.top, r.top + iy) &&
          near(h.bottom, r.bottom - iy)
        ) {
          return a.textContent?.trim() ?? ""
        }
      }
      return "elsewhere"
    })

  const navLinkCenter = (targetPage: Page, href: string) =>
    targetPage.evaluate((h) => {
      const a = document.querySelector<HTMLElement>(
        `#section-nav a[href="${h}"]`
      )
      if (a === null) throw new Error(`Missing #section-nav a[href="${h}"]`)
      const r = a.getBoundingClientRect()
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }
    }, href)

  const measureNavHop = async (
    targetPage: Page,
    fromHref: string,
    toHref: string,
    expectedEndLabel: string
  ): Promise<{ readonly frames: number; readonly endLit: string }> => {
    const from = await navLinkCenter(targetPage, fromHref)
    const to = await navLinkCenter(targetPage, toHref)
    await targetPage.mouse.move(from.x, from.y)
    await navLit(targetPage)
    await targetPage.evaluate(() => {
      const hl = document.querySelector(
        "#section-nav [data-fluid-hover-highlight]"
      )
      const t0 = performance.now()
      document.body.dataset.fluidXs = ""
      const step = () => {
        if (hl !== null) {
          document.body.dataset.fluidXs += ` ${Math.round(hl.getBoundingClientRect().left)}`
        }
        if (performance.now() - t0 < 500) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
    await targetPage.waitForTimeout(30)
    await targetPage.mouse.move(to.x, to.y)
    await targetPage.waitForTimeout(550)
    const xs = (
      await targetPage.evaluate(() => document.body.dataset.fluidXs ?? "")
    )
      .trim()
      .split(/\s+/)
      .filter((s) => s.length > 0)
      .map(Number)
    const start = xs[0] ?? 0
    const end = xs.at(-1) ?? 0
    const lo = Math.min(start, end)
    const hi = Math.max(start, end)
    const intermediate = new Set(xs.filter((x) => x > lo && x < hi)).size
    const endLit = await navLit(targetPage)
    if (endLit !== expectedEndLabel) {
      throw new Error(
        `Fluid hover hop ${fromHref} -> ${toHref} ended on "${endLit}", expected "${expectedEndLabel}"`
      )
    }
    return { frames: intermediate, endLit }
  }

  const parseCssTimeMs = (raw: string): number => {
    const trimmed = raw.trim()
    if (trimmed.endsWith("ms")) return Number.parseFloat(trimmed)
    if (trimmed.endsWith("s")) return Number.parseFloat(trimmed) * 1000
    return Number.NaN
  }

  // Verify #20 DOM & gapless layout contract
  const navContract = await page.evaluate(() => {
    const nav = document.getElementById("section-nav")
    if (nav === null) return null
    const cs = getComputedStyle(nav)
    const last = nav.lastElementChild
    return {
      hasFluidHover: nav.hasAttribute("data-fluid-hover"),
      lastIsHighlight:
        last?.hasAttribute("data-fluid-hover-highlight") ?? false,
      lastAriaHidden: last?.getAttribute("aria-hidden") ?? "",
      gap: cs.columnGap,
      pad: `${cs.paddingTop}/${cs.paddingRight}/${cs.paddingBottom}/${cs.paddingLeft}`,
      insetX: parseFloat(cs.getPropertyValue("--eui-fluid-hover-inset-inline")),
      insetY: parseFloat(cs.getPropertyValue("--eui-fluid-hover-inset-block")),
      glide: cs.getPropertyValue("--eui-fluid-hover-glide").trim()
    }
  })
  if (
    navContract === null ||
    !navContract.hasFluidHover ||
    !navContract.lastIsHighlight ||
    navContract.lastAriaHidden !== "true" ||
    (navContract.gap !== "0px" && navContract.gap !== "normal") ||
    navContract.pad !== "0px/0px/0px/0px" ||
    !(navContract.insetX > 0) ||
    !(navContract.insetY > 0) ||
    Math.abs(parseCssTimeMs(navContract.glide) - 376) > 1
  ) {
    throw new Error(
      `Fluid hover #20 contract failed: ${JSON.stringify(navContract)}`
    )
  }

  // At rest (pointer outside nav), highlight sits on aria-current="location" (Basics)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.mouse.move(5, 5)
  const restLit = await navLit(page)
  if (restLit !== "Basics") {
    throw new Error(
      `Expected #section-nav rest highlight on Basics, got "${restLit}"`
    )
  }

  // Forward AND reverse hover glide hops independently capture intermediate frames
  const forwardHop = await measureNavHop(
    page,
    "#section-basics",
    "#section-overlays",
    "Overlays"
  )
  if (forwardHop.frames < 2) {
    throw new Error(
      `Expected forward fluid hover glide (Basics -> Overlays) >= 2 intermediate frames, got ${forwardHop.frames}`
    )
  }
  const reverseHop = await measureNavHop(
    page,
    "#section-overlays",
    "#section-basics",
    "Basics"
  )
  if (reverseHop.frames < 2) {
    throw new Error(
      `Expected reverse fluid hover glide (Overlays -> Basics) >= 2 intermediate frames, got ${reverseHop.frames}`
    )
  }

  // Mid-gap hover between Forms and Selection keeps highlight active (never hidden/elsewhere)
  const midGap = await page.evaluate(() => {
    const forms = document.querySelector(
      '#section-nav a[href="#section-forms"]'
    )
    const sel = document.querySelector(
      '#section-nav a[href="#section-selection"]'
    )
    if (forms === null || sel === null) return null
    const fr = forms.getBoundingClientRect()
    const sr = sel.getBoundingClientRect()
    return { x: (fr.right + sr.left) / 2, y: (fr.top + fr.bottom) / 2 }
  })
  if (midGap === null) throw new Error("Missing Forms/Selection nav links")
  await page.mouse.move(midGap.x, midGap.y)
  const gapLit = await navLit(page)
  if (gapLit !== "Forms" && gapLit !== "Selection") {
    throw new Error(
      `Expected gapless hover between Forms and Selection to light Forms or Selection, got "${gapLit}"`
    )
  }

  // Keyboard Tab forward and Shift+Tab reverse move the single highlight between items
  await page.mouse.move(5, 5)
  await page.locator('[data-testid="copy-agent-prompt"]').focus()
  for (const label of ["Basics", "Forms", "Selection", "Overlays"]) {
    await page.keyboard.press("Tab")
    const got = await navLit(page)
    if (got !== label) {
      throw new Error(
        `Expected Tab into #section-nav to light "${label}", got "${got}"`
      )
    }
  }
  for (const label of ["Selection", "Forms", "Basics"]) {
    await page.keyboard.press("Shift+Tab")
    const got = await navLit(page)
    if (got !== label) {
      throw new Error(
        `Expected Shift+Tab in #section-nav to light "${label}", got "${got}"`
      )
    }
  }

  // Reduced motion: #20 sets --eui-fluid-hover-glide: 0s!important and both forward & reverse hops jump with 0 frames
  const reducedCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce"
  })
  const reducedPage = await reducedCtx.newPage()
  await reducedPage.goto(baseUrl, { waitUntil: "networkidle" })
  const reducedGlide = await reducedPage.evaluate(() => {
    const nav = document.getElementById("section-nav")
    return nav === null
      ? ""
      : getComputedStyle(nav).getPropertyValue("--eui-fluid-hover-glide").trim()
  })
  if (parseCssTimeMs(reducedGlide) !== 0) {
    throw new Error(
      `Expected --eui-fluid-hover-glide to be 0ms under prefers-reduced-motion: reduce, got "${reducedGlide}"`
    )
  }
  const reducedForward = await measureNavHop(
    reducedPage,
    "#section-basics",
    "#section-overlays",
    "Overlays"
  )
  const reducedReverse = await measureNavHop(
    reducedPage,
    "#section-overlays",
    "#section-basics",
    "Basics"
  )
  if (reducedForward.frames !== 0 || reducedReverse.frames !== 0) {
    throw new Error(
      `Expected 0 intermediate frames under reduced motion, got forward=${reducedForward.frames} reverse=${reducedReverse.frames}`
    )
  }
  await reducedCtx.close()

  // PR #48 B3: direct load with #section-forms, Forms -> Overlays -> Back -> Forward,
  // reload with #section-forms, and changing the preset preserves #section-forms and aria-current="location".
  const historyCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 }
  })
  await enableClipboard(historyCtx)
  const historyPage = await historyCtx.newPage()
  historyPage.on("pageerror", (e) =>
    errors.push(`history pageerror: ${String(e)}`)
  )
  historyPage.on("console", (m) => {
    if (m.type() === "error") errors.push(`history console.error: ${m.text()}`)
  })
  const readCurrentSectionHref = () =>
    historyPage.evaluate(
      () =>
        document
          .querySelector('#section-nav a[aria-current="location"]')
          ?.getAttribute("href") ?? ""
    )

  await historyPage.goto(`${baseUrl}/#section-forms`, {
    waitUntil: "networkidle"
  })
  if ((await readCurrentSectionHref()) !== "#section-forms") {
    throw new Error(
      `Expected direct load /#section-forms to mark Forms current, got "${await readCurrentSectionHref()}"`
    )
  }
  await historyPage.mouse.move(5, 5)
  if ((await navLit(historyPage)) !== "Forms") {
    throw new Error(
      `Expected rest highlight on Forms after direct load, got "${await navLit(historyPage)}"`
    )
  }

  // Forms -> Overlays -> Back -> Forward -> Back
  await historyPage.locator('#section-nav a[href="#section-overlays"]').click()
  await historyPage.waitForFunction(
    () =>
      location.hash === "#section-overlays" &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-overlays",
    undefined,
    { timeout: 5000 }
  )
  await historyPage.goBack()
  await historyPage.waitForFunction(
    () =>
      location.hash === "#section-forms" &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-forms",
    undefined,
    { timeout: 5000 }
  )
  await historyPage.mouse.move(5, 5)
  if ((await navLit(historyPage)) !== "Forms") {
    throw new Error(
      `Expected Back to return rest highlight to Forms, got "${await navLit(historyPage)}"`
    )
  }

  await historyPage.goForward()
  await historyPage.waitForFunction(
    () =>
      location.hash === "#section-overlays" &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-overlays",
    undefined,
    { timeout: 5000 }
  )

  await historyPage.goBack()
  await historyPage.waitForFunction(
    () => location.hash === "#section-forms",
    undefined,
    { timeout: 5000 }
  )

  // Reload at #section-forms keeps Forms current
  await historyPage.reload({ waitUntil: "networkidle" })
  if (
    (await historyPage.evaluate(() => location.hash)) !== "#section-forms" ||
    (await readCurrentSectionHref()) !== "#section-forms"
  ) {
    throw new Error(
      `Expected reload at #section-forms to keep hash and Forms current, got hash="${await historyPage.evaluate(() => location.hash)}" current="${await readCurrentSectionHref()}"`
    )
  }

  // Changing the preset preserves #section-forms in the URL and keeps Forms current
  await historyPage.getByRole("button", { name: "sera", exact: true }).click()
  await historyPage
    .getByRole("button", { name: "emerald", exact: true })
    .click()
  const afterPresetChange = await historyPage.evaluate(() => ({
    search: location.search,
    hash: location.hash,
    currentHref:
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") ?? ""
  }))
  if (
    !afterPresetChange.search.includes("preset=v1-sera-neutral-emerald-md") ||
    afterPresetChange.hash !== "#section-forms" ||
    afterPresetChange.currentHref !== "#section-forms"
  ) {
    throw new Error(
      `Expected preset change to preserve #section-forms and Forms current, got ${JSON.stringify(afterPresetChange)}`
    )
  }

  // PR #48 R2-1: Back/Forward reconciles preset + mode + section together, updates rendered theme,
  // clears stale copy feedback, and copies the formatter output for the restored URL's preset.
  const vegaCode = "v1-vega-neutral-default-md"
  const seraCode = "v1-sera-neutral-emerald-md"
  const readHistoryPrimaryBg = () =>
    historyPage.evaluate(() => {
      for (const anim of document.getAnimations()) anim.finish()
      const btn = document.querySelector<HTMLElement>(
        '#gallery [data-slot="button"]'
      )
      if (btn === null) throw new Error('Missing #gallery [data-slot="button"]')
      return getComputedStyle(btn).backgroundColor
    })
  const readHistoryState = () =>
    historyPage.evaluate(() => ({
      search: location.search,
      hash: location.hash,
      presetAttr:
        document
          .querySelector("style[data-preset]")
          ?.getAttribute("data-preset") ?? "",
      hasDarkClass: document.documentElement.classList.contains("dark"),
      colorScheme:
        document.documentElement.getAttribute("data-color-scheme") ?? "",
      currentHref:
        document
          .querySelector('#section-nav a[aria-current="location"]')
          ?.getAttribute("href") ?? ""
    }))

  await historyPage.goto(`${baseUrl}/?preset=${vegaCode}&mode=light`, {
    waitUntil: "networkidle"
  })
  const vegaLightBg = await readHistoryPrimaryBg()
  await historyPage.locator('#section-nav a[href="#section-forms"]').click()
  await historyPage.waitForFunction(
    () =>
      location.hash === "#section-forms" &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-forms",
    undefined,
    { timeout: 5000 }
  )
  await historyPage.locator('#section-nav a[href="#section-overlays"]').click()
  await historyPage.waitForFunction(
    () =>
      location.hash === "#section-overlays" &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-overlays",
    undefined,
    { timeout: 5000 }
  )
  await historyPage.getByRole("button", { name: "sera", exact: true }).click()
  await historyPage
    .getByRole("button", { name: "emerald", exact: true })
    .click()
  await historyPage.getByRole("button", { name: "dark", exact: true }).click()
  const onSeraDark = await readHistoryState()
  const seraDarkBg = await readHistoryPrimaryBg()
  if (
    onSeraDark.search !== `?preset=${seraCode}&mode=dark` ||
    onSeraDark.hash !== "#section-overlays" ||
    onSeraDark.presetAttr !== seraCode ||
    !onSeraDark.hasDarkClass ||
    onSeraDark.colorScheme !== "dark" ||
    onSeraDark.currentHref !== "#section-overlays" ||
    seraDarkBg === vegaLightBg
  ) {
    throw new Error(
      `Expected Sera/Emerald dark on Overlays before Back, got ${JSON.stringify(onSeraDark)} bg=${seraDarkBg} (vegaLightBg=${vegaLightBg})`
    )
  }

  // Back -> must restore Vega light, Forms current, rendered primary color, and Copy agent prompt output
  await historyPage.goBack()
  await historyPage.waitForFunction(
    (code) =>
      location.search === `?preset=${code}&mode=light` &&
      location.hash === "#section-forms" &&
      document
        .querySelector("style[data-preset]")
        ?.getAttribute("data-preset") === code &&
      !document.documentElement.classList.contains("dark") &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-forms",
    vegaCode,
    { timeout: 5000 }
  )
  const afterBack = await readHistoryState()
  const bgAfterBack = await readHistoryPrimaryBg()
  if (afterBack.colorScheme !== "light" || bgAfterBack !== vegaLightBg) {
    throw new Error(
      `Expected Back to restore Vega light scheme and primary color (${vegaLightBg}), got ${JSON.stringify(afterBack)} bg=${bgAfterBack}`
    )
  }
  await historyPage.mouse.move(5, 5)
  if ((await navLit(historyPage)) !== "Forms") {
    throw new Error(
      `Expected Back to rest highlight on Forms, got "${await navLit(historyPage)}"`
    )
  }
  await historyPage.locator('[data-testid="copy-agent-prompt"]').click()
  await historyPage
    .locator('[data-testid="agent-prompt-confirmation"]')
    .waitFor({ state: "visible", timeout: 5000 })
  const backClipboard = await readClipboard(historyPage)
  const expectedVegaPrompt = formatAgentPrompt({ preset: vegaCode })
  if (backClipboard !== expectedVegaPrompt) {
    throw new Error(
      `R2-1 Back clipboard mismatch: got ${backClipboard.length} chars, expected Vega prompt (${expectedVegaPrompt.length} chars)`
    )
  }
  const backConfirm =
    (await historyPage
      .locator('[data-testid="agent-prompt-confirmation"]')
      .textContent()) ?? ""
  const backStatus =
    (await historyPage.locator('[data-testid="copy-status"]').textContent()) ??
    ""
  if (!backConfirm.includes(vegaCode) || !backStatus.includes(vegaCode)) {
    throw new Error(
      `Expected Back confirmation and live status to name ${vegaCode}, got confirm="${backConfirm}" status="${backStatus}"`
    )
  }

  // Forward -> must restore Sera/Emerald dark, Overlays current, clear Vega copy confirmation, and copy Sera prompt
  await historyPage.goForward()
  await historyPage.waitForFunction(
    (code) =>
      location.search === `?preset=${code}&mode=dark` &&
      location.hash === "#section-overlays" &&
      document
        .querySelector("style[data-preset]")
        ?.getAttribute("data-preset") === code &&
      document.documentElement.classList.contains("dark") &&
      document
        .querySelector('#section-nav a[aria-current="location"]')
        ?.getAttribute("href") === "#section-overlays",
    seraCode,
    { timeout: 5000 }
  )
  const afterForward = await readHistoryState()
  const bgAfterForward = await readHistoryPrimaryBg()
  if (afterForward.colorScheme !== "dark" || bgAfterForward !== seraDarkBg) {
    throw new Error(
      `Expected Forward to restore Sera/Emerald dark scheme and primary color (${seraDarkBg}), got ${JSON.stringify(afterForward)} bg=${bgAfterForward}`
    )
  }
  const staleConfirmVisible = await historyPage
    .locator('[data-testid="agent-prompt-confirmation"]')
    .isVisible()
  const staleStatus =
    (await historyPage.locator('[data-testid="copy-status"]').textContent()) ??
    ""
  if (staleConfirmVisible || staleStatus !== "") {
    throw new Error(
      `Expected Forward preset change to clear Vega copy confirmation and status, got visible=${String(staleConfirmVisible)} status="${staleStatus}"`
    )
  }
  await historyPage.mouse.move(5, 5)
  if ((await navLit(historyPage)) !== "Overlays") {
    throw new Error(
      `Expected Forward to rest highlight on Overlays, got "${await navLit(historyPage)}"`
    )
  }
  await historyPage.locator('[data-testid="copy-agent-prompt"]').click()
  await historyPage
    .locator('[data-testid="agent-prompt-confirmation"]')
    .waitFor({ state: "visible", timeout: 5000 })
  const forwardClipboard = await readClipboard(historyPage)
  const expectedSeraPrompt = formatAgentPrompt({ preset: seraCode })
  if (forwardClipboard !== expectedSeraPrompt) {
    throw new Error(
      `R2-1 Forward clipboard mismatch: got ${forwardClipboard.length} chars, expected Sera prompt (${expectedSeraPrompt.length} chars)`
    )
  }
  const forwardConfirm =
    (await historyPage
      .locator('[data-testid="agent-prompt-confirmation"]')
      .textContent()) ?? ""
  const forwardStatus =
    (await historyPage.locator('[data-testid="copy-status"]').textContent()) ??
    ""
  if (!forwardConfirm.includes(seraCode) || !forwardStatus.includes(seraCode)) {
    throw new Error(
      `Expected Forward confirmation and live status to name ${seraCode}, got confirm="${forwardConfirm}" status="${forwardStatus}"`
    )
  }
  await historyCtx.close()

  // Live accessibility checks (#33 + B1-B3): lazy-loaded on panel open, 0 violations across all 14 badges
  // (derived from AUDITED_SPECIMEN_IDS + verified against every interactive gallery figure),
  // Copy code does not mask audit status (B3), Re-run keeps keyboard focus (B2),
  // planted defect flags keyboard-arrow-down within one interaction, toggling off restores 0 violations.
  const jsBeforeA11yOpen = allJsRequests.filter((p) => p.includes("a11yRunner"))
  if (jsBeforeA11yOpen.length > 0) {
    throw new Error(
      `Expected a11yRunner chunk to remain unloaded before opening Accessibility, got ${JSON.stringify(jsBeforeA11yOpen)}`
    )
  }

  // B3: click Copy code before opening Accessibility
  await page.getByRole("button", { name: "Copy code", exact: true }).click()
  await page.waitForFunction(
    () =>
      (document.querySelector('[data-testid="copy-status"]')?.textContent ?? "")
        .length > 0,
    undefined,
    { timeout: 5000 }
  )

  await page.locator('[data-testid="audit-tab-a11y"]').click()
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })

  const lazyA11yRequests = allJsRequests.filter((p) => p.includes("a11yRunner"))
  if (lazyA11yRequests.length === 0) {
    throw new Error(
      `Expected lazy a11yRunner JS request after opening Accessibility panel; saw ${JSON.stringify(allJsRequests)}`
    )
  }

  // B3: desktop audit live region announces clean pass even after Copy code
  const desktopCleanStatus =
    (await page.locator('[data-testid="desktop-a11y-status"]').textContent()) ??
    ""
  if (
    !desktopCleanStatus.includes(
      `0 violations across ${AUDITED_SPECIMEN_IDS.length} components`
    )
  ) {
    throw new Error(
      `Expected desktop-a11y-status to announce clean pass after Copy code, got "${desktopCleanStatus}"`
    )
  }

  // B1: every gallery figure with an interactive control has a 0-violation badge (14 total, including card & toast)
  const interactiveFigureIds = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "#gallery figure[data-specimen-id]"
      )
    )
      .filter(
        (fig) =>
          fig.querySelector(
            'button, input, [role="checkbox"], [role="switch"], [role="radio"], [role="tab"], [role="combobox"], [role="slider"], [role="menuitem"]'
          ) !== null
      )
      .map((fig) => fig.getAttribute("data-specimen-id") ?? "")
  )
  if (
    interactiveFigureIds.length !== AUDITED_SPECIMEN_IDS.length ||
    interactiveFigureIds.some((id, i) => id !== AUDITED_SPECIMEN_IDS[i])
  ) {
    throw new Error(
      `Interactive figure coverage mismatch: rendered=${JSON.stringify(interactiveFigureIds)} expected=${JSON.stringify(AUDITED_SPECIMEN_IDS)}`
    )
  }

  for (const id of AUDITED_SPECIMEN_IDS) {
    const badge = page.locator(`[data-testid="a11y-badge-${id}"]`)
    const violations = await badge.getAttribute("data-violations")
    const text = (await badge.textContent()) ?? ""
    if (violations !== "0" || !text.includes("0 violations")) {
      throw new Error(
        `Expected 0 violations on badge ${id}, got data-violations=${String(violations)} text="${text}"`
      )
    }
  }

  // B2: focusing Re-run and pressing Space keeps keyboard focus on Re-run after clean completion
  await page.locator('[data-testid="a11y-rerun"]').focus()
  await page.keyboard.press("Space")
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const activeAfterCleanRerun = await page.evaluate(
    () =>
      document.activeElement?.getAttribute("data-testid") ??
      document.activeElement?.tagName ??
      ""
  )
  if (activeAfterCleanRerun !== "a11y-rerun") {
    throw new Error(
      `Expected focus to stay on a11y-rerun after clean Space re-run, got "${activeAfterCleanRerun}"`
    )
  }

  const menubarNoteText =
    (await page.locator('[data-testid="a11y-row-menubar"]').textContent()) ?? ""
  if (
    !menubarNoteText.includes("roving-tabindex-count") ||
    !menubarNoteText.includes("menubar-arrow-forward")
  ) {
    throw new Error(
      `Expected Menubar row to explain #21 omission (roving-tabindex-count & menubar-arrow-forward), got "${menubarNoteText}"`
    )
  }

  const overflowDesktopA11y = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  if (overflowDesktopA11y > 0) {
    throw new Error(
      `Desktop overflowed horizontally by ${overflowDesktopA11y}px with Accessibility open`
    )
  }

  if (shotsDir.length > 0) {
    await page.screenshot({
      path: join(shotsDir, "playground-1280-light-a11y-clean.png"),
      fullPage: true
    })
  }

  // Plant a defect (single click): live check reports keyboard-arrow-down
  await page.locator('[data-testid="plant-defect-switch"]').click()
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="failed"]')
    .waitFor({ state: "visible", timeout: 15000 })

  const failedPanelText =
    (await page.locator('[data-testid="a11y-panel"]').textContent()) ?? ""
  if (!failedPanelText.includes("keyboard-arrow-down")) {
    throw new Error(
      `Expected a11y panel to name keyboard-arrow-down when defect is planted, got "${failedPanelText}"`
    )
  }
  // B3: desktop audit status announces failure even after Copy code
  const desktopFailedStatus =
    (await page.locator('[data-testid="desktop-a11y-status"]').textContent()) ??
    ""
  if (!desktopFailedStatus.includes("keyboard-arrow-down")) {
    throw new Error(
      `Expected desktop-a11y-status to announce keyboard-arrow-down after Copy code, got "${desktopFailedStatus}"`
    )
  }
  const radioBadgeFailed = page.locator(
    '[data-testid="a11y-badge-radio-group"]'
  )
  const radioFailedCount =
    await radioBadgeFailed.getAttribute("data-violations")
  const radioFailedText = (await radioBadgeFailed.textContent()) ?? ""
  if (
    radioFailedCount === null ||
    Number(radioFailedCount) < 1 ||
    !radioFailedText.includes("keyboard-arrow-down")
  ) {
    throw new Error(
      `Expected radio-group badge to fail with keyboard-arrow-down, got count=${String(radioFailedCount)} text="${radioFailedText}"`
    )
  }
  const plantedMounted = await page
    .locator('[data-planted-defect="radio-group"]')
    .count()
  if (plantedMounted !== 1) {
    throw new Error(
      `Expected BrokenRadioGroup to mount in gallery when defect is planted, found ${plantedMounted}`
    )
  }

  // B2: focusing Re-run and pressing Space keeps keyboard focus on Re-run after failed completion
  await page.locator('[data-testid="a11y-rerun"]').focus()
  await page.keyboard.press("Space")
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="failed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const activeAfterFailedRerun = await page.evaluate(
    () =>
      document.activeElement?.getAttribute("data-testid") ??
      document.activeElement?.tagName ??
      ""
  )
  if (activeAfterFailedRerun !== "a11y-rerun") {
    throw new Error(
      `Expected focus to stay on a11y-rerun after failed Space re-run, got "${activeAfterFailedRerun}"`
    )
  }

  if (shotsDir.length > 0) {
    await page.screenshot({
      path: join(shotsDir, "playground-1280-light-a11y-defect.png"),
      fullPage: true
    })
    // Also capture dark-mode defect view for visual audit
    await page.getByRole("button", { name: "dark", exact: true }).click()
    await page.screenshot({
      path: join(shotsDir, "playground-1280-dark-a11y-defect.png"),
      fullPage: true
    })
    await page.getByRole("button", { name: "light", exact: true }).click()
  }

  // Toggle "Plant a defect" back off -> restores 0 violations on all 14 badges
  await page.locator('[data-testid="plant-defect-switch"]').click()
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  if (
    (await page.locator('[data-planted-defect="radio-group"]').count()) !== 0
  ) {
    throw new Error("Expected BrokenRadioGroup to unmount after toggling off")
  }
  for (const id of AUDITED_SPECIMEN_IDS) {
    const violations = await page
      .locator(`[data-testid="a11y-badge-${id}"]`)
      .getAttribute("data-violations")
    if (violations !== "0") {
      throw new Error(
        `Expected badge ${id} to return to 0 violations, got ${String(violations)}`
      )
    }
  }

  await desktopCtx.close()

  // 2. Mobile 390x844: zero overflow, sticky "Contrast: 0 failures" pill opens and closes drawer.
  const phoneCtx = await browser.newContext({
    viewport: { width: 390, height: 844 }
  })
  const phone = await phoneCtx.newPage()
  phone.on("pageerror", (e) => errors.push(`phone pageerror: ${String(e)}`))
  phone.on("console", (m) => {
    if (m.type() === "error") errors.push(`phone console.error: ${m.text()}`)
  })

  await phone.goto(`${baseUrl}/?preset=v1-sera-neutral-emerald-md&mode=light`, {
    waitUntil: "networkidle"
  })
  const overflowLight = await phone.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  if (overflowLight > 0) {
    throw new Error(`390px light overflowed horizontally by ${overflowLight}px`)
  }

  const pill = phone.locator('[data-testid="audit-pill"]')
  const pillBox = await pill.boundingBox()
  if (pillBox === null || pillBox.y > 100) {
    throw new Error(
      `Expected sticky Contrast pill near top of 390px viewport, got ${JSON.stringify(pillBox)}`
    )
  }

  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-light.png"),
      fullPage: true
    })
  }

  // B1: Keyboard open (Tab, Tab, Enter on audit-pill), focus trapped inside sheet,
  // backdrop wheel does not scroll page, Escape closes and returns focus to audit-pill.
  await phone.keyboard.press("Tab")
  await phone.keyboard.press("Tab")
  const focusedBeforeOpen = await phone.evaluate(() =>
    document.activeElement?.getAttribute("data-testid")
  )
  if (focusedBeforeOpen !== "audit-pill") {
    throw new Error(
      `Expected Tab, Tab to focus audit-pill, got ${String(focusedBeforeOpen)}`
    )
  }
  await phone.keyboard.press("Enter")

  const drawer = phone.locator("#mobile-audit-drawer")
  await drawer.waitFor({ state: "visible" })
  await phone.waitForFunction(
    () => {
      const el = document.getElementById("mobile-audit-drawer")
      return el !== null && el.contains(document.activeElement)
    },
    undefined,
    { timeout: 5000 }
  )

  // Wheel over backdrop must not scroll underlying page
  await phone.mouse.move(20, 20)
  await phone.mouse.wheel(0, 460)
  const scrollAfterBackdropWheel = await phone.evaluate(() => window.scrollY)
  if (scrollAfterBackdropWheel !== 0) {
    throw new Error(
      `Backdrop wheel scrolled background page by ${scrollAfterBackdropWheel}px`
    )
  }

  const drawerText = await drawer.textContent()
  if (
    drawerText === null ||
    !drawerText.includes("APCA Lc") ||
    !drawerText.includes("needs 4.5:1")
  ) {
    throw new Error("Mobile audit drawer missing WCAG threshold or APCA values")
  }

  // B4: zero clipped pair names inside 390px phone audit drawer
  const clippedPhone390 = await phone.evaluate(() => {
    const names = document.querySelectorAll<HTMLElement>(
      "#mobile-audit-drawer ol li > div:nth-child(2) > div:first-child"
    )
    if (names.length === 0) return -1
    let clipped = 0
    for (const el of names) {
      if (el.scrollWidth > el.clientWidth + 1) clipped += 1
    }
    return clipped
  })
  if (clippedPhone390 !== 0) {
    throw new Error(
      `Expected 0 clipped 390px drawer audit labels, got ${clippedPhone390}`
    )
  }

  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-light-drawer.png")
    })
  }

  // R2-1: Keyboard scrolling inside phone audit sheet (PageDown + End reaches final pair)
  await phone.keyboard.press("PageDown")
  await phone.keyboard.press("End")
  await phone.waitForFunction(
    () => {
      const list = document.getElementById("mobile-audit-list")
      return (
        list !== null &&
        list.scrollTop > 0 &&
        list.scrollTop + list.clientHeight >= list.scrollHeight - 2
      )
    },
    undefined,
    { timeout: 5000 }
  )

  // Tab cycles through Close, Contrast tab, Live a11y tab, and back to #mobile-audit-list while staying trapped in drawer
  const expectedTabCycle = [
    { kind: "aria-label", value: "Close contrast audit" },
    { kind: "data-testid", value: "mobile-audit-tab-contrast" },
    { kind: "data-testid", value: "mobile-audit-tab-a11y" },
    { kind: "id", value: "mobile-audit-list" }
  ] as const
  for (const expected of expectedTabCycle) {
    await phone.keyboard.press("Tab")
    const focused = await phone.evaluate((attr) => {
      const active = document.activeElement
      return {
        inDrawer:
          document.getElementById("mobile-audit-drawer")?.contains(active) ??
          false,
        actual: active?.getAttribute(attr) ?? ""
      }
    }, expected.kind)
    if (!focused.inDrawer || focused.actual !== expected.value) {
      throw new Error(
        `Expected Tab cycle inside #mobile-audit-drawer to focus ${expected.kind}="${expected.value}", got ${JSON.stringify(focused)}`
      )
    }
  }

  // Phone Accessibility tab (B2, B3, B5): reset scroll to top, run checks, verify Re-run focus,
  // verify Copy code doesn't mask mobile-a11y-status, and verify keyboard-arrow-down is visibly above the fold at 390x844!
  await phone.evaluate(() => {
    const list = document.getElementById("mobile-audit-list")
    if (list !== null) list.scrollTop = 0
  })
  await phone.locator('[data-testid="mobile-audit-tab-a11y"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const overflowPhoneA11y = await phone.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  if (overflowPhoneA11y > 0) {
    throw new Error(
      `390px phone overflowed by ${overflowPhoneA11y}px with Accessibility open`
    )
  }
  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-light-a11y.png")
    })
  }
  // B2 on phone: Re-run keeps focus on clean re-run
  await phone.locator('[data-testid="mobile-a11y-rerun"]').focus()
  await phone.keyboard.press("Space")
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const phoneActiveCleanRerun = await phone.evaluate(
    () =>
      document.activeElement?.getAttribute("data-testid") ??
      document.activeElement?.tagName ??
      ""
  )
  if (phoneActiveCleanRerun !== "mobile-a11y-rerun") {
    throw new Error(
      `Expected phone focus to stay on mobile-a11y-rerun after clean Space re-run, got "${phoneActiveCleanRerun}"`
    )
  }

  // B5 at 390x844: single switch activation surfaces keyboard-arrow-down visibly inside drawer without scrolling
  await phone.evaluate(() => {
    const list = document.getElementById("mobile-audit-list")
    if (list !== null) list.scrollTop = 0
  })
  await phone.locator('[data-testid="mobile-plant-defect-switch"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="failed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const phone390Visibility = await phone.evaluate(() => {
    const list = document.getElementById("mobile-audit-list")
    const rule = document.querySelector<HTMLElement>(
      '#mobile-audit-drawer [data-violation-rule="keyboard-arrow-down"]'
    )
    if (list === null || rule === null) return null
    const listRect = list.getBoundingClientRect()
    const ruleRect = rule.getBoundingClientRect()
    return {
      activeId: document.activeElement?.id ?? "",
      viewportHeight: window.innerHeight,
      listTop: listRect.top,
      listBottom: listRect.bottom,
      ruleTop: ruleRect.top,
      ruleBottom: ruleRect.bottom,
      ruleHeight: ruleRect.height
    }
  })
  if (
    phone390Visibility === null ||
    phone390Visibility.ruleHeight <= 0 ||
    phone390Visibility.ruleTop < phone390Visibility.listTop ||
    phone390Visibility.ruleBottom >
      Math.min(phone390Visibility.listBottom, phone390Visibility.viewportHeight)
  ) {
    throw new Error(
      `Expected keyboard-arrow-down to be visibly inside 390x844 drawer without scrolling (B5), got ${JSON.stringify(phone390Visibility)}`
    )
  }
  const mobileFailedStatus =
    (await phone.locator('[data-testid="mobile-a11y-status"]').textContent()) ??
    ""
  if (!mobileFailedStatus.includes("keyboard-arrow-down")) {
    throw new Error(
      `Expected mobile-a11y-status to announce keyboard-arrow-down, got "${mobileFailedStatus}"`
    )
  }
  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-light-a11y-defect.png")
    })
  }

  // B2 on phone: Re-run keeps focus on failed re-run
  await phone.locator('[data-testid="mobile-a11y-rerun"]').focus()
  await phone.keyboard.press("Space")
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="failed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const phoneActiveFailedRerun = await phone.evaluate(
    () =>
      document.activeElement?.getAttribute("data-testid") ??
      document.activeElement?.tagName ??
      ""
  )
  if (phoneActiveFailedRerun !== "mobile-a11y-rerun") {
    throw new Error(
      `Expected phone focus to stay on mobile-a11y-rerun after failed Space re-run, got "${phoneActiveFailedRerun}"`
    )
  }

  await phone.locator('[data-testid="mobile-plant-defect-switch"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  await phone.locator('[data-testid="mobile-audit-tab-contrast"]').click()

  await phone.keyboard.press("Escape")
  await drawer.waitFor({ state: "hidden", timeout: 5000 })
  await phone.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "audit-pill",
    undefined,
    { timeout: 5000 }
  )

  // R2-2: Opening sheet on phone then resizing to desktop (1280x800) closes dialog,
  // clears body scroll lock, restores focus to a visible desktop target, and allows wheel scrolling.
  await phone.locator('[data-testid="audit-pill"]').click()
  await drawer.waitFor({ state: "visible", timeout: 5000 })
  await phone.setViewportSize({ width: 1280, height: 800 })
  await drawer.waitFor({ state: "hidden", timeout: 5000 })
  await phone.waitForFunction(
    () => getComputedStyle(document.body).overflowY !== "hidden",
    undefined,
    { timeout: 5000 }
  )
  await phone.waitForFunction(
    () => {
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || active === document.body) {
        return false
      }
      const rect = active.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    },
    undefined,
    { timeout: 5000 }
  )
  await phone.mouse.move(600, 400)
  await phone.mouse.wheel(0, 460)
  await phone.waitForFunction(() => window.scrollY > 0, undefined, {
    timeout: 5000
  })
  await phone.evaluate(() => window.scrollTo(0, 0))
  await phone.setViewportSize({ width: 390, height: 844 })

  // B3: Blank ?preset=, whitespace ?preset=%20%20, and 150-char ?preset= at 390px and 320px
  for (const query of [
    "?preset=",
    "?preset=%20%20",
    `?preset=${"x".repeat(150)}`
  ]) {
    await phone.goto(`${baseUrl}/${query}`, { waitUntil: "networkidle" })
    const notice = phone.locator('[data-testid="url-notice"]')
    await notice.waitFor({ state: "visible" })
    const overflow = await phone.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
    if (overflow > 0) {
      throw new Error(
        `390px overflowed by ${overflow}px on invalid query ${query.slice(0, 24)}`
      )
    }
    const dismissBox = await phone
      .getByRole("button", { name: "Dismiss notice" })
      .boundingBox()
    if (
      dismissBox === null ||
      dismissBox.x + dismissBox.width > 390 ||
      dismissBox.y < 0 ||
      dismissBox.y + dismissBox.height > 844
    ) {
      throw new Error(
        `Dismiss notice button outside 390x844 viewport for ${query.slice(0, 24)}: ${JSON.stringify(dismissBox)}`
      )
    }
  }

  // B3 residual & R2-1 at 320x800: notice + complete Dismiss button visible without scrolling,
  // zero horizontal overflow, unclipped drawer labels, and keyboard scroll reaches final pair.
  await phone.setViewportSize({ width: 320, height: 800 })
  await phone.goto(`${baseUrl}/?preset=${"x".repeat(150)}`, {
    waitUntil: "networkidle"
  })
  const overflow320 = await phone.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  if (overflow320 > 0) {
    throw new Error(`320px overflowed by ${overflow320}px on 150-char preset`)
  }
  const dismissBox320 = await phone
    .getByRole("button", { name: "Dismiss notice" })
    .boundingBox()
  if (
    dismissBox320 === null ||
    dismissBox320.x + dismissBox320.width > 320 ||
    dismissBox320.y < 0 ||
    dismissBox320.y + dismissBox320.height > 800
  ) {
    throw new Error(
      `Dismiss notice button outside initial 320x800 viewport: ${JSON.stringify(dismissBox320)}`
    )
  }
  await phone.keyboard.press("Tab")
  await phone.keyboard.press("Tab")
  await phone.keyboard.press("Enter")
  await drawer.waitFor({ state: "visible", timeout: 5000 })
  await phone.waitForFunction(
    () => document.activeElement?.id === "mobile-audit-list",
    undefined,
    { timeout: 5000 }
  )
  const clippedPhone320 = await phone.evaluate(() => {
    const names = document.querySelectorAll<HTMLElement>(
      "#mobile-audit-drawer ol li > div:nth-child(2) > div:first-child"
    )
    if (names.length === 0) return -1
    let clipped = 0
    for (const el of names) {
      if (el.scrollWidth > el.clientWidth + 1) clipped += 1
    }
    return clipped
  })
  if (clippedPhone320 !== 0) {
    throw new Error(
      `Expected 0 clipped 320px drawer audit labels, got ${clippedPhone320}`
    )
  }
  await phone.keyboard.press("PageDown")
  await phone.keyboard.press("End")
  await phone.waitForFunction(
    () => {
      const list = document.getElementById("mobile-audit-list")
      return (
        list !== null &&
        list.scrollTop > 0 &&
        list.scrollTop + list.clientHeight >= list.scrollHeight - 2
      )
    },
    undefined,
    { timeout: 5000 }
  )

  // B5 & B3 at 320x800: close, click Copy code, reopen drawer, open Accessibility, click Plant a defect once,
  // verify keyboard-arrow-down is visibly inside 320x800 drawer without scrolling AND mobile-a11y-status announces it.
  await phone.keyboard.press("Escape")
  await drawer.waitFor({ state: "hidden", timeout: 5000 })
  await phone.getByRole("button", { name: "Copy code", exact: true }).click()
  await phone.locator('[data-testid="audit-pill"]').click()
  await drawer.waitFor({ state: "visible", timeout: 5000 })
  await phone.locator('[data-testid="mobile-audit-tab-a11y"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const mobile320CleanStatus =
    (await phone.locator('[data-testid="mobile-a11y-status"]').textContent()) ??
    ""
  if (
    !mobile320CleanStatus.includes(
      `0 violations across ${AUDITED_SPECIMEN_IDS.length} components`
    )
  ) {
    throw new Error(
      `Expected mobile-a11y-status at 320px to announce clean pass after Copy code, got "${mobile320CleanStatus}"`
    )
  }
  await phone.locator('[data-testid="mobile-plant-defect-switch"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="failed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const phone320Visibility = await phone.evaluate(() => {
    const list = document.getElementById("mobile-audit-list")
    const rule = document.querySelector<HTMLElement>(
      '#mobile-audit-drawer [data-violation-rule="keyboard-arrow-down"]'
    )
    if (list === null || rule === null) return null
    const listRect = list.getBoundingClientRect()
    const ruleRect = rule.getBoundingClientRect()
    return {
      viewportHeight: window.innerHeight,
      listTop: listRect.top,
      listBottom: listRect.bottom,
      ruleTop: ruleRect.top,
      ruleBottom: ruleRect.bottom,
      ruleHeight: ruleRect.height
    }
  })
  if (
    phone320Visibility === null ||
    phone320Visibility.ruleHeight <= 0 ||
    phone320Visibility.ruleTop < phone320Visibility.listTop ||
    phone320Visibility.ruleBottom >
      Math.min(phone320Visibility.listBottom, phone320Visibility.viewportHeight)
  ) {
    throw new Error(
      `Expected keyboard-arrow-down to be visibly inside 320x800 drawer without scrolling (B5), got ${JSON.stringify(phone320Visibility)}`
    )
  }
  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-320-light-a11y-defect.png")
    })
  }
  await phone.locator('[data-testid="mobile-plant-defect-switch"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  await phone.locator('[data-testid="mobile-audit-tab-contrast"]').click()
  await phone.keyboard.press("Escape")
  await drawer.waitFor({ state: "hidden", timeout: 5000 })
  await phone.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "audit-pill",
    undefined,
    { timeout: 5000 }
  )
  await phone.setViewportSize({ width: 390, height: 844 })

  // 390px dark mode check
  await phone.goto(`${baseUrl}/?preset=v1-sera-neutral-emerald-md&mode=dark`, {
    waitUntil: "networkidle"
  })
  const overflowDark = await phone.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  if (overflowDark > 0) {
    throw new Error(`390px dark overflowed horizontally by ${overflowDark}px`)
  }

  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-dark.png"),
      fullPage: true
    })
  }

  await phoneCtx.close()

  // 3. Chromium-only accessibility edge checks (R3-2 larger default text 64rem breakpoint, R3-3 forced-colors outlines)
  if (values.engine === "chromium") {
    // R3-2: 20px browser default font makes 64rem === 1280px (not 1024px);
    // opening the phone sheet at 1100x800 and widening to 1280x800 closes the dialog,
    // releases body scroll lock, focuses #desktop-audit, and allows wheel scrolling.
    const largeFontCtx = await browser.newContext({
      viewport: { width: 1100, height: 800 }
    })
    const largeFontPage = await largeFontCtx.newPage()
    largeFontPage.on("pageerror", (e) =>
      errors.push(`large-font pageerror: ${String(e)}`)
    )
    largeFontPage.on("console", (m) => {
      if (m.type() === "error") {
        errors.push(`large-font console.error: ${m.text()}`)
      }
    })
    const cdp = await largeFontCtx.newCDPSession(largeFontPage)
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: 20 } })
    await largeFontPage.goto(baseUrl, { waitUntil: "networkidle" })
    const largeFontBefore = await largeFontPage.evaluate(() => ({
      m1024: matchMedia("(min-width: 1024px)").matches,
      m64rem: matchMedia("(min-width: 64rem)").matches
    }))
    if (!largeFontBefore.m1024 || largeFontBefore.m64rem) {
      throw new Error(
        `Expected 1100px at 20px default font to match 1024px but not 64rem, got ${JSON.stringify(largeFontBefore)}`
      )
    }
    await largeFontPage.locator('[data-testid="audit-pill"]').click()
    const largeFontDrawer = largeFontPage.locator("#mobile-audit-drawer")
    await largeFontDrawer.waitFor({ state: "visible", timeout: 5000 })
    await largeFontPage.setViewportSize({ width: 1280, height: 800 })
    await largeFontDrawer.waitFor({ state: "hidden", timeout: 5000 })
    await largeFontPage.waitForFunction(
      () =>
        getComputedStyle(document.body).overflowY !== "hidden" &&
        document.activeElement?.id === "desktop-audit",
      undefined,
      { timeout: 5000 }
    )
    await largeFontPage.mouse.move(600, 400)
    await largeFontPage.mouse.wheel(0, 460)
    await largeFontPage.waitForFunction(() => window.scrollY > 0, undefined, {
      timeout: 5000
    })
    await largeFontCtx.close()

    // R3-3: forced-colors active preserves a visible 2px solid outline with -2px offset
    // on both #mobile-audit-list (phone sheet) and #desktop-audit (desktop panel).
    const forcedPhoneCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      forcedColors: "active"
    })
    const forcedPhone = await forcedPhoneCtx.newPage()
    await forcedPhone.goto(baseUrl, { waitUntil: "networkidle" })
    await forcedPhone.keyboard.press("Tab")
    await forcedPhone.keyboard.press("Tab")
    await forcedPhone.keyboard.press("Enter")
    await forcedPhone
      .locator("#mobile-audit-drawer")
      .waitFor({ state: "visible", timeout: 5000 })
    await forcedPhone.waitForFunction(
      () => document.activeElement?.id === "mobile-audit-list",
      undefined,
      { timeout: 5000 }
    )
    const forcedMobileOutline = await forcedPhone.evaluate(() => {
      const el = document.getElementById("mobile-audit-list")
      if (el === null) return null
      const s = getComputedStyle(el)
      return {
        style: s.outlineStyle,
        width: s.outlineWidth,
        offset: s.outlineOffset
      }
    })
    if (
      forcedMobileOutline === null ||
      forcedMobileOutline.style !== "solid" ||
      forcedMobileOutline.width !== "2px" ||
      forcedMobileOutline.offset !== "-2px"
    ) {
      throw new Error(
        `Expected forced-colors 2px solid -2px outline on #mobile-audit-list, got ${JSON.stringify(forcedMobileOutline)}`
      )
    }
    await forcedPhoneCtx.close()

    const forcedDesktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      forcedColors: "active"
    })
    const forcedDesktop = await forcedDesktopCtx.newPage()
    await forcedDesktop.goto(baseUrl, { waitUntil: "networkidle" })
    let forcedDesktopReached = false
    for (let i = 0; i < 100; i++) {
      await forcedDesktop.keyboard.press("Tab")
      const id = await forcedDesktop.evaluate(
        () => document.activeElement?.id ?? ""
      )
      if (id === "desktop-audit") {
        forcedDesktopReached = true
        break
      }
    }
    if (!forcedDesktopReached) {
      throw new Error(
        "Expected forced-colors desktop Tab order to reach #desktop-audit"
      )
    }
    const forcedDesktopOutline = await forcedDesktop.evaluate(() => {
      const el = document.getElementById("desktop-audit")
      if (el === null) return null
      const s = getComputedStyle(el)
      return {
        style: s.outlineStyle,
        width: s.outlineWidth,
        offset: s.outlineOffset
      }
    })
    if (
      forcedDesktopOutline === null ||
      forcedDesktopOutline.style !== "solid" ||
      forcedDesktopOutline.width !== "2px" ||
      forcedDesktopOutline.offset !== "-2px"
    ) {
      throw new Error(
        `Expected forced-colors 2px solid -2px outline on #desktop-audit, got ${JSON.stringify(forcedDesktopOutline)}`
      )
    }

    // B4: Chromium forced-colors preserves distinct switch thumb/track colors in OFF and ON states
    // AND distinct pressed vs unpressed styling on Contrast/Accessibility view selector buttons
    // in both light and dark forced palettes.
    for (const scheme of ["light", "dark"] as const) {
      const forcedStateCtx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        forcedColors: "active",
        colorScheme: scheme
      })
      const forcedStatePage = await forcedStateCtx.newPage()
      await forcedStatePage.goto(`${baseUrl}/?mode=${scheme}`, {
        waitUntil: "networkidle"
      })
      const readTabStyles = () =>
        forcedStatePage.evaluate(() => {
          const contrast = document.querySelector<HTMLElement>(
            '[data-testid="audit-tab-contrast"]'
          )
          const a11y = document.querySelector<HTMLElement>(
            '[data-testid="audit-tab-a11y"]'
          )
          if (contrast === null || a11y === null) return null
          const cs = getComputedStyle(contrast)
          const as = getComputedStyle(a11y)
          return {
            contrastPressed: contrast.getAttribute("aria-pressed"),
            contrastBg: cs.backgroundColor,
            contrastColor: cs.color,
            contrastBorder: cs.borderTopWidth,
            a11yPressed: a11y.getAttribute("aria-pressed"),
            a11yBg: as.backgroundColor,
            a11yColor: as.color,
            a11yBorder: as.borderTopWidth
          }
        })
      const contrastSelected = await readTabStyles()
      if (
        contrastSelected === null ||
        contrastSelected.contrastPressed !== "true" ||
        contrastSelected.contrastBg === contrastSelected.a11yBg ||
        contrastSelected.contrastColor === contrastSelected.a11yColor
      ) {
        throw new Error(
          `Expected forced-colors (${scheme}) selected Contrast tab to differ visually from Accessibility tab, got ${JSON.stringify(contrastSelected)}`
        )
      }

      await forcedStatePage.locator('[data-testid="audit-tab-a11y"]').click()
      await forcedStatePage
        .locator('[data-testid="a11y-panel"][data-a11y-state="passed"]')
        .waitFor({ state: "visible", timeout: 15000 })

      const a11ySelected = await readTabStyles()
      if (
        a11ySelected === null ||
        a11ySelected.a11yPressed !== "true" ||
        a11ySelected.a11yBg === a11ySelected.contrastBg ||
        a11ySelected.a11yColor === a11ySelected.contrastColor
      ) {
        throw new Error(
          `Expected forced-colors (${scheme}) selected Accessibility tab to differ visually from Contrast tab, got ${JSON.stringify(a11ySelected)}`
        )
      }

      const readSwitchColors = () =>
        forcedStatePage.evaluate(() => {
          const track = document.querySelector<HTMLElement>(
            '[data-testid="plant-defect-switch"]'
          )
          const thumb = track?.querySelector<HTMLElement>(
            '[data-slot="switch-thumb"]'
          )
          if (track === null || thumb === null || thumb === undefined) {
            return null
          }
          const ts = getComputedStyle(track)
          const bs = getComputedStyle(thumb)
          return {
            checked: track.getAttribute("aria-checked"),
            trackBg: ts.backgroundColor,
            trackBorder: ts.borderTopColor,
            thumbBg: bs.backgroundColor
          }
        })

      const offColors = await readSwitchColors()
      if (
        offColors === null ||
        offColors.checked !== "false" ||
        offColors.thumbBg === offColors.trackBg
      ) {
        throw new Error(
          `Expected forced-colors (${scheme}) OFF switch thumb to contrast against track, got ${JSON.stringify(offColors)}`
        )
      }
      if (shotsDir.length > 0 && scheme === "light") {
        await forcedStatePage.screenshot({
          path: join(shotsDir, "forced-light-switch-off.png")
        })
      }

      await forcedStatePage
        .locator('[data-testid="plant-defect-switch"]')
        .click()
      await forcedStatePage
        .locator('[data-testid="a11y-panel"][data-a11y-state="failed"]')
        .waitFor({ state: "visible", timeout: 15000 })

      const onColors = await readSwitchColors()
      if (
        onColors === null ||
        onColors.checked !== "true" ||
        onColors.thumbBg === onColors.trackBg ||
        onColors.trackBg === offColors.trackBg
      ) {
        throw new Error(
          `Expected forced-colors (${scheme}) ON switch thumb/track to contrast and differ from OFF state: off=${JSON.stringify(offColors)} on=${JSON.stringify(onColors)}`
        )
      }
      if (shotsDir.length > 0) {
        await forcedStatePage.screenshot({
          path: join(shotsDir, `forced-${scheme}-switch-on.png`)
        })
      }

      // #34 + PR #48 B2 forced-colors check on #section-nav: active link differs visually from inactive links,
      // AND focusing the current link draws a >= 3:1 contrast 2px solid HighlightText inset outline against its Highlight fill.
      await forcedStatePage.locator('[data-testid="copy-agent-prompt"]').focus()
      await forcedStatePage.keyboard.press("Tab")
      const forcedCurrentFocus = await forcedStatePage.evaluate(() => {
        const current = document.querySelector<HTMLElement>(
          '#section-nav a[aria-current="location"]'
        )
        const other = document.querySelector<HTMLElement>(
          '#section-nav a[href="#section-overlays"]'
        )
        if (current === null || other === null) return null
        const canvas = document.createElement("canvas")
        canvas.width = 1
        canvas.height = 1
        const ctx = canvas.getContext("2d")
        if (ctx === null) return null
        const lum = (color: string) => {
          ctx.clearRect(0, 0, 1, 1)
          ctx.fillStyle = color
          ctx.fillRect(0, 0, 1, 1)
          const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data
          const lin = (c: number) => {
            const s = c / 255
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
          }
          return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
        }
        const ratio = (c1: string, c2: string) => {
          const l1 = lum(c1)
          const l2 = lum(c2)
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
        }
        const cs = getComputedStyle(current)
        const os = getComputedStyle(other)
        return {
          focusedIsCurrent: document.activeElement === current,
          currentBg: cs.backgroundColor,
          currentColor: cs.color,
          currentOutlineStyle: cs.outlineStyle,
          currentOutlineWidth: cs.outlineWidth,
          currentOutlineColor: cs.outlineColor,
          currentFocusRatio: ratio(cs.outlineColor, cs.backgroundColor),
          otherBg: os.backgroundColor,
          otherColor: os.color
        }
      })
      if (
        forcedCurrentFocus === null ||
        !forcedCurrentFocus.focusedIsCurrent ||
        forcedCurrentFocus.currentBg === forcedCurrentFocus.otherBg ||
        forcedCurrentFocus.currentColor === forcedCurrentFocus.otherColor ||
        forcedCurrentFocus.currentOutlineStyle !== "solid" ||
        forcedCurrentFocus.currentOutlineWidth !== "2px" ||
        forcedCurrentFocus.currentFocusRatio < 3
      ) {
        throw new Error(
          `Expected forced-colors (${scheme}) focused current #section-nav link to have >= 3:1 2px solid outline contrast, got ${JSON.stringify(forcedCurrentFocus)}`
        )
      }
      if (shotsDir.length > 0) {
        await forcedStatePage.screenshot({
          path: join(shotsDir, `forced-${scheme}-nav-current-focus.png`)
        })
      }

      // Inactive link keeps distinct 2px solid Highlight outline on Tab
      await forcedStatePage.keyboard.press("Tab")
      const forcedInactiveFocus = await forcedStatePage.evaluate(() => {
        const active = document.activeElement
        if (!(active instanceof HTMLElement)) return null
        const s = getComputedStyle(active)
        return {
          href: active.getAttribute("href") ?? "",
          outlineStyle: s.outlineStyle,
          outlineWidth: s.outlineWidth,
          outlineColor: s.outlineColor
        }
      })
      if (
        forcedInactiveFocus === null ||
        forcedInactiveFocus.href !== "#section-forms" ||
        forcedInactiveFocus.outlineStyle !== "solid" ||
        forcedInactiveFocus.outlineWidth !== "2px" ||
        forcedInactiveFocus.outlineColor ===
          forcedCurrentFocus.currentOutlineColor
      ) {
        throw new Error(
          `Expected forced-colors (${scheme}) inactive #section-nav link to keep distinct 2px solid Highlight outline, got ${JSON.stringify(forcedInactiveFocus)}`
        )
      }

      await forcedStateCtx.close()
    }

    await forcedDesktopCtx.close()
  }

  if (errors.length > 0) {
    throw new Error(`Browser errors:\n${errors.join("\n")}`)
  }

  console.log(
    `PLAYGROUND_SMOKE_OK engine=${values.engine} defaultBg="${defaultBg}" switchedBg="${switchedBg}" reloadMatch=true overflow390=0`
  )
} finally {
  await browser.close()
  await server.stop()
}
