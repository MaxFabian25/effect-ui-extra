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

  // Keyboard check & R3-1: on a fresh desktop page, Tab reaches #desktop-audit and End scrolls to final pair
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  await page.keyboard.press("Tab")
  const activeTag = await page.evaluate(() => document.activeElement?.tagName)
  if (activeTag !== "A" && activeTag !== "BUTTON") {
    throw new Error(
      `Expected Tab to focus skip link or button, got ${String(activeTag)}`
    )
  }
  let reachedDesktopAudit = false
  for (let i = 0; i < 100; i++) {
    await page.keyboard.press("Tab")
    const activeId = await page.evaluate(() => document.activeElement?.id ?? "")
    if (activeId === "desktop-audit") {
      reachedDesktopAudit = true
      break
    }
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

  // Live accessibility checks (#33): lazy-loaded on panel open, 0 violations across all 13 badges,
  // planted defect flags keyboard-arrow-down within one interaction, toggling off restores 0 violations.
  const EXPECTED_BADGE_IDS = [
    "button",
    "input",
    "checkbox",
    "switch",
    "radio-group",
    "tabs",
    "select",
    "combobox",
    "slider",
    "dialog",
    "dropdown-menu",
    "menubar",
    "toast"
  ] as const

  const jsBeforeA11yOpen = allJsRequests.filter((p) => p.includes("a11yRunner"))
  if (jsBeforeA11yOpen.length > 0) {
    throw new Error(
      `Expected a11yRunner chunk to remain unloaded before opening Live a11y, got ${JSON.stringify(jsBeforeA11yOpen)}`
    )
  }

  await page.locator('[data-testid="audit-tab-a11y"]').click()
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })

  const lazyA11yRequests = allJsRequests.filter((p) => p.includes("a11yRunner"))
  if (lazyA11yRequests.length === 0) {
    throw new Error(
      `Expected lazy a11yRunner JS request after opening Live a11y panel; saw ${JSON.stringify(allJsRequests)}`
    )
  }

  for (const id of EXPECTED_BADGE_IDS) {
    const badge = page.locator(`[data-testid="a11y-badge-${id}"]`)
    const violations = await badge.getAttribute("data-violations")
    const text = (await badge.textContent()) ?? ""
    if (violations !== "0" || !text.includes("0 violations")) {
      throw new Error(
        `Expected 0 violations on badge ${id}, got data-violations=${String(violations)} text="${text}"`
      )
    }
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
      `Desktop overflowed horizontally by ${overflowDesktopA11y}px with Live a11y open`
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

  // Toggle "Plant a defect" back off -> restores 0 violations on all 13 badges
  await page.locator('[data-testid="plant-defect-switch"]').click()
  await page
    .locator('[data-testid="a11y-panel"][data-a11y-state="passed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  if (
    (await page.locator('[data-planted-defect="radio-group"]').count()) !== 0
  ) {
    throw new Error("Expected BrokenRadioGroup to unmount after toggling off")
  }
  for (const id of EXPECTED_BADGE_IDS) {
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

  // Phone Live a11y tab: runs live checks, plants defect, restores clean, 0 overflow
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
      `390px phone overflowed by ${overflowPhoneA11y}px with Live a11y open`
    )
  }
  if (shotsDir.length > 0) {
    await phone.screenshot({
      path: join(shotsDir, "playground-390-light-a11y.png")
    })
  }
  await phone.locator('[data-testid="mobile-plant-defect-switch"]').click()
  await phone
    .locator('[data-testid="mobile-a11y-panel"][data-a11y-state="failed"]')
    .waitFor({ state: "visible", timeout: 15000 })
  const phoneFailedText =
    (await phone.locator('[data-testid="mobile-a11y-panel"]').textContent()) ??
    ""
  if (!phoneFailedText.includes("keyboard-arrow-down")) {
    throw new Error(
      `Expected phone a11y panel to name keyboard-arrow-down, got "${phoneFailedText}"`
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
