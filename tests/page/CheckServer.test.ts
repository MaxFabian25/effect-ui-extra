import { Html } from "effect/ui/html"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Logger, Schema } from "effect"
import { auditServer, checkServer } from "../../src/page/index.js"
import { installHappyDom } from "./installHappyDom.js"

const CleanComponent = Html.component({
  name: "CleanComponent",
  props: Schema.Struct({ greeting: Schema.String }),
  model: Schema.String,
  message: Schema.Never
}).make({
  init: ($) => $.props.greeting,
  update: ($) => $.model,
  view: (h, model) => h.main(h.h1(model))
})

const ReadsWindow = Html.component({
  name: "ReadsWindow",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => (typeof window !== "undefined" ? "browser" : "server"),
  update: ($) => $.model,
  view: (h, model) => h.div(model)
})

const ReadsDocument = Html.component({
  name: "ReadsDocument",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => "ok",
  update: ($) => $.model,
  view: (h) => h.div(typeof document !== "undefined" ? "dom" : "ssr")
})

const ReadsLocalStorage = Html.component({
  name: "ReadsLocalStorage",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => (typeof localStorage !== "undefined" ? "ls" : "none"),
  update: ($) => $.model,
  view: (h, model) => h.div(model)
})

const ReadsDateNow = Html.component({
  name: "ReadsDateNow",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => String(Date.now()),
  update: ($) => $.model,
  view: (h, ts) => h.time(ts)
})

const ReadsMathRandom = Html.component({
  name: "ReadsMathRandom",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => "0",
  update: ($) => $.model,
  view: (h) => h.span(String(Math.random()))
})

const ReadsRandomUUID = Html.component({
  name: "ReadsRandomUUID",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => crypto.randomUUID(),
  update: ($) => $.model,
  view: (h, id) => h.div(id)
})

const ReadsNewDate = Html.component({
  name: "ReadsNewDate",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => String(new Date().getFullYear()),
  update: ($) => $.model,
  view: (h, year) => h.time(year)
})

const FormatsGivenDate = Html.component({
  name: "FormatsGivenDate",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => {
    const date = new Date(0)
    return date instanceof Date && date.constructor === Date
      ? date.toISOString()
      : "not a Date"
  },
  update: ($) => $.model,
  view: (h, iso) => h.time(iso)
})

// `Schema.Any` lets a value into the state that JSON can't hold.
const AnyState: Schema.Codec<unknown> = Schema.Any

const HoldsBigInt = Html.component({
  name: "HoldsBigInt",
  model: AnyState,
  message: Schema.Never
}).make({
  init: () => 1n,
  update: ($) => $.model,
  view: (h) => h.div("ok")
})

const fail = (where: string): never => {
  throw new Error(`boom in ${where}`)
}

const ThrowsInInit = Html.component({
  name: "ThrowsInInit",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => fail("init"),
  update: ($) => $.model,
  view: (h, model) => h.div(model)
})

const ThrowsInView = Html.component({
  name: "ThrowsInView",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => "ok",
  update: ($) => $.model,
  view: (h, model) => h.div(model === "ok" ? fail("view") : model)
})

const MultiImpure = Html.component({
  name: "MultiImpure",
  model: Schema.String,
  message: Schema.Never
}).make({
  init: () => `${typeof window}:${Date.now()}`,
  update: ($) => $.model,
  view: (h, model) => h.div(`${model}:${Math.random()}`)
})

describe("checkServer SSR purity guard (clean baseline + 6 planted SSR faults)", () => {
  it.live(
    "passes clean component and restores pre-existing happy-dom globals untouched",
    () =>
      Effect.gen(function* () {
        const win = yield* installHappyDom("window")
        const rendered = yield* checkServer(CleanComponent, {
          greeting: "Hello SSR"
        })
        expect(rendered.html).toContain("Hello SSR")
        // Global window is restored after checkServer finishes
        expect<unknown>(globalThis.window).toBe(win)
      })
  )

  it.effect(
    "catches each planted SSR impurity by its exact kind and symbol",
    () =>
      Effect.gen(function* () {
        const cases = [
          [ReadsWindow, "browser-global", "window"],
          [ReadsDocument, "browser-global", "document"],
          [ReadsLocalStorage, "browser-global", "localStorage"],
          [ReadsDateNow, "clock", "Date.now"],
          [ReadsNewDate, "clock", "new Date"],
          [ReadsMathRandom, "random", "Math.random"],
          [ReadsRandomUUID, "random", "crypto.randomUUID"]
        ] as const

        for (const [comp, expectedKind, expectedSymbol] of cases) {
          const { violations } = yield* auditServer(comp, {})
          expect(
            violations.some(
              (v) => v.kind === expectedKind && v.symbol === expectedSymbol
            )
          ).toBe(true)
        }
      })
  )

  it.effect(
    "collects all simultaneous SSR purity violations into one ServerPurityError",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(checkServer(MultiImpure, {}))
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const reason = exit.cause.reasons[0]
          expect(reason?._tag).toBe("Fail")
          if (reason?._tag === "Fail") {
            const symbols = reason.error.violations.map((v) => v.symbol)
            expect(symbols).toContain("window")
            expect(symbols).toContain("Date.now")
            expect(symbols).toContain("Math.random")
            expect(reason.error.violations.length).toBe(3)
            expect(reason.error.componentName).toBe("MultiImpure")
          }
        }
      })
  )

  it.effect("accepts a date made from a given time", () =>
    Effect.gen(function* () {
      const rendered = yield* checkServer(FormatsGivenDate, {})
      expect(rendered.html).toContain("1970-01-01T00:00:00.000Z")
    })
  )

  it.effect("fails for state that JSON can't hold", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(checkServer(HoldsBigInt, {}))
      expect(Exit.isFailure(exit)).toBe(true)
    })
  )

  it.effect.each([
    { component: ThrowsInInit, path: "/ThrowsInInit", where: "init" },
    { component: ThrowsInView, path: "/ThrowsInView", where: "view" }
  ])(
    "names what threw in $where, and not the clock that the logger read",
    ({ component, path, where }) =>
      Effect.gen(function* () {
        const logged: Array<number> = []
        const clockLogger = Logger.make(() => {
          logged.push(Date.now())
        })
        const error = yield* Effect.flip(checkServer(component, {})).pipe(
          Effect.provide(Logger.layer([clockLogger]))
        )
        expect(error.violations).toEqual([
          {
            kind: "render",
            symbol: path,
            message: `Component failed in ${where} during SSR: boom in ${where}`
          }
        ])
        expect(logged.length).toBe(1)
      })
  )

  it.live("audits components one after another and restores the globals", () =>
    Effect.gen(function* () {
      const readGlobals = () => [
        Date,
        Date.now,
        Date.prototype.constructor,
        Math.random,
        "window" in globalThis
      ]
      const before = readGlobals()
      const [first, second, impure] = yield* Effect.all(
        [
          auditServer(CleanComponent, { greeting: "one" }),
          auditServer(CleanComponent, { greeting: "two" }),
          auditServer(ReadsNewDate, {})
        ],
        { concurrency: "unbounded" }
      )
      expect(first.violations).toEqual([])
      expect(second.violations).toEqual([])
      expect(impure.violations.map((v) => v.symbol)).toEqual(["new Date"])
      expect(readGlobals()).toEqual(before)
    })
  )
})
