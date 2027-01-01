import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { UiSchema } from "effect/ui"
import { GlobalWindow } from "happy-dom"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vite-plus/test"
import { Effect, Schema } from "effect"
import {
  checkAccessibleNames,
  checkDirection,
  checkPattern
} from "../../src/a11y/index.js"
import { checkServer } from "../../src/page/index.js"
import { formatHex } from "../../src/theme/index.js"
import {
  ColorPicker,
  Command,
  CommandEvents,
  computeTreeCheckStates,
  detectTrigger,
  fuzzyMatch,
  InlineEdit,
  InlineEditEvents,
  TokenInput,
  TokenInputEvents,
  toggleTreeNodeCheck,
  TriggerMenu,
  TriggerMenuEvents,
  formatTimeString,
  initialInputHistoryState,
  inputHints,
  parseTimeString,
  Rating,
  recallHistoryNext,
  recallHistoryPrevious,
  stepTimeSegment,
  syncInputHistory,
  TimeInput
} from "../../src/widgets/index.js"
import { runPlay } from "../play.js"

const stylesheet = readFileSync(
  resolve(import.meta.dirname, "../../styles/effect-ui.css"),
  "utf8"
)

const TimeHostMsg = UiSchema.TaggedEnum({ Set: { value: Schema.String } })
const TimeHost = Html.component({
  name: "TimeHost",
  model: Schema.Struct({ value: Schema.String }),
  message: TimeHostMsg
}).make({
  init: () => ({ value: "14:30" }),
  update: { Set: (_, { value }) => ({ value }) },
  view: (h, model) =>
    TimeInput(h, {
      props: { label: "Start time", value: model.value, hourCycle: 12 },
      onEmit: { ValueChanged: ({ value }) => TimeHostMsg.Set({ value }) }
    })
})

describe("TimeInput", () => {
  it("parses, formats, steps segments, handles 12h period flip, and passes a11y + SSR", () =>
    runPlay(
      Effect.gen(function* () {
        expect(parseTimeString("09:05:15")).toEqual({
          hours: 9,
          minutes: 5,
          seconds: 15
        })
        expect(parseTimeString("25:00")).toBeUndefined()
        expect(
          formatTimeString(
            stepTimeSegment({ hours: 23, minutes: 59, seconds: 0 }, "hour", 1)
          )
        ).toBe("00:59")

        yield* checkServer(TimeHost, {})

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(TimeHost, {})
            yield* checkAccessibleNames(play)

            const hour = HtmlLocator.role("spinbutton", { name: "Hour" })
            const period = HtmlLocator.role("spinbutton", { name: "AM/PM" })
            yield* play.expect(hour).toHaveAttribute("aria-valuetext", "02")
            yield* play.expect(period).toHaveAttribute("aria-valuetext", "PM")

            yield* play.keydown(hour, "ArrowUp")
            yield* play.expect(hour).toHaveAttribute("aria-valuetext", "03")

            yield* play.keydown(period, "ArrowUp")
            yield* play.expect(period).toHaveAttribute("aria-valuetext", "AM")

            const minute = HtmlLocator.role("spinbutton", { name: "Minute" })
            yield* play.keydown(minute, "Home")
            yield* play.expect(minute).toHaveAttribute("aria-valuetext", "00")
            yield* play.keydown(minute, "End")
            yield* play.expect(minute).toHaveAttribute("aria-valuetext", "59")

            // Numeric digit entry + click period toggle
            yield* play.keydown(minute, "1")
            yield* play.keydown(minute, "5")
            yield* play.expect(minute).toHaveAttribute("aria-valuetext", "15")
            yield* play.click(period)
            yield* play.expect(period).toHaveAttribute("aria-valuetext", "PM")
          })
        )
      })
    ))
})

