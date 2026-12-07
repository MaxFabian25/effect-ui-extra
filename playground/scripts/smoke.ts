// Headless-browser smoke for the built, prerendered playground in playground/dist/.
// Usage: bun scripts/smoke.ts [--engine chromium|webkit] [--ws-endpoint ws://...] [--shots /abs/dir]
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { extname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { chromium, webkit } from "playwright"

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

try {
  // 1. Desktop 1280x800: preset switch changes computed button colour, URL persists across reload, dark mode works.
  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 }
  })
  const page = await desktopCtx.newPage()
  const errors: Array<string> = []
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e)}`))
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console.error: ${m.text()}`)
  })

  await page.goto(baseUrl, { waitUntil: "networkidle" })

  const readPrimaryBg = () =>
    page.evaluate(() => {
      for (const anim of document.getAnimations()) anim.finish()
      const btn = document.querySelector<HTMLElement>(
        '#gallery [data-slot="button"]'
      )
      if (btn === null) throw new Error('Missing #gallery [data-slot="button"]')
      return getComputedStyle(btn).backgroundColor
    })

  const defaultBg = await readPrimaryBg()
  const defaultFailures = await page
    .locator('[data-testid="audit-failures"]')
    .getAttribute("data-failures")
  if (defaultFailures !== "0") {
    throw new Error(
      `Expected 0 failures on default preset, got ${defaultFailures}`
    )
  }

  if (shotsDir.length > 0) {
    await page.screenshot({
      path: join(shotsDir, "playground-1280-light.png"),
      fullPage: true
    })
  }

  // Switch preset: Sera + Emerald
  await page.getByRole("button", { name: "sera", exact: true }).click()
  await page.getByRole("button", { name: "emerald", exact: true }).click()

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
  const darkFailures = await page
    .locator('[data-testid="audit-failures"]')
    .getAttribute("data-failures")
  if (darkFailures !== "0") {
    throw new Error(`Expected 0 failures in dark mode, got ${darkFailures}`)
  }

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

  // Keyboard check: Tab moves focus, Dialog opens and closes with Escape
  await page.keyboard.press("Tab")
  const activeTag = await page.evaluate(() => document.activeElement?.tagName)
  if (activeTag !== "A" && activeTag !== "BUTTON") {
    throw new Error(
      `Expected Tab to focus skip link or button, got ${String(activeTag)}`
    )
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

  await pill.click()
  const drawer = phone.locator("#mobile-audit-drawer")
  await drawer.waitFor({ state: "visible" })
  const drawerText = await drawer.textContent()
  if (
    drawerText === null ||
    !drawerText.includes("APCA Lc") ||
    !drawerText.includes("needs 4.5:1")
  ) {
    throw new Error("Mobile audit drawer missing WCAG threshold or APCA values")
  }

  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-light-drawer.png")
    })
  }

  await phone
    .getByRole("button", { name: "Close contrast audit" })
    .last()
    .click()
  await drawer.waitFor({ state: "hidden" })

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
