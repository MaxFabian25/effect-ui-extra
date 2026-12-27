import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { describe, expect, it } from "vite-plus/test"
import { Effect, Schema } from "effect"
import { checkAccessibleNames } from "../../src/a11y/index.js"
import { checkServer } from "../../src/page/index.js"
import {
  AreaPicker,
  areStructuredTokensReady,
  DateTimePicker,
  parseDateTimeString,
  projectScrollPickerIndex,
  resolveStructuredToken,
  ScrollPicker,
  serializeStructuredPrompt,
  upsertStructuredToken
} from "../../src/widgets/index.js"
import { runPlay } from "../play.js"

const AreaHost = Html.component({
  name: "AreaHost",
  props: Schema.Struct({
    dir: Schema.optional(Schema.Literals(["ltr", "rtl"]))
  }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Noop: {} })
}).make({
  init: () => ({}),
  update: { Noop: ($) => $.model },
  view: (h) =>
    AreaPicker(h, {
      props: {
        label: "Focal point",
        xLabel: "Horizontal",
        yLabel: "Vertical",
        dir: h.props.dir
      }
    })
})

const DateTimeHostMsg = UiSchema.TaggedEnum({ Set: { value: Schema.String } })
const DateTimeHost = Html.component({
  name: "DateTimeHost",
  model: Schema.Struct({ value: Schema.String }),
  message: DateTimeHostMsg
}).make({
  init: () => ({ value: "2026-11-28T09:30" }),
  update: { Set: (_, { value }) => ({ value }) },
  view: (h, model) =>
    DateTimePicker(h, {
      props: {
        label: "Appointment",
        value: model.value,
        locale: "da-DK",
        hourCycle: 24
      },
      onEmit: { ValueChanged: ({ value }) => DateTimeHostMsg.Set({ value }) }
    })
})

const EmptyDateTimeMsg = UiSchema.TaggedEnum({
  Emitted: { value: Schema.String },
  Replaced: { value: Schema.String },
  Relabelled: {}
})
/** Starts without a date and keeps every event, as a parent form would. */
const EmptyDateTimeHost = Html.component({
  name: "EmptyDateTimeHost",
  props: Schema.Struct({
    initial: Schema.String,
    /** The parent refuses years before this one, as a form with a minimum date does. */
    minYear: Schema.optional(Schema.Finite),
    disabled: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({
    value: Schema.String,
    label: Schema.String,
    events: Schema.Array(Schema.String)
  }),
  message: EmptyDateTimeMsg
}).make({
  init: ({ props }) => ({
    value: props.initial,
    label: "Appointment",
    events: []
  }),
  update: {
    Emitted: ($, { value }) =>
      $.evolve({
        value:
          Number(value.slice(0, 4)) < ($.props.minYear ?? 0)
            ? $.model.value
            : value,
        events: [...$.model.events, value]
      }),
    Replaced: ($, { value }) => $.evolve({ value }),
    Relabelled: ($) => $.evolve({ label: "Meeting" })
  },
  view: (h, model) =>
    h.div.children(
      DateTimePicker(h, {
        props: {
          label: model.label,
          value: model.value,
          disabled: h.props.disabled
        },
        onEmit: {
          ValueChanged: ({ value }) => EmptyDateTimeMsg.Emitted({ value })
        }
      }),
      h.output.attr("aria-label", "Events").children(model.events.join(" ")),
      h.button
        .on("click", () => EmptyDateTimeMsg.Replaced({ value: "" }))
        .children("Clear"),
      h.button
        .on("click", () =>
          EmptyDateTimeMsg.Replaced({ value: "2026-05-04T16:45" })
        )
        .children("Load"),
      h.button
        .on("click", () => EmptyDateTimeMsg.Relabelled())
        .children("Relabel")
    )
})

const dateField = HtmlLocator.label("Appointment date")
const hourField = HtmlLocator.role("spinbutton", { name: "Hour" })
const minuteField = HtmlLocator.role("spinbutton", { name: "Minute" })
const eventLog = HtmlLocator.label("Events")

const ScrollHost = Html.component({
  name: "ScrollHost",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Noop: {} })
}).make({
  init: () => ({}),
  update: { Noop: ($) => $.model },
  view: (h) =>
    ScrollPicker(h, {
      props: {
        label: "Hour wheel",
        options: [
          { value: "08", label: "08:00" },
          { value: "09", label: "09:00", disabled: true },
          { value: "10", label: "10:00" },
          { value: "11", label: "11:00" }
        ]
      }
    })
})