describe("InputHistory and inputHints", () => {
  it("recalls previous prompts, restores saved draft, and stays anchored across new entries", () => {
    const entries = ["first prompt", "second prompt"]
    let h = initialInputHistoryState<string>()

    const step1 = recallHistoryPrevious(h, entries, "unsent draft")
    expect(step1.handled).toBe(true)
    expect(step1.value).toBe("second prompt")
    h = step1.state

    const step2 = recallHistoryPrevious(h, entries, step1.value ?? "")
    expect(step2.value).toBe("first prompt")
    h = step2.state

    // Live message appended while recalling keeps cursor anchored to "first prompt"
    const updated = [...entries, "third prompt"]
    h = syncInputHistory(h, entries, updated)
    expect(h.cursor).toBe(0)

    const fwd1 = recallHistoryNext(h, updated)
    expect(fwd1.value).toBe("second prompt")
    const fwd2 = recallHistoryNext(fwd1.state, updated)
    expect(fwd2.value).toBe("third prompt")
    const backToDraft = recallHistoryNext(fwd2.state, updated)
    expect(backToDraft.value).toBe("unsent draft")
    expect(backToDraft.state.cursor).toBeNull()
  })

  it.each([
    ["an entry is appended", 2, ["ls", "pwd", "ls", "new"], 2],
    [
      "an entry is appended after the oldest copy",
      0,
      ["ls", "pwd", "ls", "new"],
      0
    ],
    ["the oldest entry is dropped", 2, ["pwd", "ls", "new"], 1],
    ["older entries are loaded", 1, ["old", "older", "pwd"], 2],
    ["the entry is gone", 1, ["ls", "ls"], null]
  ])(
    "keeps the recalled copy of a repeated prompt when %s",
    (_, cursor, next, expected) => {
      const state = { cursor, savedDraft: "draft" }
      expect(syncInputHistory(state, ["ls", "pwd", "ls"], next).cursor).toBe(
        expected
      )
    }
  )

  it("maps semantic field kinds to mobile keyboard and autofill attributes", () => {
    expect(inputHints("one-time-code")).toEqual({
      type: "text",
      inputmode: "numeric",
      autocomplete: "one-time-code",
      autocapitalize: "none",
      autocorrect: "off",
      spellcheck: "false"
    })
    expect(inputHints("message", { enterkeyhint: "enter" })).toMatchObject({
      enterkeyhint: "enter",
      spellcheck: "true"
    })
  })
})

const RatingHostMsg = UiSchema.TaggedEnum({ Set: { value: Schema.Finite } })
const RatingHost = Html.component({
  name: "RatingHost",
  props: Schema.Struct({
    dir: Schema.optional(Schema.Literals(["ltr", "rtl"]))
  }),
  model: Schema.Struct({ value: Schema.Finite }),
  message: RatingHostMsg
}).make({
  init: () => ({ value: 3 }),
  update: { Set: (_, { value }) => ({ value }) },
  view: (h, model) =>
    Rating(h, {
      props: {
        label: "Satisfaction",
        value: model.value,
        max: 5,
        dir: h.props.dir
      },
      onEmit: { ValueChanged: ({ value }) => RatingHostMsg.Set({ value }) }
    })
})

describe("Rating", () => {
  it("passes the a11y radio-group check, checkDirection (LTR/RTL), and checkAccessibleNames", () =>
    runPlay(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(RatingHost, {})
            yield* checkPattern(play, "radio-group")
            yield* checkAccessibleNames(play)
            const checked = HtmlLocator.role("radio", { checked: true })
            yield* play.keydown(checked, "Home")
            yield* play.expect(checked).toHaveAccessibleName("1 out of 5")
            yield* play.keydown(checked, "End")
            yield* play.expect(checked).toHaveAccessibleName("5 out of 5")
          })
        )
        yield* checkDirection(
          (dir) => HtmlPlay.make(RatingHost, { dir }),
          "radio-group"
        )
      })
    ))

  it("offers half stars up to the maximum", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Rating, {
            label: "Satisfaction",
            value: 3,
            max: 5,
            step: 0.5
          })
          yield* play.keydown(
            HtmlLocator.role("radio", { checked: true }),
            "End"
          )
          expect(play.root.emitted.map(({ value }) => value)).toEqual([5])
        })
      )
    ))

  it.each([
    { page: "ltr", rating: undefined, mirrored: false },
    { page: "rtl", rating: undefined, mirrored: true },
    { page: "ltr", rating: "rtl", mirrored: true },
    { page: "rtl", rating: "ltr", mirrored: false }
  ])(
    "mirrors half stars: page $page, rating $rating",
    ({ mirrored, page, rating }) => {
      const selector = stylesheet
        .split("\n")
        .find((line) => line.includes("scaleX(-1)"))
        ?.split("{")[0]
      const { document } = new GlobalWindow()
      const dir = rating === undefined ? "" : `dir="${rating}"`
      document.body.innerHTML = `<div dir="${page}"><div data-rating ${dir}><button data-half="start"><svg></svg></button></div></div>`
      expect(document.querySelector("svg")?.matches(selector ?? "")).toBe(
        mirrored
      )
    }
  )
})

