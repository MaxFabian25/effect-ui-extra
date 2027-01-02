import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  ariaKeyshortcuts,
  createShortcutTable,
  formatShortcut,
  LiveAnnouncer,
  liveAnnouncerLayer,
  LiveRegion,
  ShortcutRegistry,
  shortcutRegistryLayer
} from "../../src/page/index.js"

describe("LiveAnnouncer and LiveRegion", () => {
  it.effect(
    "announces polite and assertive messages, swaps slots on repeated identical text, and records history",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(LiveRegion, {})
        const announcer = yield* LiveAnnouncer

        yield* announcer.announce("Saved draft")
        yield* TestHost.settle
        const statusNodes1 = play.root.all(HtmlLocator.role("status"))
        expect(statusNodes1.length).toBe(2)
        const texts1 = statusNodes1.map((n) => Locator.textOf(n))
        expect(texts1).toEqual(["", "Saved draft"])

        // Repeating the exact same message moves it to the alternate slot so SR re-announces it
        yield* announcer.announce("Saved draft")
        yield* TestHost.settle
        const texts2 = play.root
          .all(HtmlLocator.role("status"))
          .map((n) => Locator.textOf(n))
        expect(texts2).toEqual(["Saved draft", ""])

        // Assertive message goes to role="alert"
        yield* announcer.announce("Connection lost", "assertive")
        yield* TestHost.settle
        const alertTexts = play.root
          .all(HtmlLocator.role("alert"))
          .map((n) => Locator.textOf(n))
        expect(alertTexts).toEqual(["", "Connection lost"])

        // Whitespace-only message is ignored
        yield* announcer.announce("   ")
        const history = yield* announcer.history
        expect(history.map((a) => [a.politeness, a.message])).toEqual([
          ["polite", "Saved draft"],
          ["polite", "Saved draft"],
          ["assertive", "Connection lost"]
        ])

        // Clear empties all live slots
        yield* announcer.clear
        yield* TestHost.settle
        expect(
          play.root
            .all(HtmlLocator.role("status"))
            .map((n) => Locator.textOf(n))
        ).toEqual(["", ""])
        expect(
          play.root.all(HtmlLocator.role("alert")).map((n) => Locator.textOf(n))
        ).toEqual(["", ""])
      }).pipe(
        Effect.provide(Layer.mergeAll(TestHost.layer(), liveAnnouncerLayer))
      )
  )
})