describe("AreaPicker 2D XY widget", () => {
  it("steps both axes with Arrow and Shift+Arrow, reverses horizontal in RTL, and passes a11y + SSR", () =>
    runPlay(
      Effect.gen(function* () {
        yield* checkServer(AreaHost, {})

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(AreaHost, {})
            yield* checkAccessibleNames(play)
            const slider = HtmlLocator.role("slider", { name: "Focal point" })
            yield* play.keydown(slider, "ArrowRight")
            yield* play.keydown(slider, "ArrowUp", { shift: true })
            yield* play.expect(slider).toHaveAttribute("data-x", "1")
            yield* play.expect(slider).toHaveAttribute("data-y", "10")
            yield* play
              .expect(slider)
              .toHaveAttribute("aria-valuetext", "Horizontal 1, Vertical 10")
          })
        )

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(AreaHost, { dir: "rtl" })
            const slider = HtmlLocator.role("slider", { name: "Focal point" })
            yield* play.keydown(slider, "ArrowLeft")
            yield* play.expect(slider).toHaveAttribute("data-x", "1")
          })
        )
      })
    ))
})

describe("ScrollPicker momentum wheel widget", () => {
  it("projects flicks onto nearest enabled option, skips disabled options via keyboard, and passes SSR", () =>
    runPlay(
      Effect.gen(function* () {
        const projected = projectScrollPickerIndex({
          currentIndex: 0,
          velocityItemsPerMs: 0.004,
          options: [
            { value: "08", label: "08:00" },
            { value: "09", label: "09:00", disabled: true },
            { value: "10", label: "10:00" },
            { value: "11", label: "11:00" }
          ]
        })
        expect(projected).toBeGreaterThanOrEqual(2)

        yield* checkServer(ScrollHost, {})
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ScrollHost, {})
            yield* checkAccessibleNames(play)
            const lb = HtmlLocator.role("listbox", { name: "Hour wheel" })
            yield* play.keydown(lb, "ArrowDown")
            // Skips disabled 09:00 and lands on index 2 (10:00)
            yield* play.expect(lb).toHaveAttribute("data-active-index", "2")
            // PageUp from index 2 jumps over disabled 09:00 to index 0 (08:00)
            yield* play.keydown(lb, "PageUp")
            yield* play.expect(lb).toHaveAttribute("data-active-index", "0")
            // PageDown from index 0 lands on last enabled option (index 3)
            yield* play.keydown(lb, "PageDown")
            yield* play.expect(lb).toHaveAttribute("data-active-index", "3")
          })
        )
      })
    ))
})