const ColorHostMsg = UiSchema.TaggedEnum({ Set: { value: Schema.String } })
const ColorHost = Html.component({
  name: "ColorHost",
  model: Schema.Struct({ value: Schema.String }),
  message: ColorHostMsg
}).make({
  init: () => ({ value: "oklch(0.46 0.16 260)" }),
  update: { Set: (_, { value }) => ({ value }) },
  view: (h, model) =>
    ColorPicker(h, {
      props: {
        label: "Brand color",
        value: model.value,
        contrastAgainst: "#ffffff"
      },
      onEmit: {
        ValueChanged: ({ oklch }) => ColorHostMsg.Set({ value: oklch })
      }
    })
})

describe("ColorPicker", () => {
  it("clamps OKLCH sliders to sRGB gamut, updates hex, computes WCAG contrast, and passes a11y + SSR", () =>
    runPlay(
      Effect.gen(function* () {
        yield* checkServer(ColorHost, {})

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ColorHost, {})
            yield* checkAccessibleNames(play)

            const lightness = HtmlLocator.role("slider", {
              name: "Brand color Lightness"
            })
            const hexInput = HtmlLocator.role("textbox", {
              name: "Brand color hex value"
            })

            yield* play.keydown(lightness, "ArrowRight")
            yield* play
              .expect(lightness)
              .toHaveAttribute("aria-valuenow", "0.51")

            yield* play.type(lightness, "0.65")
            yield* play
              .expect(lightness)
              .toHaveAttribute("aria-valuenow", "0.65")

            yield* play.type(hexInput, "#000000")
            yield* play.expect(hexInput).toHaveValue("#000000")

            // Partial invalid draft stays editable with aria-invalid="true" and reverts on Escape
            yield* play.type(hexInput, "#00")
            yield* play.expect(hexInput).toHaveValue("#00")
            yield* play.expect(hexInput).toHaveAttribute("aria-invalid", "true")
            yield* play.keydown(hexInput, "Escape")
            yield* play.expect(hexInput).toHaveValue("#000000")
          })
        )
      })
    ))

  it("sends the chosen color as OKLCH and as hex", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ColorPicker, {
            label: "Brand color",
            value: "oklch(0.6 0 0)"
          })
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Brand color hex value" }),
            "#ffffff"
          )
          expect(play.root.emitted).toMatchObject([
            { oklch: "oklch(1 0 0)", hex: "#ffffff" }
          ])
        })
      )
    ))

  it.each(["tomato", ""])(
    "stores nothing for %j until the user picks a color",
    (value) =>
      runPlay(
        Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ColorPicker, {
              label: "Brand color",
              value
            })
            const slider = (name: string) =>
              HtmlLocator.role("slider", { name: `Brand color ${name}` })
            const hex = HtmlLocator.role("textbox", {
              name: "Brand color hex value"
            })
            const emitted = () => play.root.emitted.length
            const blue = formatHex({ l: 0.5, c: 0.14, h: 260, alpha: 1 })
            yield* play.expect(hex).toHaveValue(blue)
            yield* play.fire(hex, "blur", {})
            yield* play.keydown(hex, "Enter")

            // The sliders build on each other, and nothing is stored yet.
            yield* play.keydown(slider("Lightness"), "ArrowRight")
            yield* play.keydown(slider("Hue"), "Home")
            yield* play
              .expect(slider("Lightness"))
              .toHaveAttribute("aria-valuenow", "0.55")
            yield* play
              .expect(slider("Hue"))
              .toHaveAttribute("aria-valuenow", "0")
            yield* play.keydown(slider("Chroma"), "PageDown")
            yield* play
              .expect(slider("Chroma"))
              .toHaveAttribute("aria-valuenow", "0.1")
            yield* play.keydown(slider("Chroma"), "PageUp")
            yield* play
              .expect(slider("Chroma"))
              .toHaveAttribute("aria-valuenow", "0.14")
            expect(emitted()).toBe(0)

            yield* play.keydown(hex, "Escape")
            yield* play.expect(hex).toHaveValue(blue)
            yield* play.keydown(hex, "Enter")
            expect(emitted()).toBe(0)

            yield* play.keydown(slider("Lightness"), "ArrowRight")
            yield* play.keydown(slider("Lightness"), "Enter")
            expect(play.root.emitted).toMatchObject([
              { oklch: "oklch(0.55 0.14 260)" }
            ])

            // A pointer stores the color when it is released.
            yield* play.type(slider("Lightness"), "0.4")
            expect(emitted()).toBe(1)
            yield* play.fire(slider("Lightness"), "change", { value: "0.4" })
            expect(play.root.emitted.at(-1)).toMatchObject({
              oklch: "oklch(0.4 0.14 260)"
            })

            yield* play.type(hex, "#ffffff")
            expect(play.root.emitted.at(-1)).toMatchObject({ hex: "#ffffff" })
            expect(emitted()).toBe(3)
          })
        )
      )
  )

  it.each([{ values: ["#ff0000"] }, { values: ["#ff0000", ""] }])(
    "drops an unsaved color when value changes to $values",
    ({ values }) =>
      runPlay(
        Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ColorPicker, {
              label: "Brand color",
              value: ""
            })
            const lightness = HtmlLocator.role("slider", {
              name: "Brand color Lightness"
            })
            const hex = HtmlLocator.role("textbox", {
              name: "Brand color hex value"
            })
            yield* play.keydown(lightness, "ArrowRight")
            for (const value of values) {
              play.root.setProps({ label: "Brand color", value })
              yield* TestHost.settle
            }
            yield* play.fire(hex, "blur", {})
            yield* play.fire(lightness, "change", { value: "0.55" })
            expect(play.root.emitted).toEqual([])
          })
        )
      )
  )

  it("keeps a hue between 359 and 360 inside the slider's range", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ColorPicker, {
            label: "Brand color",
            value: "oklch(0.6 0.2 359.6)"
          })
          const hue = HtmlLocator.role("slider", { name: "Brand color Hue" })
          yield* play.expect(hue).toHaveAttribute("aria-valuemax", "359")
          yield* play.expect(hue).toHaveAttribute("aria-valuenow", "359")
          yield* play.expect(hue).toHaveValue("359")
        })
      )
    ))
})