describe("Shortcut discovery, formatting, aria-keyshortcuts, and conflict detection", () => {
  it("formats single keys, modifiers, and sequences for mac and non-mac platforms", () => {
    expect(formatShortcut({ mod: true, key: "k" }, "mac")).toBe("⌘K")
    expect(formatShortcut({ mod: true, key: "k" }, "other")).toBe("Ctrl+K")
    expect(
      formatShortcut({ mod: true, shift: true, key: "Enter" }, "mac")
    ).toBe("⇧⌘↵")
    expect(
      formatShortcut({ mod: true, shift: true, key: "Enter" }, "other")
    ).toBe("Ctrl+Shift+Enter")
    expect(formatShortcut({ keys: ["g", "d"] }, "mac")).toBe("G then D")
  })

  it("generates standard WAI-ARIA aria-keyshortcuts strings and omits timed sequences", () => {
    expect(ariaKeyshortcuts({ mod: true, key: "k" })).toBe("Control+K Meta+K")
    expect(ariaKeyshortcuts({ shift: true, key: "?" })).toBe("Shift+?")
    expect(ariaKeyshortcuts({ keys: ["k"] })).toBe("K")
    expect(ariaKeyshortcuts({ keys: ["g", "d"] })).toBe("")
    expect(ariaKeyshortcuts({ mod: true, keys: ["g", "d"] })).toBe("")
    expect(ariaKeyshortcuts({ ctrl: true, key: " " })).toBe("Control+Space")
  })

  it("shows the first of several keys and lists them all for assistive technology", () => {
    const redo = {
      mod: true,
      shift: true,
      key: "Z",
      alternatives: [{ mod: true, key: "y" }]
    }
    expect(formatShortcut(redo, "other")).toBe("Ctrl+Shift+Z")
    expect(ariaKeyshortcuts(redo)).toBe(
      "Control+Shift+Z Shift+Meta+Z Control+Y Meta+Y"
    )
    // A timed sequence has no place in the attribute, but its alternative does.
    expect(
      ariaKeyshortcuts({
        keys: ["g", "d"],
        alternatives: [{ key: "d" }, { keys: ["g", "h"] }, { key: "d" }]
      })
    ).toBe("D")
  })

  it.effect(
    "runs one action from any of its keys and reports their conflicts",
    () =>
      Effect.gen(function* () {
        const table = createShortcutTable([
          {
            id: "redo",
            label: "Redo",
            mod: true,
            shift: true,
            key: "Z",
            alternatives: [{ mod: true, key: "y" }],
            message: "REDO" as const
          },
          {
            id: "remove",
            label: "Remove",
            key: "Delete",
            alternatives: [{ key: "Backspace" }],
            whileTyping: true,
            repeat: true,
            message: "REMOVE" as const
          }
        ])
        const press = (
          key: string,
          held: Partial<Parameters<typeof table.handler>[0]> = {}
        ) =>
          table.handler({
            key,
            code: "",
            ctrl: false,
            meta: false,
            alt: false,
            shift: false,
            composing: false,
            repeat: false,
            pressedElsewhere: false,
            editable: false,
            selectionStart: null,
            selectionEnd: null,
            ...held
          })

        expect(press("Z", { ctrl: true, shift: true })).toBe("REDO")
        expect(press("y", { ctrl: true })).toBe("REDO")
        expect(press("y", { meta: true })).toBe("REDO")
        expect(press("y")).toBeUndefined()
        // Text fields keep their own redo, on every one of the keys.
        expect(
          press("Z", { ctrl: true, shift: true, editable: true })
        ).toBeUndefined()
        expect(press("y", { ctrl: true, editable: true })).toBeUndefined()
        // A row that runs while typing and on repeat does so on every key.
        expect(press("Backspace", { editable: true, repeat: true })).toBe(
          "REMOVE"
        )

        yield* Effect.scoped(
          Effect.gen(function* () {
            const registry = yield* ShortcutRegistry
            for (const entry of table.metadata) yield* registry.register(entry)
            // The two ways to press one shortcut never clash with each other.
            yield* registry.register({
              id: "save",
              label: "Save",
              mod: true,
              key: "s",
              alternatives: [{ ctrl: true, key: "s" }]
            })
            expect(yield* registry.conflicts).toEqual([])

            yield* registry.register({
              id: "history",
              label: "History",
              mod: true,
              key: "h",
              alternatives: [{ mod: true, key: "y" }]
            })
            yield* registry.register({
              id: "back",
              label: "Back",
              key: "Backspace"
            })
            expect(yield* registry.conflicts).toEqual([
              { scope: "global", signature: "mod+y", ids: ["redo", "history"] },
              {
                scope: "global",
                signature: "backspace",
                ids: ["remove", "back"]
              }
            ])
          })
        )
      }).pipe(Effect.provide(shortcutRegistryLayer))
  )

  it.effect("reports a clash once, whatever the order of the keys", () =>
    Effect.gen(function* () {
      const registry = yield* ShortcutRegistry
      const ctrl = { ctrl: true, key: "y" }
      const mod = { mod: true, key: "y" }
      for (const [own, other] of [
        [ctrl, mod],
        [mod, ctrl]
      ] as const) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* registry.register({
              id: "redo",
              label: "Redo",
              ...own,
              alternatives: [other]
            })
            yield* registry.register({
              id: "history",
              label: "History",
              ...mod
            })
            expect(yield* registry.conflicts).toEqual([
              { scope: "global", signature: "mod+y", ids: ["redo", "history"] }
            ])
          })
        )
      }
    }).pipe(Effect.provide(shortcutRegistryLayer))
  )

  it.effect(
    "registers shortcuts per Scope, detects same-scope conflicts, and shares one source of truth with HtmlKeyboard",
    () =>
      Effect.gen(function* () {
        const registry = yield* ShortcutRegistry
        const table = createShortcutTable([
          {
            id: "palette",
            label: "Open command palette",
            mod: true,
            key: "k",
            message: "OPEN" as const
          },
          {
            id: "save",
            label: "Save document",
            mod: true,
            key: "s",
            message: "SAVE" as const
          }
        ])

        // Handler matches Ctrl+K
        expect(
          table.handler({
            key: "k",
            code: "KeyK",
            ctrl: true,
            meta: false,
            alt: false,
            shift: false,
            composing: false,
            repeat: false,
            pressedElsewhere: false,
            editable: false,
            selectionStart: null,
            selectionEnd: null
          })
        ).toBe("OPEN")

        yield* Effect.scoped(
          Effect.gen(function* () {
            for (const entry of table.metadata) {
              yield* registry.register(entry)
            }
            expect((yield* registry.list).length).toBe(2)
            expect(yield* registry.conflicts).toEqual([])

            // Register a conflicting binding in the same scope
            yield* registry.register({
              id: "search",
              label: "Duplicate search",
              mod: true,
              key: "K"
            })
            const conflicts = yield* registry.conflicts
            expect(conflicts.length).toBe(1)
            expect(conflicts[0]?.signature).toBe("mod+k")
            expect(conflicts[0]?.ids).toEqual(["palette", "search"])

            // `mod` answers to Ctrl and to Meta, and those two don't clash
            for (const [id, binding] of [
              ["ctrlSave", { ctrl: true, key: "s" }],
              ["metaSave", { meta: true, key: "s" }],
              ["bothSave", { ctrl: true, meta: true, key: "s" }],
              ["plainSave", { key: "s" }]
            ] as const) {
              yield* registry.register({ id, label: id, ...binding })
            }
            expect((yield* registry.conflicts).slice(1)).toEqual([
              {
                scope: "global",
                signature: "ctrl+s",
                ids: ["save", "ctrlSave"]
              },
              {
                scope: "global",
                signature: "meta+s",
                ids: ["save", "metaSave"]
              }
            ])
          })
        )

        // Closing the Scope unregisters every shortcut automatically
        expect(yield* registry.list).toEqual([])
      }).pipe(Effect.provide(shortcutRegistryLayer))
  )
})
