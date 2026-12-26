import { Match, Schema } from "effect"
import { Html } from "effect/ui/html"
import { cn } from "@/lib/utils"
import { ComponentA11yResultSchema } from "./a11yTypes.ts"
import {
  BadgeSpecimen,
  BrokenRadioGroupSpecimen,
  ButtonSpecimen,
  CardSpecimen,
  CheckboxSpecimen,
  CleanRadioGroupSpecimen,
  ComboboxSpecimen,
  DialogSpecimen,
  DropdownMenuSpecimen,
  GALLERY_SECTIONS,
  GALLERY_SPECIMENS,
  InputSpecimen,
  MenubarSpecimen,
  SelectSpecimen,
  SliderSpecimen,
  SwitchSpecimen,
  TabsSpecimen,
  ToastTriggerSpecimen
} from "./specimens.ts"
import type { SpecimenId, SpecimenMeta } from "./specimens.ts"
import { StatusIcon } from "./StatusIcon.ts"

export const GalleryPropsSchema = Schema.Struct({
  plantedDefect: Schema.Boolean,
  a11yResults: Schema.NullOr(Schema.Array(ComponentA11yResultSchema)),
  a11yRunning: Schema.Boolean
})

export const Gallery = Html.component({
  name: "Gallery",
  props: GalleryPropsSchema,
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const specimenBadge = (meta: SpecimenMeta) => {
      if (!meta.audited) return undefined
      const result = h.props.a11yResults?.find((entry) => entry.id === meta.id)
      if (result !== undefined) {
        const count = result.violations.length
        const pass = count === 0
        const rules = result.violations.map((item) => item.rule).join(", ")
        return h.span
          .attrs({
            "data-testid": `a11y-badge-${meta.id}`,
            "data-violations": String(count)
          })
          .class(
            cn(
              "inline-flex min-w-0 items-start gap-1 text-xs font-medium tabular-nums",
              pass
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-destructive"
            )
          )
          .children(
            h.span.class("mt-0.5 shrink-0").children(StatusIcon(h, pass, 12)),
            h.span
              .class("min-w-0 break-words")
              .children(
                pass
                  ? "0 violations"
                  : `${count} ${count === 1 ? "violation" : "violations"} · ${rules}`
              )
          )
      }
      if (h.props.a11yRunning) {
        return h.span
          .attrs({ "data-testid": `a11y-badge-${meta.id}` })
          .class("text-muted-foreground text-xs tabular-nums")
          .children("Checking…")
      }
      return undefined
    }

    const renderSpecimen = (id: SpecimenId) =>
      Match.value(id).pipe(
        Match.when("button", () =>
          ButtonSpecimen(h, { key: "button", props: {} })
        ),
        Match.when("badge", () =>
          BadgeSpecimen(h, { key: "badge", props: {} })
        ),
        Match.when("card", () => CardSpecimen(h, { key: "card", props: {} })),
        Match.when("input", () =>
          InputSpecimen(h, { key: "input", props: {} })
        ),
        Match.when("checkbox", () =>
          CheckboxSpecimen(h, { key: "checkbox", props: {} })
        ),
        Match.when("switch", () =>
          SwitchSpecimen(h, { key: "switch", props: {} })
        ),
        Match.when("radio-group", () =>
          h.props.plantedDefect
            ? BrokenRadioGroupSpecimen(h, {
                key: "broken-radio-group",
                props: {}
              })
            : CleanRadioGroupSpecimen(h, {
                key: "clean-radio-group",
                props: {}
              })
        ),
        Match.when("tabs", () => TabsSpecimen(h, { key: "tabs", props: {} })),
        Match.when("select", () =>
          SelectSpecimen(h, { key: "select", props: {} })
        ),
        Match.when("combobox", () =>
          ComboboxSpecimen(h, { key: "combobox", props: {} })
        ),
        Match.when("slider", () =>
          SliderSpecimen(h, { key: "slider", props: {} })
        ),
        Match.when("dialog", () =>
          DialogSpecimen(h, { key: "dialog", props: {} })
        ),
        Match.when("dropdown-menu", () =>
          DropdownMenuSpecimen(h, { key: "dropdown-menu", props: {} })
        ),
        Match.when("menubar", () =>
          MenubarSpecimen(h, { key: "menubar", props: {} })
        ),
        Match.when("toast", () =>
          ToastTriggerSpecimen(h, { key: "toast", props: {} })
        ),
        Match.exhaustive
      )

    return h.div.class("grid min-w-0 gap-8").children(
      GALLERY_SECTIONS.map((section) =>
        h.section
          .key(section.id)
          .attrs({
            id: `section-${section.id}`,
            "aria-labelledby": `heading-${section.id}`
          })
          .class("grid min-w-0 gap-3 scroll-mt-20")
          .children(
            h.h2
              .attr("id", `heading-${section.id}`)
              .class("text-foreground text-sm font-semibold tracking-[-0.01em]")
              .children(section.label),
            h.div
              .class("@container grid gap-5 [&>*]:min-w-0 sm:grid-cols-2")
              .children(
                GALLERY_SPECIMENS.filter(
                  (meta) => meta.section === section.id
                ).map((meta) =>
                  h.figure
                    .key(meta.id)
                    .attr("data-specimen-id", meta.id)
                    .class("flex min-w-0 flex-col gap-2")
                    .children(
                      h.figcaption
                        .class(
                          "flex flex-wrap items-center justify-between gap-2 text-xs"
                        )
                        .children(
                          h.span
                            .class("text-muted-foreground font-medium")
                            .children(meta.label),
                          specimenBadge(meta)
                        ),
                      renderSpecimen(meta.id)
                    )
                )
              )
          )
      )
    )
  }
})
