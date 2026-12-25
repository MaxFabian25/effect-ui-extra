import { describe, expect, it } from "@effect/vitest"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { auditAccessibleNames } from "../../src/a11y/index.js"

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
