import { expect, it } from "@effect/vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { Effect, Layer } from "effect"
import type { HtmlHead } from "effect/ui/html"
import { HtmlPlay, TestMediaQueries } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { shadcnTheme } from "effect-ui-extra/presets"
import { A11yAuditRunner } from "../src/a11yTypes.ts"
import { App } from "../src/App.ts"
import { codeOf, DEFAULT_SPEC, readCode } from "../src/theme.ts"

const TestLayer = Layer.mergeAll(TestHost.layer(), TestMediaQueries.layer)
const props = { spec: DEFAULT_SPEC, mode: "light", notice: null } as const

it.effect.each([
  { rules: ["r"], announced: "found 1 violation: r." },
  { rules: ["r", "s"], announced: "found 2 violations: r, s." }
])("announces that the live checks $announced", ({ rules, announced }) =>
  Effect.gen(function* () {
    const play = yield* HtmlPlay.make(App, props).pipe(
      Effect.provideService(A11yAuditRunner, () =>
        Effect.succeed({
          results: [
            {
              id: "input",
              label: "Input",
              pattern: null,
              apgNote: null,
              apgCount: rules.length,
              namesCount: 0,
              markupCount: 0,
              violations: rules.map((rule) => ({
                check: "apg" as const,
                rule,
                message: rule
              }))
            }
          ],
          totalViolations: rules.length,
          durationMs: 1
        })
      )
    )
    yield* play.click(Locator.testId("audit-tab-a11y"))
    yield* TestHost.settle
    const status = Locator.get(
      play.root.container,
      Locator.testId("desktop-a11y-status")
    )
    expect(Locator.textOf(status)).toContain(announced)
  }).pipe(Effect.provide(TestLayer))
)

it.each([
  ["a".repeat(31) + "😀", "a".repeat(31) + "😀"],
  ["a".repeat(31) + "😀z", "a".repeat(31) + "😀…"]
])("quotes the invalid preset code %s as %s", (code, quoted) => {
  expect(readCode(code).notice).toContain(`"${quoted}"`)
})

it.effect("gives the browser bar the background of the shown preset", () =>
  Effect.gen(function* () {
    const play = yield* HtmlPlay.make(App, props)
    const themeColors = () =>
      play.root
        .head<HtmlHead.HtmlHead>()
        .meta.filter((meta) => meta.name === "theme-color")
        .map((meta) => meta.content)
    const theme = shadcnTheme(codeOf(DEFAULT_SPEC))
    expect(themeColors()).toEqual([theme.light.background])
    yield* play.click(
      Locator.and(Locator.tag("button"), Locator.text("dark", { exact: true }))
    )
    expect(themeColors()).toEqual([theme.dark.background])

    // A static tag in the page would win over the one that App sets.
    const page = readFileSync(
      resolve(import.meta.dirname, "../index.html"),
      "utf8"
    )
    expect(page).not.toContain('name="theme-color"')
  }).pipe(Effect.provide(TestLayer))
)

it.effect("keeps every choice that is made before the next render", () =>
  Effect.gen(function* () {
    const play = yield* HtmlPlay.make(App, props)
    const button = (text: string) =>
      Locator.get(
        play.root.container,
        Locator.and(Locator.tag("button"), Locator.text(text, { exact: true }))
      )
    for (const choice of ["sera", "stone", "emerald", "lg", "dark"]) {
      Locator.fire(button(choice), "click")
    }
    yield* TestHost.settle
    expect(play.root.model()).toMatchObject({
      spec: {
        style: "sera",
        baseColor: "stone",
        accent: "emerald",
        radius: "lg"
      },
      mode: "dark"
    })
  }).pipe(Effect.provide(TestLayer))
)

it.effect("stops listening for history changes when the app closes", () =>
  Effect.gen(function* () {
    const live = new Set<string>()
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, "window")
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          value: {
            addEventListener: (type: string) => live.add(type),
            removeEventListener: (type: string) => live.delete(type)
          }
        })
        return previous
      }),
      (previous) =>
        Effect.sync(() => {
          if (previous === undefined)
            Reflect.deleteProperty(globalThis, "window")
          else Object.defineProperty(globalThis, "window", previous)
        })
    )
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* HtmlPlay.make(App, props)
        yield* TestHost.settle
        expect([...live].sort()).toEqual(["hashchange", "popstate"])
      })
    )
    expect([...live]).toEqual([])
  }).pipe(Effect.provide(TestLayer))
)
