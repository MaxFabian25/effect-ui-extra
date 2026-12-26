import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { runInNewContext } from "node:vm"
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect"
import { GlobalWindow } from "happy-dom"
import {
  browserStorageLayer,
  ColorScheme,
  colorSchemeFromHeaders,
  cookieStorageLayer,
  definePreference,
  makeMemoryStorage,
  memoryStorageLayer,
  preferencesScript,
  preferencesScriptBody,
  PreferenceStorage,
  resolveColorScheme
} from "../../src/page/index.js"
import type { StorageChange } from "../../src/page/index.js"

const Density = definePreference({
  key: "ui-density",
  attribute: "data-density",
  values: ["comfortable", "compact"] as const,
  defaultValue: "comfortable"
})

const CookieTheme = definePreference({
  key: "theme",
  attribute: "data-theme",
  values: ["light", "dark"] as const,
  defaultValue: "light",
  storageKind: "cookie"
})

describe("Preferences, ColorScheme, and zero-FOUC SSR script", () => {
  it("rejects invalid attribute names, keys, or defaultValue at definition boundary", () => {
    expect(() =>
      definePreference({
        key: "bad",
        attribute: "data-BAD!",
        values: ["a"] as const,
        defaultValue: "a"
      })
    ).toThrow(/Invalid preference attribute/)

    expect(() =>
      definePreference({
        key: "bad key!",
        attribute: "data-ok",
        values: ["a"] as const,
        defaultValue: "a"
      })
    ).toThrow(/Invalid preference key/)

    const values: readonly [string, ...Array<string>] = ["a", "b"]
    expect(() =>
      definePreference({
        key: "ok",
        attribute: "data-ok",
        values,
        defaultValue: "c"
      })
    ).toThrow(/defaultValue/)
  })

  it.effect(
    "restores saved preference, ignores disallowed values, and syncs cross-tab changes in HtmlPlay",
    () =>
      Effect.gen(function* () {
        const storage = yield* makeMemoryStorage({ "ui-density": "compact" })
        const Msg = UiSchema.TaggedEnum({
          Changed: { density: Schema.Literals(["comfortable", "compact"]) }
        })
        const App = Html.component({
          name: "PrefApp",
          model: Schema.Literals(["comfortable", "compact"]),
          message: Msg
        }).make({
          init: () => "comfortable" as const,
          subscriptions: () => [
            Density.subscription((density) => Msg.Changed({ density }))
          ],
          head: ({ model }) => [Density.headEntry(model)],
          update: { Changed: (_, { density }) => density },
          view: (h, model) => h.div.attr("data-current", model).children(model)
        })

        const play = yield* HtmlPlay.make(App, {}).pipe(
          Effect.provideService(PreferenceStorage, storage)
        )
        yield* play.expect(Locator.text("compact")).toExist()

        // Simulate another tab switching back to comfortable
        yield* storage.simulateExternalChange("ui-density", "comfortable")
        yield* TestHost.settle
        yield* play.expect(Locator.text("comfortable")).toExist()

        // Corrupted external value falls back to defaultValue
        yield* storage.simulateExternalChange("ui-density", "malicious-value")
        yield* TestHost.settle
        yield* play.expect(Locator.text("comfortable")).toExist()

        // Direct write updates storage and component
        yield* Density.write("compact").pipe(
          Effect.provideService(PreferenceStorage, storage)
        )
        yield* TestHost.settle
        yield* play.expect(Locator.text("compact")).toExist()
        expect(storage.snapshot()["ui-density"]).toBe("compact")
      }).pipe(Effect.provide(TestHost.layer()))
  )

  const densityApp = (
    seen: Array<string>,
    onFirst: Effect.Effect<void> = Effect.void
  ) => {
    const Msg = UiSchema.TaggedEnum({
      Changed: { density: Schema.Literals(["comfortable", "compact"]) }
    })
    return Html.component({
      name: "DensityApp",
      model: Schema.String,
      message: Msg
    }).make({
      init: () => "none",
      subscriptions: () => [
        Density.subscription((density) => {
          seen.push(density)
          if (seen.length === 1) Effect.runSync(onFirst)
          return Msg.Changed({ density })
        })
      ],
      update: { Changed: (_, { density }) => density },
      view: (h, model) => h.div(model)
    })
  }

  it.effect("delivers a write made while the first value is handled", () =>
    Effect.gen(function* () {
      const storage = yield* makeMemoryStorage()
      const seen: Array<string> = []
      yield* HtmlPlay.make(
        densityApp(seen, storage.set("ui-density", "compact")),
        {}
      ).pipe(Effect.provideService(PreferenceStorage, storage))
      yield* TestHost.settle
      expect(seen).toEqual(["comfortable", "compact"])
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("drops a slow first read when a newer change came before it", () =>
    Effect.gen(function* () {
      const storage = yield* makeMemoryStorage()
      const reading = yield* Deferred.make<string | undefined>()
      const seen: Array<string> = []
      yield* HtmlPlay.make(densityApp(seen), {}).pipe(
        Effect.provideService(PreferenceStorage, {
          ...storage,
          get: () => Deferred.await(reading)
        })
      )
      yield* storage.simulateExternalChange("ui-density", "compact")
      yield* TestHost.settle
      yield* Deferred.succeed(reading, "comfortable")
      yield* TestHost.settle
      expect(seen).toEqual(["compact"])
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "browser storage reports clear() from another tab for used keys and stops listening",
    () =>
      Effect.gen(function* () {
        const win = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const created = new GlobalWindow({ url: "http://localhost/" })
            const previous = Object.getOwnPropertyDescriptor(
              globalThis,
              "window"
            )
            Object.defineProperty(globalThis, "window", {
              configurable: true,
              value: created
            })
            return { created, previous }
          }),
          ({ created, previous }) =>
            Effect.promise(() => created.happyDOM.close()).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (previous === undefined) {
                    Reflect.deleteProperty(globalThis, "window")
                  } else {
                    Object.defineProperty(globalThis, "window", previous)
                  }
                })
              )
            )
        ).pipe(Effect.map(({ created }) => created))
        const listeners = { added: 0, removed: 0 }
        const addEventListener = win.addEventListener.bind(win)
        const removeEventListener = win.removeEventListener.bind(win)
        win.addEventListener = (...args) => {
          if (args[0] === "storage") listeners.added++
          addEventListener(...args)
        }
        win.removeEventListener = (...args) => {
          if (args[0] === "storage") listeners.removed++
          removeEventListener(...args)
        }

        const storage = yield* PreferenceStorage
        win.localStorage.setItem("read", "1")
        win.localStorage.setItem("unused", "1")
        expect(yield* storage.get("read")).toBe("1")
        yield* storage.set("written", "1")

        const changes: Array<StorageChange> = []
        const fiber = yield* storage.changes.pipe(
          Stream.runForEach((change) =>
            Effect.sync(() => {
              changes.push(change)
            })
          ),
          Effect.forkChild({ startImmediately: true })
        )
        expect(listeners).toEqual({ added: 1, removed: 0 })

        win.localStorage.clear()
        win.dispatchEvent(
          new win.StorageEvent("storage", {
            storageArea: win.localStorage
          })
        )
        yield* TestHost.settle
        expect(changes).toEqual([
          { key: "read", value: undefined },
          { key: "written", value: undefined }
        ])

        yield* Fiber.interrupt(fiber)
        expect(listeners).toEqual({ added: 1, removed: 1 })
      }).pipe(
        Effect.provide(Layer.merge(browserStorageLayer(), TestHost.layer()))
      )
  )

  it.effect(
    "reads cookie preferences during SSR and emits htmlData attributes",
    () =>
      Effect.gen(function* () {
        const saved = yield* CookieTheme.read.pipe(
          Effect.provide(cookieStorageLayer("other=1; theme=dark"))
        )
        expect(saved).toBe("dark")

        const corrupted = yield* CookieTheme.read.pipe(
          Effect.provide(cookieStorageLayer("theme=invalid"))
        )
        expect(corrupted).toBe("light")

        const SsrApp = Html.component({
          name: "SsrPrefApp",
          props: Schema.Struct({ theme: Schema.Literals(["light", "dark"]) }),
          model: Schema.Literals(["light", "dark"]),
          message: Schema.Never
        }).make({
          init: ($) => $.props.theme,
          update: ($) => $.model,
          head: ({ model }) => [CookieTheme.headEntry(model)],
          view: (h, model) => h.main(model)
        })

        const rendered = yield* HtmlServer.renderToHtml(SsrApp, {
          theme: saved
        })
        expect(rendered.htmlAttributes).toContain('data-theme="dark"')
      }).pipe(Effect.provide(memoryStorageLayer()))
  )

  it("reads Sec-CH-Prefers-Color-Scheme header and resolves system color scheme", () => {
    expect(
      colorSchemeFromHeaders({ "Sec-CH-Prefers-Color-Scheme": '"dark"' })
    ).toBe("dark")
    expect(
      colorSchemeFromHeaders(
        new Headers({ "sec-ch-prefers-color-scheme": "light" })
      )
    ).toBe("light")
    expect(colorSchemeFromHeaders({})).toBe("unknown")
    expect(resolveColorScheme("system", "dark")).toBe("dark")
    expect(resolveColorScheme("light", "dark")).toBe("light")
    expect(resolveColorScheme("dark", "unknown")).toBe("dark")
  })

  it("preferencesScript executes cleanly before paint in happy-dom and blocks disallowed/XSS values", async () => {
    const win = new GlobalWindow({ url: "http://localhost/" })
    try {
      win.localStorage.setItem("color-scheme", "dark")
      win.localStorage.setItem("ui-density", '"><script>alert(1)</script>')
      win.document.cookie = "theme=dark; Path=/"

      const meta = win.document.createElement("meta")
      meta.setAttribute("name", "color-scheme")
      meta.setAttribute("content", "light dark")
      win.document.head.appendChild(meta)

      const body = preferencesScriptBody([ColorScheme, Density, CookieTheme])
      runInNewContext(body, { window: win, document: win.document })

      expect(
        win.document.documentElement.getAttribute("data-color-scheme")
      ).toBe("dark")
      expect(meta.getAttribute("content")).toBe("dark")
      // Disallowed value fell back to defaultValue
      expect(win.document.documentElement.getAttribute("data-density")).toBe(
        "comfortable"
      )
      // Cookie-backed preference restored
      expect(win.document.documentElement.getAttribute("data-theme")).toBe(
        "dark"
      )

      // Blocked site data: storage throws, and the cookie still counts
      const blocked = {
        get localStorage(): never {
          throw new Error("SecurityError")
        }
      }
      runInNewContext(body, { window: blocked, document: win.document })
      expect(
        ["data-color-scheme", "data-density", "data-theme"].map((name) =>
          win.document.documentElement.getAttribute(name)
        )
      ).toEqual(["system", "comfortable", "dark"])

      const tag = preferencesScript([ColorScheme], { nonce: 'abc"123' })
      expect(tag).toMatch(/^<script nonce="abc&quot;123">/u)
      expect(tag).toMatch(/<\/script>$/u)
      expect(tag.slice(1, -9)).not.toContain("</script>")
    } finally {
      await win.happyDOM.close()
    }
  })
})
