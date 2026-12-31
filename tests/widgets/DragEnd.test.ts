import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  AreaPicker,
  ImageCropper,
  Resizable,
  ScrollPicker,
  TimeInput
} from "../../src/widgets/index.js"

const press = { button: 0, pointerId: 1, x: 100, y: 100 }

const areaPicker = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(AreaPicker, { label: "Focus" })
  yield* play.fire(Locator.attr("data-area-picker", ""), "pointerdown", press)
  return () => play.root.model()?.drag
})

const imageCropper = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(ImageCropper, {
    label: "Photo",
    src: "photo.png",
    alt: "",
    imageWidth: 200,
    imageHeight: 100
  })
  yield* play.fire(HtmlLocator.role("application"), "pointerdown", press)
  return () => play.root.model()?.drag
})

const resizable = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(Resizable, {
    panes: [
      { id: "a", label: "A" },
      { id: "b", label: "B" }
    ],
    sizes: [50, 50]
  })
  yield* play.fire(HtmlLocator.role("separator"), "pointerdown", press)
  return () => play.root.model()?.drag
})

const scrollPicker = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(ScrollPicker, {
    label: "Wheel",
    options: [
      { value: "a", label: "a" },
      { value: "b", label: "b" }
    ]
  })
  yield* play.fire(HtmlLocator.role("listbox"), "pointerdown", press)
  return () => play.root.model()?.drag
})

const timeInput = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(TimeInput, {
    label: "Start",
    value: "10:30"
  })
  yield* play.fire(
    HtmlLocator.role("spinbutton", { name: "Minute" }),
    "pointerdown",
    press
  )
  return () => play.root.model()?.drag
})

const ends = {
  "the pointer is released outside the widget": TestGlobalEvents.fire(
    "document",
    "pointerup",
    { pointerId: 1 }
  ),
  "the browser cancels the pointer": TestGlobalEvents.fire(
    "document",
    "pointercancel",
    { pointerId: 1 }
  ),
  "the window loses focus": TestGlobalEvents.fire("window", "blur")
}

describe.each([
  ["AreaPicker", areaPicker],
  ["ImageCropper", imageCropper],
  ["Resizable", resizable],
  ["ScrollPicker", scrollPicker],
  ["TimeInput", timeInput]
] as const)("a drag in %s", (_, start) => {
  it.each(Object.entries(ends))("ends when %s", (_when, end) =>
    Effect.gen(function* () {
      const drag = yield* start
      yield* TestHost.settle
      for (const type of ["pointerup", "pointercancel"] as const)
        yield* TestGlobalEvents.fire("document", type, { pointerId: 2 })
      yield* TestHost.settle
      expect(drag()).toMatchObject({ pointerId: 1 })

      yield* end
      yield* TestHost.settle
      expect(drag()).toBeNull()
    }).pipe(
      Effect.provide(Layer.merge(TestHost.layer(), TestGlobalEvents.layer)),
      Effect.scoped,
      Effect.runPromise
    )
  )
})