describe("DateTimePicker and StructuredTokens", () => {
  it("combines date entry and the CLDR week start with TimeInput spinbuttons and passes a11y + SSR", () =>
    runPlay(
      Effect.gen(function* () {
        expect(parseDateTimeString("2026-11-28T09:30")).toEqual({
          date: "2026-11-28",
          time: "09:30"
        })
        yield* checkServer(DateTimeHost, {})

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(DateTimeHost, {})
            yield* checkAccessibleNames(play)
            const group = HtmlLocator.role("group", { name: "Appointment" })
            yield* play
              .expect(group)
              .toHaveAttribute("data-first-day-of-week", "1")
            const hour = HtmlLocator.role("spinbutton", { name: "Hour" })
            yield* play.keydown(hour, "ArrowUp")
            yield* play.expect(hour).toHaveAttribute("aria-valuetext", "10")
            const date = HtmlLocator.label("Appointment date")
            yield* play.type(date, "2026-11-29")
            yield* play.expect(date).toHaveValue("2026-11-29")
            yield* play.expect(hour).toHaveAttribute("aria-valuetext", "10")
          })
        )
      })
    ))

  it.each([
    ["an hour out of range", "2026-11-28T25:00"],
    ["a minute out of range", "2026-11-28T09:61"],
    ["a second out of range", "2026-11-28T09:30:60"],
    ["a day out of range", "2026-02-30T09:30"],
    ["a second T", "2026-11-28T09:30Tjunk"],
    ["a space before the T", "2026-11-28 T09:30"],
    ["a one-digit hour", "2026-11-28T9:30"],
    ["no time", "2026-11-28"],
    ["nothing", ""]
  ])("parseDateTimeString refuses a value with %s", (_, raw) => {
    expect(parseDateTimeString(raw)).toBeUndefined()
  })

  it("parseDateTimeString accepts the last second of a day", () => {
    expect(parseDateTimeString(" 2026-11-28T23:59:59 ")).toEqual({
      date: "2026-11-28",
      time: "23:59:59"
    })
  })

  it.each(["", "2026-11-28T25:61"])(
    "shows no date for the value %j and emits the first date with the shown time",
    (initial) =>
      runPlay(
        Effect.gen(function* () {
          yield* checkServer(EmptyDateTimeHost, { initial })
          const play = yield* HtmlPlay.make(EmptyDateTimeHost, { initial })
          yield* checkAccessibleNames(play)
          yield* play.expect(dateField).toHaveValue("")
          yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "09")

          yield* play.type(dateField, "2026-11-29")
          yield* play.expect(eventLog).toHaveText("2026-11-29T09:00")
          yield* play.expect(dateField).toHaveValue("2026-11-29")
        }).pipe(Effect.scoped)
      )
  )

  it("keeps a time that is set before the date and emits both once a date is chosen", () =>
    runPlay(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmptyDateTimeHost, { initial: "" })
        yield* play.keydown(hourField, "ArrowUp")
        yield* play.keydown(hourField, "ArrowUp")
        yield* play.keydown(minuteField, "4")
        yield* play.keydown(minuteField, "5")
        yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "11")
        yield* play.expect(minuteField).toHaveAttribute("aria-valuetext", "45")
        yield* play.expect(dateField).toHaveValue("")
        yield* play.expect(eventLog).toHaveText("")

        yield* play.click(HtmlLocator.role("button", { name: "Relabel" }))
        yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "11")

        yield* play.type(HtmlLocator.label("Meeting date"), "2026-11-29")
        yield* play.expect(eventLog).toHaveText("2026-11-29T11:45")
      }).pipe(Effect.scoped)
    ))

  it("keeps the time while the parent refuses the years that typing passes through", () =>
    runPlay(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmptyDateTimeHost, {
          initial: "",
          minYear: 2000
        })
        yield* play.keydown(hourField, "End")
        yield* play.type(dateField, "0002-11-29")
        yield* play.expect(dateField).toHaveValue("0002-11-29")
        yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "23")
        yield* play.type(dateField, "2026-11-29")
        yield* play
          .expect(eventLog)
          .toHaveText("0002-11-29T23:00 2026-11-29T23:00")
      }).pipe(Effect.scoped)
    ))

  it("emits a refused date again with a new time, but not once the user clears it", () =>
    runPlay(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmptyDateTimeHost, {
          initial: "",
          minYear: 2000
        })
        yield* play.type(dateField, "1999-11-29")
        yield* play.keydown(hourField, "ArrowUp")
        yield* play
          .expect(eventLog)
          .toHaveText("1999-11-29T09:00 1999-11-29T10:00")

        yield* play.type(dateField, "")
        yield* play.keydown(hourField, "ArrowUp")
        yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "11")
        yield* play.expect(dateField).toHaveValue("")
        yield* play
          .expect(eventLog)
          .toHaveText("1999-11-29T09:00 1999-11-29T10:00")
      }).pipe(Effect.scoped)
    ))

  it("drops the kept time when the parent loads or clears the value", () =>
    runPlay(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmptyDateTimeHost, { initial: "" })
        yield* play.keydown(hourField, "End")
        yield* play.click(HtmlLocator.role("button", { name: "Load" }))
        yield* play.expect(dateField).toHaveValue("2026-05-04")
        yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "16")
        yield* play.click(HtmlLocator.role("button", { name: "Clear" }))
        yield* play.expect(dateField).toHaveValue("")
        yield* play.expect(hourField).toHaveAttribute("aria-valuetext", "09")
        yield* play.expect(eventLog).toHaveText("")
      }).pipe(Effect.scoped)
    ))

  it("ignores a cleared date and every change while disabled", () =>
    runPlay(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmptyDateTimeHost, {
          initial: "2026-11-28T09:30"
        })
        yield* play.type(dateField, "")
        yield* play.expect(eventLog).toHaveText("")

        const off = yield* HtmlPlay.make(EmptyDateTimeHost, {
          initial: "",
          disabled: true
        })
        yield* off.keydown(hourField, "ArrowUp")
        yield* off.expectIgnored()
        yield* off.expect(hourField).toHaveAttribute("aria-valuetext", "09")
        yield* off.expect(dateField).toHaveAttribute("disabled", "")
        yield* off.expect(eventLog).toHaveText("")
      }).pipe(Effect.scoped)
    ))

  it("tracks pending/unresolved structured tokens and serializes prompt prefixes", () => {
    let tokens = upsertStructuredToken([], {
      id: "t1",
      type: "file",
      value: "src/app.ts",
      label: "app.ts",
      status: "pending"
    })
    expect(areStructuredTokensReady(tokens)).toBe(false)
    tokens = resolveStructuredToken(tokens, "t1", { status: "ready" })
    expect(areStructuredTokensReady(tokens)).toBe(true)
    expect(serializeStructuredPrompt(tokens, "Review this")).toBe(
      "[file:src/app.ts] Review this"
    )
  })

  it.each([
    ["the id of one and the value of another", "b", "x", ["m:m", "b:x"]],
    ["the id of one", "b", "z", ["a:x", "m:m", "b:z"]],
    ["the value of one", "c", "x", ["c:x", "m:m", "b:y"]],
    ["neither", "c", "z", ["a:x", "m:m", "b:y", "c:z"]]
  ])("upserts a token that shares %s", (_, id, value, expected) => {
    const token = (id: string, value: string) => ({
      id,
      type: "file",
      value,
      label: value
    })
    const start = [token("a", "x"), token("m", "m"), token("b", "y")].reduce(
      upsertStructuredToken,
      []
    )
    expect(
      upsertStructuredToken(start, token(id, value)).map(
        (t) => `${t.id}:${t.value}`
      )
    ).toEqual(expected)
  })
})
