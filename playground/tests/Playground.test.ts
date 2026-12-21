import { describe, expect, it } from "@effect/vitest"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Deferred, Effect, Layer, Predicate, Schema } from "effect"
import { HtmlServer } from "effect/ui/html"
import type { HtmlHead } from "effect/ui/html"
import { HtmlPlay, TestMediaQueries } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  A11yFocus,
  checkAccessibleNames,
  checkMarkup
} from "effect-ui-extra/a11y"
import { checkServer } from "effect-ui-extra/page"
import {
  formatAgentPrompt,
  generateShadcnCss,
  shadcnContrastPairs,
  shadcnTheme
} from "effect-ui-extra/presets"
import { GlobalWindow } from "happy-dom"
import { auditSpecimen, runLiveA11yAudit } from "../src/a11yRunner.ts"
import { A11yAuditRunner } from "../src/a11yTypes.ts"
import type { A11yReport } from "../src/a11yTypes.ts"
import { App, ClipboardWriter, readUrlState } from "../src/App.ts"
import {
  AUDITED_SPECIMEN_IDS,
  GALLERY_SECTIONS,
  GALLERY_SPECIMENS,
  InputSpecimen,
  readSectionHash
} from "../src/specimens.ts"
import {
  auditFor,
  codeOf,
  DEFAULT_SPEC,
  readCode,
  readMode,
  STYLES
} from "../src/theme.ts"

const ROOT = resolve(import.meta.dirname, "..")
const DIST_HTML = resolve(ROOT, "dist/index.html")

const TestLayer = Layer.mergeAll(
  TestHost.layer(),
  A11yFocus.layer,
  TestMediaQueries.layer
)

class MissingElementError extends Schema.TaggedError<
  MissingElementError,
  { readonly brand: unique symbol }
>()("MissingElementError", { message: Schema.String }) {}

const requireElement = (
  node: TestHost.TestElement | undefined,
  message: string
): Effect.Effect<TestHost.TestElement, MissingElementError> =>
  node !== undefined
    ? Effect.succeed(node)
    : Effect.fail(new MissingElementError({ message }))

const findByTag = (
  node: TestHost.TestElement,
  tag: string
): TestHost.TestElement | undefined => {
  if (node.tag === tag) return node
  for (const child of node.children) {
    if (Predicate.isTagged(child, "Element")) {
      const found = findByTag(child, tag)
      if (found !== undefined) return found
    }
  }
  return undefined
}

const findByAttr = (
  node: TestHost.TestElement,
  attr: string,
  value?: string
): TestHost.TestElement | undefined => {
  const actual = node.attrs[attr]
  if (actual !== undefined && (value === undefined || actual === value)) {
    return node
  }
  for (const child of node.children) {
    if (Predicate.isTagged(child, "Element")) {
      const found = findByAttr(child, attr, value)
      if (found !== undefined) return found
    }
  }
  return undefined
}

const textContent = (node: TestHost.TestElement): string =>
  node.children
    .map((child) =>
      Predicate.isTagged(child, "Text") ? child.text : textContent(child)
    )
    .join("")

