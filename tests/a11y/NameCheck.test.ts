import { describe, expect, it } from "@effect/vitest"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import {
  auditAccessibleNames,
  checkAccessibleNames
} from "../../src/a11y/index.js"

const CleanToolbar = Html.component({
  name: "CleanToolbar",
  model: Schema.Struct({ on: Schema.Boolean }),
  message: Schema.Struct({})
}).make({
  init: () => ({ on: false }),
  update: () => ({ on: false }),
  view: (h, model) =>
    h.div.children(
      h.button
        .attrs({ "aria-label": "Close" })
        .children(h.span.attrs({ "aria-hidden": "true" }).children("×")),
      h.label.attrs({ for: "q" }).children("Search"),
      h.input.attrs({ id: "q", type: "text" }),
      h.button.attrs({
        role: "switch",
        "aria-checked": model.on ? "true" : "false",
        "aria-labelledby": "sw-lbl"
      }),
      h.span.attrs({ id: "sw-lbl" }).children("Notifications"),
      // Hidden unnamed button must be ignored
      h.div.attrs({ "aria-hidden": "true" }).children(h.button)
    )
})

const BrokenControls = Html.component({
  name: "BrokenControls",
  model: Schema.Struct({}),
  message: Schema.Struct({})
}).make({
  init: () => ({}),
  update: () => ({}),
  view: (h) =>
    h.div.children(
      // Plant 1: icon button with aria-hidden glyph and no aria-label
      h.button
        .attrs({ id: "icon-btn" })
        .children(h.span.attrs({ "aria-hidden": "true" }).children("×")),
      // Plant 2: unnamed text input
      h.input.attrs({ id: "bare-input", type: "text" }),
      // Plant 3: unnamed switch
      h.div.attrs({
        id: "bare-switch",
        role: "switch",
        "aria-checked": "false"
      }),
      // Plant 4: broken aria-labelledby reference
      h.button.attrs({ id: "bad-ref", "aria-labelledby": "does-not-exist" })
    )
})

const ClosedDetails = Html.component({
  name: "ClosedDetails",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.details(
      h.summary(h.button.attrs({ id: "in-summary" })),
      h.button.attrs({ id: "in-content" })
    )
})

// Two buttons that both say "Edit", each named after the checkbox beside it.
const Preferences = Html.component({
  name: "Preferences",
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div(
      h.input.attrs({ id: "daily", type: "checkbox", value: "daily" }),
      h.label.attrs({ for: "daily" }).children("Daily digest"),
      h.button
        .attrs({ id: "edit-daily", "aria-labelledby": "edit-daily daily" })
        .children("Edit"),
      h.input.attrs({ id: "weekly", type: "checkbox", value: "weekly" }),
      h.label.attrs({ for: "weekly" }).children("Weekly summary"),
      h.button
        .attrs({ id: "edit-weekly", "aria-labelledby": "edit-weekly weekly" })
        .children("Edit")
    )
})

describe("auditAccessibleNames / checkAccessibleNames", () => {
  it.effect(
    "clean named controls pass with zero violations and ignore aria-hidden subtrees",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CleanToolbar, {})
        const violations = yield* auditAccessibleNames(play)
        expect(violations).toEqual([])
        yield* checkAccessibleNames(play)
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "planted-error check catches 4/4 unnamed or broken-ref interactive controls",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BrokenControls, {})
        const violations = yield* auditAccessibleNames(play)
        const byElement = violations.map((v) => `${v.rule}:${v.element}`)

        expect(
          byElement.some(
            (s) =>
              s.includes("missing-accessible-name") &&
              s.includes('id="icon-btn"')
          )
        ).toBe(true)
        expect(
          byElement.some(
            (s) =>
              s.includes("missing-accessible-name") &&
              s.includes('id="bare-input"')
          )
        ).toBe(true)
        expect(
          byElement.some(
            (s) =>
              s.includes("missing-accessible-name") &&
              s.includes('id="bare-switch"')
          )
        ).toBe(true)
        expect(
          byElement.some(
            (s) =>
              s.includes("aria-labelledby-ref") && s.includes('id="bad-ref"')
          )
        ).toBe(true)

        const exit = yield* Effect.exit(checkAccessibleNames(play))
        expect(Exit.isFailure(exit)).toBe(true)
      }).pipe(Effect.provide(TestHost.layer()))
  )
})

describe("controls in a closed details", () => {
  it.effect("reports the one in the summary and not the hidden one", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ClosedDetails, {})
      const violations = yield* auditAccessibleNames(play)
      expect(violations.map((v) => v.element)).toEqual([
        '<button id="in-summary" role="button">'
      ])
    }).pipe(Effect.provide(TestHost.layer()))
  )
})

describe("buttons named after a labelled checkbox", () => {
  // Needs effect 4.2.2 or later: earlier releases left the checkbox's label out
  // of the name (Effect-TS/effect#12010), so both buttons were called "Edit".
  it.effect("finds the Edit button of each setting by its full name", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Preferences, {})
      const ids = (name: string) =>
        play.root
          .all(HtmlLocator.role("button", { name }))
          .map((button) => button.attrs?.id)

      expect(ids("Edit Daily digest")).toEqual(["edit-daily"])
      expect(ids("Edit Weekly summary")).toEqual(["edit-weekly"])
      expect(ids("Edit")).toEqual([])
      expect(yield* auditAccessibleNames(play)).toEqual([])
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