describe("Command", () => {
  it("shows an ungrouped item whose value looks like a group's key", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Command, {
            open: true,
            label: "Commands",
            items: [
              { value: "group-Git", label: "Group settings" },
              { value: "push", label: "Push", group: "Git" }
            ]
          })
          yield* play.expect(HtmlLocator.role("option")).toHaveCount(2)
        })
      )
    ))
})

describe("fuzzyMatch", () => {
  it.each([
    ["ΟΔΟΣ", "ΟΔΟΣ", [{ start: 0, end: 4 }]],
    ["οδος", "ΟΔΟΣ", [{ start: 0, end: 4 }]],
    ["οδοσ", "η οδος", [{ start: 2, end: 6 }]],
    ["𐐀", "𐐀", [{ start: 0, end: 2 }]],
    [
      "🚀d",
      "🚀 Ship deploy",
      [
        { start: 0, end: 2 },
        { start: 8, end: 9 }
      ]
    ]
  ])("finds %s in %s", (query, candidate, ranges) => {
    expect(fuzzyMatch(query, candidate)?.ranges).toEqual(ranges)
  })
})

describe("TriggerMenu", () => {
  it.each([
    ["@src/app", { trigger: "@", query: "src/app", rangeStart: 0 }],
    ["see /docs/#top", { trigger: "/", query: "docs/#top", rangeStart: 4 }],
    ["a@b.com", undefined],
    ["see https://a.com", undefined]
  ])("reads the trigger at the start of the word in %s", (text, expected) => {
    expect(detectTrigger(text, text.length)).toEqual(
      expected && { ...expected, rangeEnd: text.length }
    )
  })

  it("stays closed after Escape until the text before the caret changes", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const props = {
            label: "Message",
            text: "@a",
            caret: 2,
            suggestions: [{ value: "alice", label: "Alice" }]
          }
          const play = yield* HtmlPlay.make(TriggerMenu, props)
          const option = HtmlLocator.role("option")
          yield* play.expect(option).toHaveCount(1)
          yield* play.keydown(
            HtmlLocator.role("combobox", { name: "Message" }),
            "Escape"
          )
          yield* play.expect(option).toHaveCount(0)

          play.root.setProps({ ...props, text: "@a, hi" })
          yield* play.expect(option).toHaveCount(0)

          play.root.setProps({ ...props, text: "/a" })
          yield* play.expect(option).toHaveCount(1)
        })
      )
    ))
})

