import { UiSchema } from "effect/ui"
import { DirectionProvider, Slider, Tabs, Toolbar } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"

const TabsMsg = UiSchema.TaggedEnum({ Selected: { value: Schema.String } })
export const TabsDemo = Html.component({
  name: "TabsDemo",
  props: Schema.Struct({
    direction: Schema.Literals(["ltr", "rtl"]),
    orientation: Schema.optional(Schema.Literals(["horizontal", "vertical"]))
  }),
  model: Schema.String,
  message: TabsMsg
}).make({
  init: () => "overview",
  update: { Selected: (_, { value }) => value },
  view: (h, tab) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        Tabs(h, {
          props: {
            value: tab,
            orientation: h.props.orientation,
            tabs: [
              { value: "overview" },
              { value: "projects" },
              { value: "settings" }
            ]
          },
          onEmit: { Selected: ({ value }) => TabsMsg.Selected({ value }) },
          view: (tabs) =>
            tabs
              .root(h.div)
              .children(
                tabs
                  .list(h.div)
                  .children(
                    tabs
                      .tab({ element: h.button, value: "overview" })
                      .children("Overview"),
                    tabs
                      .tab({ element: h.button, value: "projects" })
                      .children("Projects"),
                    tabs
                      .tab({ element: h.button, value: "settings" })
                      .children("Settings")
                  ),
                tabs
                  .panel({ element: h.div, value: "overview" })
                  ?.children("Overview body"),
                tabs
                  .panel({ element: h.div, value: "projects" })
                  ?.children("Projects body"),
                tabs
                  .panel({ element: h.div, value: "settings" })
                  ?.children("Settings body")
              )
        })
    })
})

export const ToolbarDemo = Html.component({
  name: "ToolbarDemo",
  props: Schema.Struct({
    direction: Schema.Literals(["ltr", "rtl"]),
    orientation: Schema.optional(Schema.Literals(["horizontal", "vertical"]))
  }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        Toolbar(h, {
          props: {
            orientation: h.props.orientation,
            items: [
              { value: "bold" },
              { value: "italic" },
              { value: "underline" }
            ]
          },
          view: (tb) =>
            tb
              .root(h.div.attr("aria-label", "Formatting"))
              .children(
                tb
                  .button({ element: h.button, value: "bold" })
                  .children("Bold"),
                tb
                  .button({ element: h.button, value: "italic" })
                  .children("Italic"),
                tb
                  .button({ element: h.button, value: "underline" })
                  .children("Underline")
              )
        })
    })
})

const SliderMsg = UiSchema.TaggedEnum({ Moved: { value: Schema.Finite } })
export const SliderDemo = Html.component({
  name: "SliderDemo",
  props: Schema.Struct({
    direction: Schema.Literals(["ltr", "rtl"]),
    orientation: Schema.optional(Schema.Literals(["horizontal", "vertical"]))
  }),
  model: Schema.Finite,
  message: SliderMsg
}).make({
  init: () => 50,
  update: { Moved: (_, { value }) => value },
  view: (h, value) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        Slider(h, {
          props: {
            value,
            min: 0,
            max: 100,
            step: 5,
            orientation: h.props.orientation
          },
          onEmit: {
            Moved: ({ value: next }) => {
              const first: unknown = Array.isArray(next) ? next[0] : next
              return SliderMsg.Moved({
                value: typeof first === "number" ? first : 0
              })
            },
            Committed: () => undefined
          },
          view: (sl) =>
            sl.root(h.div).children(
              sl.control(h.div).children(
                sl.track(h.div).children(
                  sl.indicator(h.div),
                  sl.thumb({
                    element: h.div,
                    input: h.input.attr("aria-label", "Volume")
                  })
                )
              )
            )
        })
    })
})
