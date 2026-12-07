import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Combobox } from "effect/ui/kit"
import { Icon } from "@/lib/icon"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { CheckIcon, ChevronDownIcon, XIcon } from "@/lib/icons"

/**
 * The root: owns the filtering, the keyboard, focus and placement. The open
 * state, the value and the input's text live in your Model. Draw the parts
 * below in its `view`, and draw `combobox.items`, the filtered list.
 */
export { Combobox }

export type ComboboxParts = Component.Headless.Parts<typeof Combobox>

interface ClassOption {
  readonly class?: string | undefined
}

const groupClass =
  "group/input-group border-input dark:bg-input/30 has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-ring/50 has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[[data-slot][aria-invalid=true]]:border-destructive dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40 has-disabled:bg-input/50 dark:has-disabled:bg-input/80 h-8 rounded-lg border transition-colors in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-disabled:opacity-50 has-[[data-slot=input-group-control]:focus-visible]:ring-3 has-[[data-slot][aria-invalid=true]]:ring-3 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5 relative flex w-auto min-w-0 items-center outline-none"

// The trigger and the clear button are shadcn/ui's `InputGroupButton`s: ghost, icon-xs.
const iconButtonClass = cn(
  buttonVariants({ variant: "ghost", size: "icon-xs" }),
  "gap-2 text-sm size-6 rounded-[calc(var(--radius)-3px)] p-0 has-[>svg]:p-0 flex items-center shadow-none"
)

const addonClass =
  "text-muted-foreground h-auto gap-2 py-1.5 text-sm font-medium group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-[calc(var(--radius)-5px)] [&>svg:not([class*='size-'])]:size-4 pr-2 has-[>button]:mr-[-0.3rem] has-[>kbd]:mr-[-0.15rem] order-last flex cursor-text items-center justify-center select-none"

/**
 * The input with its toggle button, and a clear button while it has a value.
 * Name it with `aria-label`, or a label pointing at the `id` prop.
 *
 * `ComboboxInput(h, combobox, { showClear: true }).attrs({ placeholder: "Select a framework", "aria-label": "Framework" })`
 */
export const ComboboxInput = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption & {
    readonly showClear?: boolean | undefined
    readonly inputClass?: string | undefined
  } = {}
) =>
  combobox
    .input(
      h.input.class(
        cn(
          "dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 disabled:bg-input/50 dark:disabled:bg-input/80 h-8 rounded-lg border bg-transparent px-2.5 py-1 text-base transition-colors file:h-6 file:text-sm file:font-medium focus-visible:ring-3 aria-invalid:ring-3 md:text-sm rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent w-full min-w-0 flex-1 outline-none placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50",
          options.inputClass
        )
      )
    )
    .attr("data-slot", "combobox-input")
    .forward((input) =>
      combobox
        .inputGroup(h.div.class(cn(groupClass, options.class)))
        .attr("data-slot", "combobox-input-group")
        .children(
          input,
          h.div
            .class(addonClass)
            .attrs({
              role: "group",
              "data-slot": "input-group-addon",
              "data-align": "inline-end"
            })
            .children(
              options.showClear === true
                ? combobox
                    .clear({ element: h.button.class(cn(iconButtonClass, "")) })
                    ?.attr("data-slot", "combobox-clear")
                    .children(Icon(h, XIcon, { class: "pointer-events-none" }))
                : null,
              combobox
                .trigger(
                  h.button.class(
                    cn(
                      iconButtonClass,
                      "[&_svg:not([class*='size-'])]:size-4 group-has-[[data-slot=combobox-clear]]/input-group:hidden"
                    )
                  )
                )
                .attr("data-slot", "combobox-trigger")
                .children(
                  combobox.icon(h.span.class("flex")).children(
                    Icon(h, ChevronDownIcon, {
                      class: "text-muted-foreground size-4 pointer-events-none"
                    })
                  )
                )
            )
        )
    )

/**
 * The popup with its list, placed under the input and as wide as it. Chain
 * the items, and a `ComboboxEmpty`, on the result.
 */
export const ComboboxContent = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption = {}
) =>
  combobox
    .list(
      h.div.class(
        "no-scrollbar max-h-[min(calc(--spacing(72)---spacing(9)),calc(var(--available-height)---spacing(9)))] scroll-py-1 overflow-y-auto p-1 data-empty:p-0 overflow-y-auto overscroll-contain"
      )
    )
    .attr("data-slot", "combobox-list")
    .forward((list) =>
      combobox
        .positioner(
          h.div.class(
            "my-1 overflow-visible border-0 bg-transparent p-0 text-inherit outline-none"
          )
        )
        .children(
          combobox
            .popup(
              h.div.class(
                cn(
                  "bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 *:data-[slot=input-group]:bg-input/30 *:data-[slot=input-group]:border-input/30 max-h-72 min-w-36 overflow-hidden rounded-lg shadow-md ring-1 duration-100 *:data-[slot=input-group]:m-1 *:data-[slot=input-group]:mb-0 *:data-[slot=input-group]:h-8 *:data-[slot=input-group]:shadow-none data-[side=inline-start]:slide-in-from-right-2 data-[side=inline-end]:slide-in-from-left-2 group/combobox-content relative z-50 max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-[calc(var(--anchor-width)+--spacing(7))] origin-(--transform-origin) data-[chips=true]:min-w-(--anchor-width)",
                  options.class
                )
              )
            )
            .attr("data-slot", "combobox-content")
            .children(list)
        )
    )

