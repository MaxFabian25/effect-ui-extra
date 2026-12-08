import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"

const DENSITY_ITEMS = [
  { value: "default", label: "Default" },
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" }
] as const

const BrokenRadioMessage = UiSchema.TaggedEnum({
  Picked: { value: Schema.String }
})

const stepValue = (current: string, delta: 1 | -1): string => {
  const index = DENSITY_ITEMS.findIndex((item) => item.value === current)
  const start = index === -1 ? 0 : index
  const nextIndex =
    (start + delta + DENSITY_ITEMS.length) % DENSITY_ITEMS.length
  return DENSITY_ITEMS[nextIndex]?.value ?? "default"
}

/**
 * Known-broken radio group reproducing the #21 blueprint defect: arrow keys
 * change the selected radio (`aria-checked` and `tabindex`), but never move
 * keyboard focus to the newly selected radio. `effect-ui-extra/a11y` flags
 * `keyboard-arrow-horizontal-forward` and `keyboard-arrow-down`.
 */
export const BrokenRadioGroup = Html.component({
  name: "BrokenRadioGroup",
  model: Schema.String,
  message: BrokenRadioMessage
}).make({
  init: () => "comfortable",
  update: {
    Picked: (_, { value }) => value
  },
  view: (h, selected) =>
    h.div
      .attrs({
        role: "radiogroup",
        "aria-label": "Density",
        "data-slot": "radio-group",
        "data-planted-defect": "radio-group"
      })
      .class("grid w-auto gap-2")
      .children(
        DENSITY_ITEMS.map((item) => {
          const isChecked = selected === item.value
          return h.button
            .key(item.value)
            .attrs({
              type: "button",
              role: "radio",
              "aria-checked": isChecked ? "true" : "false",
              tabindex: isChecked ? "0" : "-1"
            })
            .class(
              "flex items-center gap-2 rounded-md text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            )
            .on("click", BrokenRadioMessage.Picked({ value: item.value }))
            .on("keydown", (event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                return BrokenRadioMessage.Picked({
                  value: stepValue(selected, 1)
                })
              }
              if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                return BrokenRadioMessage.Picked({
                  value: stepValue(selected, -1)
                })
              }
              return undefined
            })
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class(
                  cn(
                    "border-input flex size-4 shrink-0 items-center justify-center rounded-full border",
                    isChecked ? "border-primary bg-primary" : "bg-transparent"
                  )
                )
                .children(
                  isChecked
                    ? h.span.class("bg-primary-foreground size-2 rounded-full")
                    : undefined
                ),
              h.span.children(item.label)
            )
        })
      )
})