describe("preset playground", () => {
  it.effect(
    "picks each of the 8 styles in light and dark via HtmlPlay, updates CSS variables, and reports 0 contrast failures",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null
        })

        const seenCss = new Set<string>()

        for (const mode of ["light", "dark"] as const) {
          yield* play.click(
            Locator.and(
              Locator.tag("button"),
              Locator.text(mode, { exact: true })
            )
          )
          for (const style of STYLES) {
            yield* play.click(
              Locator.and(
                Locator.tag("button"),
                Locator.text(style, { exact: true })
              )
            )
            const head = play.root.head<HtmlHead.HtmlHead>()
            if (mode === "dark") {
              expect(head.html.class).toContain("dark")
            } else {
              expect(head.html.class).not.toContain("dark")
            }

            const expectedCode = codeOf({ ...DEFAULT_SPEC, style })
            const expectedTheme = shadcnTheme(expectedCode)
            const styleEl = findByTag(play.root.container, "style")
            expect(styleEl).toBeDefined()
            expect(styleEl?.attrs["data-preset"]).toBe(expectedCode)
            const css = styleEl !== undefined ? textContent(styleEl) : ""
            expect(css).toBe(generateShadcnCss(expectedCode))
            expect(css).toContain(expectedTheme[mode].primary)
            if (mode === "light") seenCss.add(css)

            const auditFailures = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "audit-failures"),
              "Expected audit-failures element"
            )
            expect(auditFailures.attrs["data-failures"]).toBe("0")

            const pill = findByAttr(
              play.root.container,
              "data-testid",
              "audit-pill"
            )
            expect(pill?.attrs["data-failures"]).toBe("0")

            const expectedPairs = shadcnContrastPairs(expectedTheme[mode], {
              dark: mode === "dark"
            })
            expect(textContent(auditFailures)).toContain(
              `0 of ${expectedPairs.length} pairs fail`
            )
          }
        }

        // All 8 styles emit distinct variable sheets.
        expect(seenCss.size).toBe(STYLES.length)
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "falls back to the default style for blank, invalid, or long URL codes and shows a bounded dismissible notice",
    () =>
      Effect.gen(function* () {
        expect(readCode(null)).toEqual({ spec: DEFAULT_SPEC, notice: null })

        const blank = readCode("")
        expect(blank.spec).toEqual(DEFAULT_SPEC)
        expect(blank.notice).toContain("Empty preset code")
        expect(blank.notice).toContain(codeOf(DEFAULT_SPEC))

        const spaces = readCode("   ")
        expect(spaces.spec).toEqual(DEFAULT_SPEC)
        expect(spaces.notice).toContain("Empty preset code")

        const longRaw = "x".repeat(150)
        const longDecoded = readCode(longRaw)
        expect(longDecoded.spec).toEqual(DEFAULT_SPEC)
        expect(longDecoded.notice).toContain("…")
        expect(longDecoded.notice?.length ?? 0).toBeLessThanOrEqual(120)

        const decoded = readCode("v9-bogus-code")
        expect(decoded.spec).toEqual(DEFAULT_SPEC)
        expect(decoded.notice).toContain("v9-bogus-code")
        expect(decoded.notice).toContain(codeOf(DEFAULT_SPEC))
        expect(readMode("dark")).toBe("dark")
        expect(readMode("anything-else")).toBe("light")

        const play = yield* HtmlPlay.make(App, {
          spec: decoded.spec,
          mode: "light",
          notice: decoded.notice
        })
        const styleEl = findByTag(play.root.container, "style")
        expect(styleEl?.attrs["data-preset"]).toBe(codeOf(DEFAULT_SPEC))

        const noticeEl = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "url-notice"),
          "Expected url-notice element"
        )
        expect(noticeEl.attrs["role"]).toBe("status")
        expect(textContent(noticeEl)).toContain("v9-bogus-code")

        yield* play.click(Locator.attr("aria-label", "Dismiss notice"))
        expect(
          findByAttr(play.root.container, "data-testid", "url-notice")
        ).toBeUndefined()
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "opens and closes the phone Contrast pill drawer with full WCAG ratio, threshold, and APCA rows",
    () =>
      Effect.gen(function* () {
        const expectedAudit = auditFor(DEFAULT_SPEC, "light")
        expect(expectedAudit.failures).toBe(0)
        expect(expectedAudit.rows.length).toBeGreaterThan(25)

        const play = yield* HtmlPlay.make(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null
        })

        expect(
          findByAttr(play.root.container, "id", "mobile-audit-drawer")
        ).toBeUndefined()

        yield* play.click(Locator.testId("audit-pill"))
        const drawer = yield* requireElement(
          findByAttr(play.root.container, "id", "mobile-audit-drawer"),
          "Expected mobile-audit-drawer element"
        )
        expect(drawer.attrs["role"]).toBe("dialog")
        const scrollRegion = findByAttr(drawer, "id", "mobile-audit-list")
        expect(scrollRegion).toBeDefined()
        expect(scrollRegion?.attrs["role"]).toBe("region")
        expect(scrollRegion?.attrs["aria-label"]).toBe("Contrast audit pairs")
        expect(scrollRegion?.attrs["tabindex"]).toBe("0")
        expect(scrollRegion?.attrs["autofocus"]).toBe("")

        const drawerText = textContent(drawer)
        expect(drawerText).toContain("needs 4.5:1")
        expect(drawerText).toContain("APCA Lc")
        expect(drawerText).toContain("foreground on background")

        yield* checkAccessibleNames(play)

        // #33 I1: switching to Accessibility, closing via "Close audit", and clicking
        // the numbered Contrast pill always reopens on Contrast.
        yield* play.click(Locator.testId("mobile-audit-tab-a11y"))
        expect(
          findByAttr(play.root.container, "id", "mobile-audit-list")?.attrs[
            "aria-label"
          ]
        ).toBe("Live accessibility check results")
        yield* play.click(
          Locator.inside(
            Locator.attr("id", "mobile-audit-drawer"),
            Locator.attr("aria-label", "Close audit")
          )
        )
        expect(
          findByAttr(play.root.container, "id", "mobile-audit-drawer")
        ).toBeUndefined()

        yield* play.click(Locator.testId("audit-pill"))
        expect(
          findByAttr(
            play.root.container,
            "data-testid",
            "mobile-audit-tab-contrast"
          )?.attrs["aria-pressed"]
        ).toBe("true")
        expect(
          findByAttr(play.root.container, "id", "mobile-audit-list")?.attrs[
            "aria-label"
          ]
        ).toBe("Contrast audit pairs")
        yield* play.click(
          Locator.inside(
            Locator.attr("id", "mobile-audit-drawer"),
            Locator.attr("aria-label", "Close audit")
          )
        )
        expect(
          findByAttr(play.root.container, "id", "mobile-audit-drawer")
        ).toBeUndefined()

        const desktopAudit = findByAttr(
          play.root.container,
          "id",
          "desktop-audit"
        )
        expect(desktopAudit).toBeDefined()
        expect(desktopAudit?.attrs["tabindex"]).toBe("0")
        expect(desktopAudit?.attrs["aria-label"]).toBe("Contrast audit")
        expect(desktopAudit?.attrs["data-final-focus"]).toBe(
          "mobile-audit-drawer"
        )

        // #33 I1: desktop rail aria-label stays synced with active Contrast vs Accessibility tab
        yield* play.click(Locator.testId("audit-tab-a11y"))
        expect(
          findByAttr(play.root.container, "id", "desktop-audit")?.attrs[
            "aria-label"
          ]
        ).toBe("Live accessibility checks")
        yield* play.click(Locator.testId("audit-tab-contrast"))
        expect(
          findByAttr(play.root.container, "id", "desktop-audit")?.attrs[
            "aria-label"
          ]
        ).toBe("Contrast audit")

        // Re-open on phone and verify crossing into desktop (64rem) closes the sheet (R2-2 / R3-2)
        yield* play.click(Locator.testId("audit-pill"))
        expect(
          findByAttr(play.root.container, "id", "mobile-audit-drawer")
        ).toBeDefined()
        yield* TestMediaQueries.set("(min-width: 64rem)", true)
        yield* TestHost.settle
        expect(
          findByAttr(play.root.container, "id", "mobile-audit-drawer")
        ).toBeUndefined()
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "drives the live accessibility panel through idle, running, passed, and failed states with HtmlPlay (covering B1, B2, B3, B5)",
    () =>
      Effect.gen(function* () {
        const cleanReport = yield* runLiveA11yAudit({ plantedDefect: false })
        const brokenReport = yield* runLiveA11yAudit({ plantedDefect: true })

        // B1: one registry drives all 14 audited specimens (including card and shown toast)
        expect(cleanReport.results.map((row) => row.id)).toEqual([
          ...AUDITED_SPECIMEN_IDS
        ])
        expect(cleanReport.results.length).toBe(14)
        expect(cleanReport.results.some((row) => row.id === "card")).toBe(true)
        expect(cleanReport.results.some((row) => row.id === "toast")).toBe(true)
        expect(cleanReport.totalViolations).toBe(0)
        expect(brokenReport.totalViolations).toBeGreaterThan(0)
        const brokenRadio = brokenReport.results.find(
          (row) => row.id === "radio-group"
        )
        expect(brokenRadio?.violations.map((v) => v.rule)).toContain(
          "keyboard-arrow-down"
        )

        let currentGate = yield* Deferred.make<A11yReport, string>()
        const requestedOptions: Array<boolean> = []
        const runnerLayer = Layer.succeed(A11yAuditRunner, (options) => {
          requestedOptions.push(options.plantedDefect)
          return Deferred.await(currentGate)
        })

        const play = yield* HtmlPlay.make(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null
        }).pipe(Effect.provide(runnerLayer))

        // Every figure in GALLERY_SPECIMENS mounts in the gallery
        for (const meta of GALLERY_SPECIMENS) {
          expect(
            findByAttr(play.root.container, "data-specimen-id", meta.id)
          ).toBeDefined()
        }

        // B3: trigger Copy code first; its status must not mask subsequent audit announcements
        yield* play.click(
          Locator.and(
            Locator.tag("button"),
            Locator.text("Copy code", { exact: true })
          )
        )
        const copyStatus = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "copy-status"),
          "Expected copy-status live region"
        )
        expect(textContent(copyStatus).length).toBeGreaterThan(0)

        // 1. idle: Contrast tab active by default; a11y panel has not run yet
        const desktopAudit = findByAttr(
          play.root.container,
          "id",
          "desktop-audit"
        )
        expect(desktopAudit?.attrs["data-a11y-state"]).toBe("idle")
        expect(
          findByAttr(
            play.root.container,
            "data-testid",
            "a11y-badge-radio-group"
          )
        ).toBeUndefined()

        // 2. running: opening Accessibility kicks off the lazy audit
        yield* play.click(Locator.testId("audit-tab-a11y"))
        expect(requestedOptions).toEqual([false])
        const runningPanel = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "a11y-panel"),
          "Expected a11y-panel element in running state"
        )
        expect(runningPanel.attrs["data-a11y-state"]).toBe("running")
        expect(textContent(runningPanel)).toContain("Running live checks…")

        // B2: Re-run button stays focusable (no native disabled attr) and ignores duplicate clicks while running
        const runningRerun = findByAttr(
          play.root.container,
          "data-testid",
          "a11y-rerun"
        )
        expect(runningRerun?.attrs["disabled"]).toBeUndefined()
        expect(runningRerun?.attrs["aria-disabled"]).toBe("true")
        expect(runningRerun?.attrs["aria-busy"]).toBe("true")
        yield* play.click(Locator.testId("a11y-rerun"))
        expect(requestedOptions).toEqual([false])

        const checkingBadge = yield* requireElement(
          findByAttr(
            play.root.container,
            "data-testid",
            "a11y-badge-radio-group"
          ),
          "Expected a11y-badge-radio-group while running"
        )
        expect(textContent(checkingBadge)).toContain("Checking…")

        // 3. passed: resolving the clean audit shows 0 violations on all 14 badges and updates desktop-a11y-status
        yield* Deferred.succeed(currentGate, cleanReport)
        yield* TestHost.settle
        const passedPanel = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "a11y-panel"),
          "Expected a11y-panel element in passed state"
        )
        expect(passedPanel.attrs["data-a11y-state"]).toBe("passed")
        expect(textContent(passedPanel)).toContain(
          "0 violations (14 components)"
        )
        const passedStatus = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "desktop-a11y-status"),
          "Expected desktop-a11y-status live region"
        )
        expect(textContent(passedStatus)).toContain(
          "0 violations across 14 components"
        )
        for (const row of cleanReport.results) {
          const badge = yield* requireElement(
            findByAttr(
              play.root.container,
              "data-testid",
              `a11y-badge-${row.id}`
            ),
            `Missing gallery badge for ${row.id}`
          )
          expect(badge.attrs["data-violations"]).toBe("0")
          expect(textContent(badge)).toContain("0 violations")
        }
        const menubarRow = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "a11y-row-menubar"),
          "Expected a11y-row-menubar"
        )
        expect(textContent(menubarRow)).toContain("roving-tabindex-count")
        expect(textContent(menubarRow)).toContain("menubar-arrow-forward")

        yield* checkAccessibleNames(play)

        // Re-run while clean passes plantedDefect: false explicitly (#33 I2)
        currentGate = yield* Deferred.make<A11yReport, string>()
        yield* play.click(Locator.testId("a11y-rerun"))
        expect(requestedOptions).toEqual([false, false])
        yield* Deferred.succeed(currentGate, cleanReport)
        yield* TestHost.settle

        // 4. failed: flipping "Plant a defect" on swaps Radio group and flags keyboard-arrow-down
        currentGate = yield* Deferred.make<A11yReport, string>()
        yield* play.click(Locator.testId("plant-defect-switch"))
        expect(requestedOptions).toEqual([false, false, true])
        expect(
          findByAttr(play.root.container, "data-testid", "a11y-panel")?.attrs[
            "data-a11y-state"
          ]
        ).toBe("running")
        expect(
          findByAttr(play.root.container, "data-planted-defect", "radio-group")
        ).toBeDefined()

        yield* Deferred.succeed(currentGate, brokenReport)
        yield* TestHost.settle
        const failedPanel = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "a11y-panel"),
          "Expected a11y-panel element in failed state"
        )
        expect(failedPanel.attrs["data-a11y-state"]).toBe("failed")
        expect(textContent(failedPanel)).toContain("keyboard-arrow-down")

        // B3: audit status region announces failure even after Copy code
        const failedStatus = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "desktop-a11y-status"),
          "Expected desktop-a11y-status live region"
        )
        expect(textContent(failedStatus)).toContain("keyboard-arrow-down")

        // B5: failing component row is sorted first in the results list
        const orderedList = findByTag(failedPanel, "ol")
        const firstRow = orderedList?.children.find((child) =>
          Predicate.isTagged(child, "Element")
        )
        expect(firstRow?.attrs["data-testid"]).toBe("a11y-row-radio-group")

        const failedRadioBadge = yield* requireElement(
          findByAttr(
            play.root.container,
            "data-testid",
            "a11y-badge-radio-group"
          ),
          "Expected a11y-badge-radio-group in failed state"
        )
        expect(failedRadioBadge.attrs["data-violations"]).toBe(
          String(brokenRadio?.violations.length)
        )
        expect(textContent(failedRadioBadge)).toContain("keyboard-arrow-down")

        // Re-run while planted passes plantedDefect: true explicitly (#33 I2)
        currentGate = yield* Deferred.make<A11yReport, string>()
        yield* play.click(Locator.testId("a11y-rerun"))
        expect(requestedOptions).toEqual([false, false, true, true])
        yield* Deferred.succeed(currentGate, brokenReport)
        yield* TestHost.settle

        // 5. restore clean: toggling "Plant a defect" back off restores 0 violations
        currentGate = yield* Deferred.make<A11yReport, string>()
        yield* play.click(Locator.testId("plant-defect-switch"))
        expect(requestedOptions).toEqual([false, false, true, true, false])
        yield* Deferred.succeed(currentGate, cleanReport)
        yield* TestHost.settle
        expect(
          findByAttr(play.root.container, "data-testid", "a11y-panel")?.attrs[
            "data-a11y-state"
          ]
        ).toBe("passed")
        expect(
          findByAttr(play.root.container, "data-planted-defect", "radio-group")
        ).toBeUndefined()
        expect(
          findByAttr(
            play.root.container,
            "data-testid",
            "a11y-badge-radio-group"
          )?.attrs["data-violations"]
        ).toBe("0")
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "propagates a label defect in the real shared InputSpecimen to the live Input badge (B1 / #33 I2)",
    () =>
      Effect.gen(function* () {
        const cleanInputResult = yield* auditSpecimen({
          id: "input",
          label: "Input",
          pattern: null,
          apgNote: null,
          mount: HtmlPlay.make(InputSpecimen, {})
        })
        expect(cleanInputResult.violations).toEqual([])

        const brokenInputResult = yield* auditSpecimen({
          id: "input",
          label: "Input",
          pattern: null,
          apgNote: null,
          mount: HtmlPlay.make(InputSpecimen, { labelFor: "missing-target" })
        })
        const rules = brokenInputResult.violations.map((v) => v.rule)
        expect(rules).toContain("broken-label-for")

        const reportWithBrokenInput: A11yReport = {
          results: [brokenInputResult],
          totalViolations: brokenInputResult.violations.length,
          durationMs: 1
        }

        const play = yield* HtmlPlay.make(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null
        }).pipe(
          Effect.provideService(A11yAuditRunner, () =>
            Effect.succeed(reportWithBrokenInput)
          )
        )
        yield* play.click(Locator.testId("audit-tab-a11y"))
        const inputBadge = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "a11y-badge-input"),
          "Expected a11y-badge-input"
        )
        expect(inputBadge.attrs["data-violations"]).toBe(
          String(brokenInputResult.violations.length)
        )
        expect(textContent(inputBadge)).toContain("broken-label-for")
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "renders gapless fluid-hover section navigation with highlight last child and updates aria-current (#34)",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null
        })

        const nav = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav"
        )
        expect(nav.attrs["data-fluid-hover"]).toBe("")
        expect(nav.attrs["aria-label"]).toBe("Component sections")

        const navElements = nav.children.filter((child) =>
          Predicate.isTagged(child, "Element")
        )
        expect(navElements.length).toBe(GALLERY_SECTIONS.length + 1)

        // Highlight span MUST be the container's last child per #20 contract
        const lastChild = navElements.at(-1)
        expect(lastChild?.tag).toBe("span")
        expect(lastChild?.attrs["data-fluid-hover-highlight"]).toBe("")
        expect(lastChild?.attrs["aria-hidden"]).toBe("true")

        // Each nav link points to a matching gallery section; Basics starts active
        for (const section of GALLERY_SECTIONS) {
          const link = findByAttr(nav, "href", `#section-${section.id}`)
          expect(link).toBeDefined()
          if (section.id === "basics") {
            expect(link?.attrs["aria-current"]).toBe("location")
          } else {
            expect(link?.attrs["aria-current"]).toBeUndefined()
          }
          expect(
            findByAttr(play.root.container, "id", `section-${section.id}`)
          ).toBeDefined()
        }

        // Clicking Overlays updates aria-current="location"
        yield* play.click(
          Locator.and(
            Locator.tag("a"),
            Locator.attr("href", "#section-overlays")
          )
        )
        const updatedNav = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav"
        )
        expect(
          findByAttr(updatedNav, "href", "#section-overlays")?.attrs[
            "aria-current"
          ]
        ).toBe("location")
        expect(
          findByAttr(updatedNav, "href", "#section-basics")?.attrs[
            "aria-current"
          ]
        ).toBeUndefined()

        yield* checkAccessibleNames(play)
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "copies exact formatAgentPrompt output for default and switched presets with visible confirmation and live announcement (#34)",
    () =>
      Effect.gen(function* () {
        const written: Array<string> = []
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, {
              spec: DEFAULT_SPEC,
              mode: "light",
              notice: null
            }).pipe(
              Effect.provideService(ClipboardWriter, (text) =>
                Effect.sync(() => {
                  written.push(text)
                })
              )
            )

            const defaultCode = codeOf(DEFAULT_SPEC)
            const expectedDefaultPrompt = formatAgentPrompt({
              preset: defaultCode
            })
            expect(expectedDefaultPrompt).toContain("bun add effect-ui-extra@")

            yield* play.click(Locator.testId("copy-agent-prompt"))
            expect(written).toEqual([expectedDefaultPrompt])

            const promptBtn = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-agent-prompt"
              ),
              "Expected copy-agent-prompt button"
            )
            expect(textContent(promptBtn)).toBe("Prompt copied")

            const confirmation = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              ),
              "Expected visible agent-prompt-confirmation"
            )
            expect(textContent(confirmation)).toContain(defaultCode)

            const copyStatus = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-status"),
              "Expected copy-status live region"
            )
            expect(copyStatus.attrs["role"]).toBe("status")
            expect(copyStatus.attrs["aria-live"]).toBe("polite")
            expect(textContent(copyStatus)).toContain(
              `Copied agent setup prompt for ${defaultCode} to clipboard.`
            )

            // Switch preset to sera + emerald: confirmation clears, next copy matches switched preset's formatter output
            yield* play.click(
              Locator.and(
                Locator.tag("button"),
                Locator.text("sera", { exact: true })
              )
            )
            yield* play.click(
              Locator.and(
                Locator.tag("button"),
                Locator.text("emerald", { exact: true })
              )
            )
            expect(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              )
            ).toBeUndefined()

            const switchedCode = codeOf({
              ...DEFAULT_SPEC,
              style: "sera",
              accent: "emerald"
            })
            const expectedSwitchedPrompt = formatAgentPrompt({
              preset: switchedCode
            })
            yield* play.click(Locator.testId("copy-agent-prompt"))
            expect(written).toEqual([
              expectedDefaultPrompt,
              expectedSwitchedPrompt
            ])

            const switchedConfirmation = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              ),
              "Expected confirmation after switched copy"
            )
            expect(textContent(switchedConfirmation)).toContain(switchedCode)

            const switchedStatus = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-status"),
              "Expected copy-status live region"
            )
            expect(textContent(switchedStatus)).toContain(switchedCode)

            // #34 I2: Copy code clears stale prompt confirmation and displays its own matching confirmation
            yield* play.click(Locator.testId("copy-code"))
            expect(written).toEqual([
              expectedDefaultPrompt,
              expectedSwitchedPrompt,
              switchedCode
            ])
            expect(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              )
            ).toBeUndefined()
            const codeConfirmation = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-code-confirmation"
              ),
              "Expected copy-code-confirmation after Copy code"
            )
            expect(textContent(codeConfirmation)).toContain(switchedCode)
            const copyCodeBtn = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-code"),
              "Expected copy-code button"
            )
            const copyPromptBtn = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-agent-prompt"
              ),
              "Expected copy-agent-prompt button"
            )
            expect(textContent(copyCodeBtn)).toBe("Code copied")
            expect(textContent(copyPromptBtn)).toBe("Copy agent prompt")

            yield* checkAccessibleNames(play)
          }).pipe(Effect.provide(TestLayer))
        )

        // Failure branch (#34 I2): rejected clipboard writes keep both buttons individually identifiable
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, {
              spec: DEFAULT_SPEC,
              mode: "light",
              notice: null
            }).pipe(
              Effect.provideService(ClipboardWriter, () =>
                Effect.fail("clipboard-denied")
              )
            )
            yield* play.click(Locator.testId("copy-agent-prompt"))
            const confirmation = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              ),
              "Expected failure confirmation"
            )
            expect(textContent(confirmation)).toContain(
              "Could not copy agent prompt to clipboard."
            )
            const promptAfterFail = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-agent-prompt"
              ),
              "Expected copy-agent-prompt button after prompt failure"
            )
            const codeAfterPromptFail = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-code"),
              "Expected copy-code button after prompt failure"
            )
            expect(textContent(promptAfterFail)).toBe("Retry agent prompt")
            expect(textContent(codeAfterPromptFail)).toBe("Copy code")

            const copyStatus = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-status"),
              "Expected copy-status live region"
            )
            expect(textContent(copyStatus)).toContain(
              "Could not copy agent setup prompt to clipboard."
            )

            // Failing Copy code next must NOT collapse both buttons to identical labels
            yield* play.click(Locator.testId("copy-code"))
            const codeAfterCodeFail = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-code"),
              "Expected copy-code button after code failure"
            )
            const promptAfterCodeFail = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-agent-prompt"
              ),
              "Expected copy-agent-prompt button after code failure"
            )
            expect(textContent(codeAfterCodeFail)).toBe("Retry copy code")
            expect(textContent(promptAfterCodeFail)).toBe("Copy agent prompt")
            expect(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              )
            ).toBeUndefined()
            const codeFailConfirm = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-code-confirmation"
              ),
              "Expected copy-code-confirmation on Copy code failure"
            )
            expect(textContent(codeFailConfirm)).toContain(
              "Could not copy preset code to clipboard."
            )
          }).pipe(Effect.provide(TestLayer))
        )
      })
  )

  it.effect(
    "discards stale clipboard completions after preset change or newer copy (PR #48 B1)",
    () =>
      Effect.gen(function* () {
        // (a) Held Vega write -> switch to Sera / Emerald -> resolve held write -> stays cleared
        yield* Effect.scoped(
          Effect.gen(function* () {
            const heldGate = yield* Deferred.make<void, string>()
            const written: Array<string> = []
            const play = yield* HtmlPlay.make(App, {
              spec: DEFAULT_SPEC,
              mode: "light",
              notice: null
            }).pipe(
              Effect.provideService(ClipboardWriter, (text) =>
                Effect.sync(() => {
                  written.push(text)
                }).pipe(Effect.andThen(Deferred.await(heldGate)))
              )
            )

            yield* play.click(Locator.testId("copy-agent-prompt"))
            expect(written).toEqual([
              formatAgentPrompt({ preset: codeOf(DEFAULT_SPEC) })
            ])

            // Switch preset while Vega write is still in flight
            yield* play.click(
              Locator.and(
                Locator.tag("button"),
                Locator.text("sera", { exact: true })
              )
            )
            yield* play.click(
              Locator.and(
                Locator.tag("button"),
                Locator.text("emerald", { exact: true })
              )
            )

            // Release held Vega write: stale completion must be discarded
            yield* Deferred.succeed(heldGate, undefined)
            yield* TestHost.settle

            expect(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              )
            ).toBeUndefined()
            const promptBtn = yield* requireElement(
              findByAttr(
                play.root.container,
                "data-testid",
                "copy-agent-prompt"
              ),
              "Expected copy-agent-prompt button"
            )
            expect(textContent(promptBtn)).toBe("Copy agent prompt")
            const copyStatus = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-status"),
              "Expected copy-status live region"
            )
            expect(textContent(copyStatus)).toBe("")
          }).pipe(Effect.provide(TestLayer))
        )

        // (b) Held first copy (prompt) -> start second copy (code) -> second resolves -> first resolves late and is discarded
        yield* Effect.scoped(
          Effect.gen(function* () {
            const firstGate = yield* Deferred.make<void, string>()
            const secondGate = yield* Deferred.make<void, string>()
            let calls = 0
            const play = yield* HtmlPlay.make(App, {
              spec: DEFAULT_SPEC,
              mode: "light",
              notice: null
            }).pipe(
              Effect.provideService(ClipboardWriter, () => {
                calls += 1
                return Deferred.await(calls === 1 ? firstGate : secondGate)
              })
            )

            yield* play.click(Locator.testId("copy-agent-prompt"))
            yield* play.click(
              Locator.and(
                Locator.tag("button"),
                Locator.text("Copy code", { exact: true })
              )
            )
            expect(calls).toBe(2)

            // Second request wins first
            yield* Deferred.succeed(secondGate, undefined)
            yield* TestHost.settle

            // Late completion of first request must NOT overwrite second result
            yield* Deferred.succeed(firstGate, undefined)
            yield* TestHost.settle

            expect(
              findByAttr(
                play.root.container,
                "data-testid",
                "agent-prompt-confirmation"
              )
            ).toBeUndefined()
            const copyStatus = yield* requireElement(
              findByAttr(play.root.container, "data-testid", "copy-status"),
              "Expected copy-status live region"
            )
            expect(textContent(copyStatus)).toBe(
              `Copied preset code ${codeOf(DEFAULT_SPEC)} to clipboard.`
            )
          }).pipe(Effect.provide(TestLayer))
        )
      })
  )

  it.effect(
    "initializes active section from validated URL fragment hash (PR #48 B3)",
    () =>
      Effect.gen(function* () {
        expect(readSectionHash("#section-basics")).toBe("basics")
        expect(readSectionHash("#section-forms")).toBe("forms")
        expect(readSectionHash("#section-selection")).toBe("selection")
        expect(readSectionHash("#section-overlays")).toBe("overlays")
        expect(readSectionHash("")).toBe("basics")
        expect(readSectionHash(null)).toBe("basics")
        expect(readSectionHash("#unknown-fragment")).toBe("basics")

        const play = yield* HtmlPlay.make(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null,
          section: readSectionHash("#section-forms")
        })
        const nav = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav"
        )
        expect(
          findByAttr(nav, "href", "#section-forms")?.attrs["aria-current"]
        ).toBe("location")
        expect(
          findByAttr(nav, "href", "#section-basics")?.attrs["aria-current"]
        ).toBeUndefined()
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "reconciles preset, mode, notice, section, and in-flight copy state on history navigation (PR #48 R2-1)",
    () =>
      Effect.gen(function* () {
        const seraSpec = {
          ...DEFAULT_SPEC,
          style: "sera",
          accent: "emerald"
        } as const
        const seraCode = codeOf(seraSpec)
        const vegaCode = codeOf(DEFAULT_SPEC)

        expect(
          readUrlState(`?preset=${seraCode}&mode=dark`, "#section-overlays")
        ).toEqual({
          spec: seraSpec,
          mode: "dark",
          notice: null,
          section: "overlays"
        })
        const invalidParsed = readUrlState(
          "?preset=v9-bogus&mode=light",
          "#section-selection"
        )
        expect(invalidParsed.spec).toEqual(DEFAULT_SPEC)
        expect(invalidParsed.mode).toBe("light")
        expect(invalidParsed.section).toBe("selection")
        expect(invalidParsed.notice).toContain("v9-bogus")

        const win = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const nextWin = new GlobalWindow({
              url: `http://localhost/?preset=${seraCode}&mode=dark#section-overlays`
            })
            const prevWindow = Object.getOwnPropertyDescriptor(
              globalThis,
              "window"
            )
            Object.defineProperty(globalThis, "window", {
              configurable: true,
              writable: true,
              value: nextWin
            })
            return { nextWin, prevWindow }
          }),
          ({ nextWin, prevWindow }) =>
            Effect.gen(function* () {
              if (prevWindow === undefined) {
                Reflect.deleteProperty(globalThis, "window")
              } else {
                Object.defineProperty(globalThis, "window", prevWindow)
              }
              yield* Effect.promise(() => nextWin.happyDOM.close())
            })
        ).pipe(Effect.map(({ nextWin }) => nextWin))

        const heldGate = yield* Deferred.make<void, string>()
        const written: Array<string> = []
        let holdFirst = true

        const play = yield* HtmlPlay.make(
          App,
          readUrlState(win.location.search, win.location.hash)
        ).pipe(
          Effect.provideService(ClipboardWriter, (text) =>
            Effect.sync(() => {
              written.push(text)
              const shouldHold = holdFirst
              holdFirst = false
              return shouldHold
            }).pipe(
              Effect.flatMap((shouldHold) =>
                shouldHold ? Deferred.await(heldGate) : Effect.void
              )
            )
          )
        )

        // Start a held copy while on Sera / Emerald dark #section-overlays
        yield* play.click(Locator.testId("copy-agent-prompt"))
        expect(written).toEqual([formatAgentPrompt({ preset: seraCode })])

        // Simulate browser Back to Vega light #section-forms while copy is in flight
        win.happyDOM.setURL(
          `http://localhost/?preset=${vegaCode}&mode=light#section-forms`
        )
        win.dispatchEvent(new win.Event("popstate"))
        yield* TestHost.settle

        const styleAfterBack = findByTag(play.root.container, "style")
        expect(styleAfterBack?.attrs["data-preset"]).toBe(vegaCode)
        expect(play.root.head<HtmlHead.HtmlHead>().html.class).not.toContain(
          "dark"
        )
        const navAfterBack = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav"
        )
        expect(
          findByAttr(navAfterBack, "href", "#section-forms")?.attrs[
            "aria-current"
          ]
        ).toBe("location")
        expect(
          findByAttr(navAfterBack, "href", "#section-overlays")?.attrs[
            "aria-current"
          ]
        ).toBeUndefined()

        // Resolving the held Sera copy after Back must be discarded
        yield* Deferred.succeed(heldGate, undefined)
        yield* TestHost.settle
        expect(
          findByAttr(
            play.root.container,
            "data-testid",
            "agent-prompt-confirmation"
          )
        ).toBeUndefined()
        const statusAfterStale = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "copy-status"),
          "Expected copy-status live region"
        )
        expect(textContent(statusAfterStale)).toBe("")

        // Clicking Copy agent prompt after Back copies the restored Vega preset
        yield* play.click(Locator.testId("copy-agent-prompt"))
        expect(written).toEqual([
          formatAgentPrompt({ preset: seraCode }),
          formatAgentPrompt({ preset: vegaCode })
        ])
        const vegaConfirm = yield* requireElement(
          findByAttr(
            play.root.container,
            "data-testid",
            "agent-prompt-confirmation"
          ),
          "Expected confirmation for restored Vega preset"
        )
        expect(textContent(vegaConfirm)).toContain(vegaCode)

        // Simulate browser Forward back to Sera / Emerald dark #section-overlays
        win.happyDOM.setURL(
          `http://localhost/?preset=${seraCode}&mode=dark#section-overlays`
        )
        win.dispatchEvent(new win.Event("popstate"))
        yield* TestHost.settle

        const styleAfterForward = findByTag(play.root.container, "style")
        expect(styleAfterForward?.attrs["data-preset"]).toBe(seraCode)
        expect(play.root.head<HtmlHead.HtmlHead>().html.class).toContain("dark")
        const navAfterForward = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav"
        )
        expect(
          findByAttr(navAfterForward, "href", "#section-overlays")?.attrs[
            "aria-current"
          ]
        ).toBe("location")
        // Copy confirmation from Vega must be cleared on Forward
        expect(
          findByAttr(
            play.root.container,
            "data-testid",
            "agent-prompt-confirmation"
          )
        ).toBeUndefined()

        // Clicking Copy agent prompt after Forward copies Sera / Emerald
        yield* play.click(Locator.testId("copy-agent-prompt"))
        expect(written).toEqual([
          formatAgentPrompt({ preset: seraCode }),
          formatAgentPrompt({ preset: vegaCode }),
          formatAgentPrompt({ preset: seraCode })
        ])

        // History hashchange to an invalid preset restores fallback + notice + section
        win.happyDOM.setURL(
          "http://localhost/?preset=v9-bogus&mode=light#section-selection"
        )
        win.dispatchEvent(new win.Event("hashchange"))
        yield* TestHost.settle

        const styleAfterInvalid = findByTag(play.root.container, "style")
        expect(styleAfterInvalid?.attrs["data-preset"]).toBe(vegaCode)
        const noticeEl = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "url-notice"),
          "Expected url-notice after invalid history URL"
        )
        expect(textContent(noticeEl)).toContain("v9-bogus")
        const navAfterInvalid = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav"
        )
        expect(
          findByAttr(navAfterInvalid, "href", "#section-selection")?.attrs[
            "aria-current"
          ]
        ).toBe("location")

        // #34 N1: dismissing the invalid-preset notice stays dismissed across section
        // changes with the same query string, yet restores when Back returns from a different preset.
        yield* play.click(Locator.attr("aria-label", "Dismiss notice"))
        expect(
          findByAttr(play.root.container, "data-testid", "url-notice")
        ).toBeUndefined()

        win.happyDOM.setURL(
          "http://localhost/?preset=v9-bogus&mode=light#section-overlays"
        )
        win.dispatchEvent(new win.Event("hashchange"))
        yield* TestHost.settle
        expect(
          findByAttr(play.root.container, "data-testid", "url-notice")
        ).toBeUndefined()
        const navAfterDismiss = yield* requireElement(
          findByAttr(play.root.container, "id", "section-nav"),
          "Expected #section-nav after dismiss"
        )
        expect(
          findByAttr(navAfterDismiss, "href", "#section-overlays")?.attrs[
            "aria-current"
          ]
        ).toBe("location")

        // Switching to a valid preset clears the dismissal memory; going Back to ?preset=v9-bogus restores notice
        yield* play.click(
          Locator.and(
            Locator.tag("button"),
            Locator.text("sera", { exact: true })
          )
        )
        win.happyDOM.setURL(
          "http://localhost/?preset=v9-bogus&mode=light#section-overlays"
        )
        win.dispatchEvent(new win.Event("popstate"))
        yield* TestHost.settle
        const restoredNotice = yield* requireElement(
          findByAttr(play.root.container, "data-testid", "url-notice"),
          "Expected url-notice to restore when Back returns from a different preset"
        )
        expect(textContent(restoredNotice)).toContain("v9-bogus")
      }).pipe(Effect.provide(TestLayer))
  )

  it.effect(
    "passes checkServer SSR purity in light, dark, and invalid-URL fallback states",
    () =>
      Effect.gen(function* () {
        yield* checkServer(App, {
          spec: DEFAULT_SPEC,
          mode: "light",
          notice: null
        })
        yield* checkServer(App, {
          spec: DEFAULT_SPEC,
          mode: "dark",
          notice: null
        })
        const fallback = readCode("bad-code")
        yield* checkServer(App, {
          spec: fallback.spec,
          mode: "light",
          notice: fallback.notice
        })
      })
  )

  it.effect(
    "passes checkMarkup and checkAccessibleNames on SSR HTML, mounted HtmlPlay, and prerendered dist/index.html",
    () =>
      Effect.gen(function* () {
        const rendered = yield* HtmlServer.renderToHtml(
          App,
          { spec: DEFAULT_SPEC, mode: "light", notice: null },
          { static: true }
        )
        expect(rendered.failures).toEqual([])
        yield* checkMarkup(rendered.html)

        // Verify mounted HtmlPlay accessible names
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, {
              spec: DEFAULT_SPEC,
              mode: "light",
              notice: null
            })
            yield* checkAccessibleNames(play)
          }).pipe(Effect.provide(TestLayer))
        )

        // Verify prerendered dist/index.html with both checkMarkup and checkAccessibleNames
        if (existsSync(DIST_HTML)) {
          const distHtml = readFileSync(DIST_HTML, "utf8")
          expect(distHtml).not.toContain("<!--ssr-outlet-->")
          expect(distHtml).toContain("Preset playground")
          expect(distHtml).toContain('data-preset="v1-vega-neutral-default-md"')
          yield* checkMarkup(distHtml)

          yield* Effect.scoped(
            Effect.gen(function* () {
              const win = yield* Effect.acquireRelease(
                Effect.sync(() => {
                  const nextWin = new GlobalWindow()
                  const prevDocument = Object.getOwnPropertyDescriptor(
                    globalThis,
                    "document"
                  )
                  Object.defineProperty(globalThis, "document", {
                    configurable: true,
                    writable: true,
                    value: nextWin.document
                  })
                  return { nextWin, prevDocument }
                }),
                ({ nextWin, prevDocument }) =>
                  Effect.gen(function* () {
                    if (prevDocument === undefined) {
                      Reflect.deleteProperty(globalThis, "document")
                    } else {
                      Object.defineProperty(
                        globalThis,
                        "document",
                        prevDocument
                      )
                    }
                    yield* Effect.promise(() => nextWin.happyDOM.close())
                  })
              ).pipe(Effect.map(({ nextWin }) => nextWin))

              win.document.write(distHtml)
              yield* checkAccessibleNames(globalThis.document.documentElement)
            })
          )
        }
      })
  )
})