/**
 * An option, with a check while it's selected. Its value must be in the
 * root's `items`: `ComboboxItem(h, combobox, { value: item.value }).children(item.label)`.
 */
export const ComboboxItem = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption & { readonly value: string }
) =>
  combobox
    .item({
      element: h.div.class(
        cn(
          "data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground gap-2 rounded-md py-1 pr-8 pl-1.5 text-sm [&_svg:not([class*='size-'])]:size-4 relative flex w-full cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
          options.class
        )
      ),
      value: options.value
    })
    .attr("data-slot", "combobox-item")
    .forward((item) =>
      item.children(
        combobox
          .itemIndicator({
            element: h.span.class(
              "pointer-events-none absolute right-2 flex size-4 items-center justify-center"
            ),
            value: options.value
          })
          ?.children(Icon(h, CheckIcon, { class: "pointer-events-none" }))
      )
    )

/** What the list shows while nothing matches: `ComboboxEmpty(h, combobox).children("No framework found.")`. */
export const ComboboxEmpty = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption = {}
) =>
  combobox
    .empty(
      h.div.class(
        cn(
          "text-muted-foreground hidden w-full justify-center py-2 text-center text-sm group-data-empty/combobox-content:flex empty:hidden",
          options.class
        )
      )
    )
    .attr("data-slot", "combobox-empty")

/** Items under a `ComboboxLabel`, for the items whose `group` is `group`. */
export const ComboboxGroup = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption & { readonly group: string }
) =>
  combobox
    .group({
      element: h.div.class(cn("", options.class)),
      group: options.group
    })
    .attr("data-slot", "combobox-group")

/** A group's heading. */
export const ComboboxLabel = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption & { readonly group: string }
) =>
  combobox
    .groupLabel({
      element: h.div.class(
        cn("text-muted-foreground px-2 py-1.5 text-xs", options.class)
      ),
      group: options.group
    })
    .attr("data-slot", "combobox-label")

/** A line between items or groups. */
export const ComboboxSeparator = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption = {}
) =>
  combobox
    .separator(h.div.class(cn("bg-border -mx-1 my-1 h-px", options.class)))
    .attr("data-slot", "combobox-separator")

/**
 * With `multiple`: the box around the chips and the input. Put a chip per
 * selected value and a `ComboboxChipsInput` in it.
 */
export const ComboboxChips = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption = {}
) =>
  combobox
    .inputGroup(
      combobox.chips(
        h.div.class(
          cn(
            "dark:bg-input/30 border-input focus-within:border-ring focus-within:ring-ring/50 has-aria-invalid:ring-destructive/20 dark:has-aria-invalid:ring-destructive/40 has-aria-invalid:border-destructive dark:has-aria-invalid:border-destructive/50 flex min-h-8 flex-wrap items-center gap-1 rounded-lg border bg-transparent bg-clip-padding px-2.5 py-1 text-sm transition-colors focus-within:ring-3 has-aria-invalid:ring-3 has-data-[slot=combobox-chip]:px-1 flex flex-wrap items-center",
            options.class
          )
        )
      )
    )
    .attr("data-slot", "combobox-chips")

/** A selected value, with its remove button: `ComboboxChip(h, combobox, { value }).children(label)`. */
export const ComboboxChip = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption & { readonly value: string }
) =>
  combobox
    .chip({
      element: h.div.class(
        cn(
          "bg-muted text-foreground flex h-[calc(--spacing(5.25))] w-fit items-center justify-center gap-1 rounded-sm px-1.5 text-xs font-medium whitespace-nowrap has-data-[slot=combobox-chip-remove]:pr-0 has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:opacity-50",
          options.class
        )
      ),
      value: options.value
    })
    .attr("data-slot", "combobox-chip")
    .forward((chip) =>
      chip.children(
        combobox
          .chipRemove({
            element: h.button.class("-ml-1 opacity-50 hover:opacity-100"),
            value: options.value
          })
          .attr("data-slot", "combobox-chip-remove")
          .children(Icon(h, XIcon, { class: "pointer-events-none" }))
      )
    )

/** The input inside `ComboboxChips`. */
export const ComboboxChipsInput = <Msg>(
  h: Html.H<Msg>,
  combobox: ComboboxParts,
  options: ClassOption = {}
) =>
  combobox
    .input(h.input.class(cn("min-w-16 flex-1 outline-none", options.class)))
    .attr("data-slot", "combobox-chips-input")