describe("TreeChecked with disabled nodes", () => {
  it.each([
    ["disabled leaves", [{ value: "x", label: "x", disabled: true }]],
    [
      "a nested branch of disabled leaves",
      [
        {
          value: "inner",
          label: "inner",
          children: [{ value: "x", label: "x", disabled: true }]
        }
      ]
    ]
  ])("checks and unchecks a parent beside a branch of %s", (_, children) => {
    const tree = [
      {
        value: "root",
        label: "root",
        children: [
          { value: "a", label: "a" },
          { value: "grp", label: "grp", children }
        ]
      }
    ]
    const checked = toggleTreeNodeCheck(tree, new Set(), "root")
    expect([...checked]).toEqual(["a"])
    const states = computeTreeCheckStates(tree, checked)
    expect(states.get("root")).toBe(true)
    expect(states.get("grp")).toBe(false)
    expect(states.get("x")).toBe(false)
    expect([...toggleTreeNodeCheck(tree, checked, "root")]).toEqual([])
  })
})

describe("IME-safe Enter handling across text-input widgets", () => {
  it("ignores Enter while composing in InlineEdit, TokenInput, Command, and TriggerMenu", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const inline = yield* HtmlPlay.make(InlineEdit, {
            label: "Title",
            value: "Initial"
          })
          yield* inline.click(HtmlLocator.role("button"))
          const title = HtmlLocator.role("textbox")
          yield* inline.type(title, "東京")
          yield* inline.keydown(title, "Enter", { composing: true })
          yield* inline.expectIgnored()
          yield* inline.keydown(title, "Enter", { composing: false })
          expect(inline.root.emitted).toEqual([
            InlineEditEvents.Committed({ value: "東京" })
          ])

          const tokens = yield* HtmlPlay.make(TokenInput, {
            label: "Tags",
            tokens: []
          })
          const tags = HtmlLocator.role("textbox")
          yield* tokens.type(tags, "設計")
          yield* tokens.keydown(tags, "Enter", { composing: true })
          yield* tokens.expectIgnored()
          yield* tokens.keydown(tags, "Enter", { composing: false })
          expect(tokens.root.emitted).toEqual([
            TokenInputEvents.TokensChanged({ tokens: ["設計"] })
          ])

          const command = yield* HtmlPlay.make(Command, {
            open: true,
            label: "Commands",
            items: [{ value: "deploy", label: "Deploy" }]
          })
          const combobox = HtmlLocator.role("combobox")
          yield* command.keydown(combobox, "Enter", { composing: true })
          yield* command.expectIgnored()
          yield* command.keydown(combobox, "Enter", { composing: false })
          expect(command.root.emitted).toEqual([
            CommandEvents.Selected({ value: "deploy" }),
            CommandEvents.RequestedClose()
          ])

          const trigger = yield* HtmlPlay.make(TriggerMenu, {
            label: "Message",
            text: "@al",
            caret: 3,
            suggestions: [{ value: "alice", label: "Alice" }]
          })
          yield* trigger.keydown(combobox, "Enter", { composing: true })
          yield* trigger.expectIgnored()
          yield* trigger.keydown(combobox, "Enter", { composing: false })
          expect(trigger.root.emitted).toEqual([
            TriggerMenuEvents.SuggestionApplied({
              trigger: "@",
              value: "alice",
              text: "@alice ",
              caret: 7
            })
          ])
        })
      )
    ))
})
