import type { Component, View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Slider as SliderPrimitive } from "effect/ui/kit"
import { cn } from "@/lib/utils"

type SliderParts = Component.Headless.Parts<typeof SliderPrimitive>

interface ClassOption {
  readonly class?: string | undefined
}

/** The outer element, `role="group"`. Use it inside `SliderPrimitive`'s `view` for custom layouts. */
export const SliderRoot = <Msg>(
  h: Html.H<Msg>,
  slider: SliderParts,
  options: ClassOption = {}
) =>
  slider
    .root(
      h.div.class(
        cn(
          "data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full",
          options.class
        )
      )
    )
    .attr("data-slot", "slider")

/** The area that takes pointer presses. Draw the track and the thumbs inside it. */
export const SliderControl = <Msg>(
  h: Html.H<Msg>,
  slider: SliderParts,
  options: ClassOption = {}
) =>
  slider
    .control(
      h.div.class(
        cn(
          "data-vertical:min-h-40 relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-44 data-vertical:w-auto data-vertical:flex-col",
          options.class
        )
      )
    )
    .attr("data-slot", "slider-control")

/** The rail. Draw `SliderRange` inside it. */
export const SliderTrack = <Msg>(
  h: Html.H<Msg>,
  slider: SliderParts,
  options: ClassOption = {}
) =>
  slider
    .track(
      h.div.class(
        cn(
          "bg-muted rounded-full data-horizontal:h-1 data-horizontal:w-full data-vertical:h-full data-vertical:w-1 relative grow overflow-hidden select-none data-horizontal:w-full data-vertical:h-full",
          options.class
        )
      )
    )
    .attr("data-slot", "slider-track")

/** The filled part of the track, up to the thumb or between two thumbs. */
export const SliderRange = <Msg>(
  h: Html.H<Msg>,
  slider: SliderParts,
  options: ClassOption = {}
) =>
  slider
    .indicator(
      h.div.class(
        cn(
          "bg-primary absolute select-none data-[orientation=horizontal]:inset-y-0 data-[orientation=horizontal]:left-(--slider-indicator-start) data-[orientation=horizontal]:w-(--slider-indicator-size) data-[orientation=vertical]:inset-x-0 data-[orientation=vertical]:bottom-(--slider-indicator-start) data-[orientation=vertical]:h-(--slider-indicator-size)",
          options.class
        )
      )
    )
    .attr("data-slot", "slider-range")

/**
 * A thumb, with its hidden range input. `index` picks the value it shows, and
 * `inputAttrs` go on the input, such as its `aria-label` and `name`.
 *
 * `SliderThumb(h, slider, { index: 0, inputAttrs: { "aria-label": "Minimum" } })`
 */
export const SliderThumb = <Msg>(
  h: Html.H<Msg>,
  slider: SliderParts,
  options: ClassOption & {
    readonly index?: number | undefined
    readonly inputAttrs?:
      Readonly<Record<string, string | undefined>> | undefined
    /** The range input to use, such as a `Field`'s control: `field.control(h.input)`. */
    readonly input?: ReturnType<Html.H<Msg>["input"]["attrs"]> | undefined
  } = {}
) =>
  slider
    .thumb({
      element: h.span.class(
        cn(
          // Lined up with the edges, as Radix does: at 0% the thumb starts at
          // the left of the track, and at 100% it ends at the right.
          "border-ring ring-ring/50 relative size-3 rounded-full border bg-white transition-[color,box-shadow] after:absolute after:-inset-2 hover:ring-3 focus-visible:ring-3 focus-visible:outline-hidden active:ring-3 absolute block shrink-0 select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[orientation=horizontal]:left-(--slider-thumb-position) data-[orientation=horizontal]:-translate-x-(--slider-thumb-position) data-[orientation=vertical]:bottom-(--slider-thumb-position) data-[orientation=vertical]:translate-y-(--slider-thumb-position)",
          options.class
        )
      ),
      input: (options.input ?? h.input).attrs(options.inputAttrs ?? {}),
      index: options.index
    })
    .attr("data-slot", "slider-thumb")

/** The current value as text, an `<output>`. */
export const SliderValue = <Msg>(
  h: Html.H<Msg>,
  slider: SliderParts,
  options: ClassOption = {}
) =>
  slider
    .value(
      h.output.class(
        cn("text-muted-foreground text-sm tabular-nums", options.class)
      )
    )
    .attr("data-slot", "slider-value")

/**
 * A slider, styled as shadcn/ui's: one thumb for a number `value`, one per
 * entry for an array. Name each thumb with `thumbLabels`.
 *
 * ```ts
 * Slider(h, {
 *   props: { value: model.volume, max: 100, step: 1 },
 *   thumbLabels: ["Volume"],
 *   onEmit: {
 *     Moved: ({ value }) => Message.MovedVolume({ value: value as number }),
 *     Committed: () => undefined
 *   }
 * })
 * ```
 */
export const Slider = <Msg>(
  h: Html.H<Msg>,
  options: View.Child.Options<
    typeof SliderPrimitive.props.Type,
    typeof SliderPrimitive.events.Type,
    NoInfer<Msg>
  > & {
    readonly class?: string | undefined
    /** The `aria-label` of each thumb's input, by index. */
    readonly thumbLabels?: ReadonlyArray<string> | undefined
    /** The form field name every thumb submits under. */
    readonly name?: string | undefined
  }
) => {
  const { class: className, name, thumbLabels, ...child } = options
  const count = Array.isArray(child.props.value) ? child.props.value.length : 1
  return SliderPrimitive(h, {
    ...child,
    view: (slider) =>
      SliderRoot(h, slider, { class: className }).children(
        SliderControl(h, slider).children(
          SliderTrack(h, slider).children(SliderRange(h, slider)),
          Array.from({ length: count }, (_, index) =>
            SliderThumb(h, slider, {
              index,
              inputAttrs: { "aria-label": thumbLabels?.[index], name }
            }).key(String(index))
          )
        )
      )
  })
}
