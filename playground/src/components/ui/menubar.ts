import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Menu, Menubar } from "effect/ui/kit"
import {
  type DropdownMenuParts,
  DropdownMenuTrigger,
  menuContent
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

/**
 * The root: one Tab stop for every menu inside it, the arrow keys moving
 * between them. Draw `MenubarRoot` in its `view`, and a `MenubarMenu` per menu
 * inside it, each with its own `key`. Keep which menu is open as one value in
 * your Model.
 */
export { Menubar }

/** One menu of the bar: the kit's `Menu`. Pass `sideOffset: 8` and `alignOffset: -4` for shadcn/ui's placement. */
export { Menu as MenubarMenu }

export type MenubarParts = Component.Headless.Parts<typeof Menubar>

/** A submenu: a `Menu` drawn inside a menu's content. */
export { Menu as MenubarSub }

const look = menuContent({
  slot: "menubar",
  content:
    "bg-popover text-popover-foreground data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 min-w-36 rounded-lg p-1 shadow-md ring-1 duration-100 data-[side=inline-start]:slide-in-from-right-2 data-[side=inline-end]:slide-in-from-left-2 z-50 max-h-(--available-height) origin-(--transform-origin) overflow-x-hidden overflow-y-auto outline-none",
  subContent:
    "bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 ring-foreground/10 min-w-32 rounded-lg p-1 shadow-lg ring-1 duration-100 z-50 max-h-(--available-height) origin-(--transform-origin) overflow-x-hidden overflow-y-auto outline-none",
  label: "px-1.5 py-1 text-sm font-medium data-inset:pl-7",
  item: "focus:bg-accent focus:text-accent-foreground data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 dark:data-[variant=destructive]:focus:bg-destructive/20 data-[variant=destructive]:focus:text-destructive data-[variant=destructive]:*:[svg]:text-destructive! not-data-[variant=destructive]:focus:**:text-accent-foreground gap-1.5 rounded-md px-1.5 py-1 text-sm data-disabled:opacity-50 data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 group/menubar-item relative flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  checkboxItem:
    "focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground gap-1.5 rounded-md py-1 pr-1.5 pl-7 text-sm data-inset:pl-7 relative flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  radioItem:
    "focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground gap-1.5 rounded-md py-1 pr-1.5 pl-7 text-sm data-disabled:opacity-50 data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 relative flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
  checkboxIndicator:
    "left-1.5 size-4 [&_svg:not([class*='size-'])]:size-4 pointer-events-none absolute flex items-center justify-center",
  radioIndicator:
    "left-1.5 size-4 [&_svg:not([class*='size-'])]:size-4 pointer-events-none absolute flex items-center justify-center",
  separator: "bg-border -mx-1 my-1 h-px",
  shortcut:
    "text-muted-foreground group-focus/menubar-item:text-accent-foreground text-xs tracking-widest ml-auto",
  subTrigger:
    "focus:bg-accent focus:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground gap-1.5 rounded-md px-1.5 py-1 text-sm data-inset:pl-7 [&_svg:not([class*='size-'])]:size-4 flex cursor-default items-center outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0"
})

/** A menu's box, under its trigger. Chain the items on it. */
export const MenubarContent = look.Content
export const MenubarGroup = look.Group
export const MenubarLabel = look.Label
export const MenubarItem = look.Item
export const MenubarCheckboxItem = look.CheckboxItem
export const MenubarRadioGroup = look.RadioGroup
export const MenubarRadioItem = look.RadioItem
export const MenubarSeparator = look.Separator
export const MenubarShortcut = look.Shortcut
export const MenubarSubTrigger = look.SubTrigger
export const MenubarSubContent = look.SubContent

interface ClassOption {
  readonly class?: string | undefined
}

/** The bar. Name it with `aria-label`. */
export const MenubarRoot = <Msg>(
  h: Html.H<Msg>,
  menubar: MenubarParts,
  options: ClassOption = {}
) =>
  menubar
    .root(
      h.div.class(
        cn(
          "h-8 gap-0.5 rounded-lg border p-[3px] flex items-center",
          options.class
        )
      )
    )
    .attr("data-slot", "menubar")

/** A menu's button in the bar: `MenubarTrigger(h, menu).children("File")`. */
export const MenubarTrigger = <Msg>(
  h: Html.H<Msg>,
  menu: DropdownMenuParts,
  options: ClassOption = {}
) =>
  DropdownMenuTrigger(h, menu, {
    class: cn(
      "hover:bg-muted aria-expanded:bg-muted rounded-sm px-1.5 py-[2px] text-sm font-medium flex items-center outline-hidden select-none data-popup-open:bg-accent data-popup-open:text-accent-foreground",
      options.class
    )
  }).attr("data-slot", "menubar-trigger")
