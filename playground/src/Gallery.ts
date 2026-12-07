import { Match, Schema } from "effect"
import { UiSchema } from "effect/ui"
import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem
} from "@/components/ui/combobox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarRoot,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger
} from "@/components/ui/menubar"
import { RadioGroup } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { toast, ToastProvider } from "@/components/ui/sonner"
import { Switch } from "@/components/ui/switch"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger
} from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { ComponentA11yResultSchema } from "./a11yTypes.ts"
import { BrokenRadioGroup } from "./BrokenRadioGroup.ts"

const GalleryMessage = UiSchema.TaggedEnum({
  SelectedTab: { value: Schema.String },
  SetSelectOpen: { open: Schema.Boolean },
  PickedFruit: { value: Schema.String },
  SetComboOpen: { open: Schema.Boolean },
  TypedCombo: { value: Schema.String },
  PickedFramework: { value: Schema.String },
  ToggledSwitch: { checked: Schema.Boolean },
  ToggledCheckbox: { checked: Schema.Boolean },
  PickedDensity: { value: Schema.String },
  MovedSlider: { value: Schema.Finite },
  SetDialogOpen: { open: Schema.Boolean },
  TypedEmail: { value: Schema.String },
  TypedDisplayName: { value: Schema.String },
  SetMenuOpen: { open: Schema.Boolean },
  SetMenubarOpen: { menu: Schema.NullOr(Schema.String) },
  ClickedToast: {}
})

const FRUITS = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "blueberry", label: "Blueberry" },
  { value: "grapes", label: "Grapes" }
] as const

const FRAMEWORKS = [
  { value: "effect-ui", label: "Effect UI" },
  { value: "astro", label: "Astro" },
  { value: "next", label: "Next.js" },
  { value: "sveltekit", label: "SvelteKit" }
] as const

const MENUBAR_MENUS = ["File", "Edit", "View"] as const

export const Gallery = Html.component({
  name: "Gallery",
  props: Schema.Struct({
    columns: Schema.String,
    plantedDefect: Schema.Boolean,
    a11yResults: Schema.NullOr(Schema.Array(ComponentA11yResultSchema)),
    a11yRunning: Schema.Boolean
  }),
  model: Schema.Struct({
    tab: Schema.String,
    selectOpen: Schema.Boolean,
    fruit: Schema.String,
    comboOpen: Schema.Boolean,
    comboInput: Schema.String,
    framework: Schema.String,
    switchOn: Schema.Boolean,
    checked: Schema.Boolean,
    density: Schema.String,
    slider: Schema.Finite,
    dialogOpen: Schema.Boolean,
    email: Schema.String,
    displayName: Schema.String,
    menuOpen: Schema.Boolean,
    menubarOpen: Schema.NullOr(Schema.String),
    toasts: Schema.Finite
  }),
  message: GalleryMessage
}).make({
  init: () => ({
    tab: "account",
    selectOpen: false,
    fruit: "blueberry",
    comboOpen: false,
    comboInput: "Effect UI",
    framework: "effect-ui",
    switchOn: true,
    checked: true,
    density: "comfortable",
    slider: 60,
    dialogOpen: false,
    email: "",
    displayName: "Ada Lovelace",
    menuOpen: false,
    menubarOpen: null,
    toasts: 0
  }),
  update: {
    SelectedTab: ($, { value }) => $.evolve({ tab: value }),
    SetSelectOpen: ($, { open }) => $.evolve({ selectOpen: open }),
    PickedFruit: ($, { value }) =>
      $.evolve({ fruit: value, selectOpen: false }),
    SetComboOpen: ($, { open }) => $.evolve({ comboOpen: open }),
    TypedCombo: ($, { value }) => $.evolve({ comboInput: value }),
    PickedFramework: ($, { value }) =>
      $.evolve({
        framework: value,
        comboOpen: false,
        comboInput: FRAMEWORKS.find((f) => f.value === value)?.label ?? value
      }),
    ToggledSwitch: ($, { checked }) => $.evolve({ switchOn: checked }),
    ToggledCheckbox: ($, { checked }) => $.evolve({ checked }),
    PickedDensity: ($, { value }) => $.evolve({ density: value }),
    MovedSlider: ($, { value }) => $.evolve({ slider: value }),
    SetDialogOpen: ($, { open }) => $.evolve({ dialogOpen: open }),
    TypedEmail: ($, { value }) => $.evolve({ email: value }),
    TypedDisplayName: ($, { value }) => $.evolve({ displayName: value }),
    SetMenuOpen: ($, { open }) => $.evolve({ menuOpen: open }),
    SetMenubarOpen: ($, { menu }) => $.evolve({ menubarOpen: menu }),
    ClickedToast: ($) =>
      $.evolve({ toasts: $.model.toasts + 1 }).send(
        ToastProvider,
        toast.success({
          id: `saved-${$.model.toasts}`,
          title: "Preset saved",
          description: "The preset code is in the URL."
        })
      )
  },
  view: (h, model) => {
    const badgeIcon = (pass: boolean) =>
      h.svg
        .attrs({
          viewBox: "0 0 16 16",
          width: "12",
          height: "12",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.75",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true"
        })
        .class("shrink-0")
        .children(
          pass
            ? h.path.attr("d", "M3.5 8.5 6.5 11.5 12.5 4.5")
            : h.path.attr("d", "M8 4.5v4M8 11.25h.01")
        )

    const specimenBadge = (id: string) => {
      const result = h.props.a11yResults?.find((entry) => entry.id === id)
      if (result !== undefined) {
        const count = result.violations.length
        const pass = count === 0
        const rules = result.violations.map((item) => item.rule).join(", ")
        return h.span
          .attrs({
            "data-testid": `a11y-badge-${id}`,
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
            h.span.class("mt-0.5 shrink-0").children(badgeIcon(pass)),
            h.span
              .class("min-w-0 break-words")
              .children(
                pass
                  ? "0 violations"
                  : rules.length > 0
                    ? `${count} ${count === 1 ? "violation" : "violations"} · ${rules}`
                    : `${count} ${count === 1 ? "violation" : "violations"}`
              )
          )
      }
      if (h.props.a11yRunning && id !== "badge" && id !== "card") {
        return h.span
          .attrs({ "data-testid": `a11y-badge-${id}` })
          .class("text-muted-foreground text-xs tabular-nums")
          .children("Checking…")
      }
      return undefined
    }

    const specimen = (
      id: string,
      name: string,
      surface: "card" | "background",
      content: View.Children<typeof GalleryMessage.Type, never>
    ) =>
      h.figure
        .key(id)
        .class("flex min-w-0 flex-col gap-2")
        .children(
          h.figcaption
            .class("flex flex-wrap items-center justify-between gap-2 text-xs")
            .children(
              h.span.class("text-muted-foreground font-medium").children(name),
              specimenBadge(id)
            ),
          h.div
            .class(
              surface === "card"
                ? "bg-card text-card-foreground border-border/80 flex min-h-36 flex-1 flex-wrap content-center items-center justify-center gap-3 rounded-xl border p-5"
                : "bg-background text-foreground flex min-h-36 flex-1 flex-wrap content-center items-center justify-center gap-3 py-1"
            )
            .children(...content)
        )

    return h.div.class(h.props.columns).children(
      specimen("button", "Button", "card", [
        Button(h, {}).children("Primary"),
        Button(h, { variant: "secondary" }).children("Secondary"),
        Button(h, { variant: "outline" }).children("Outline"),
        Button(h, { variant: "ghost" }).children("Ghost"),
        Button(h, {
          variant: "destructive",
          class:
            "dark:bg-destructive/10 dark:hover:bg-destructive/20 focus-visible:border-destructive focus-visible:ring-destructive dark:focus-visible:ring-destructive"
        }).children("Delete"),
        Button(h, { variant: "link" }).children("Link")
      ]),
      specimen("badge", "Badge", "card", [
        Badge(h).children("Default"),
        Badge(h, { variant: "secondary" }).children("Secondary"),
        Badge(h, { variant: "outline" }).children("Outline"),
        Badge(h, { variant: "destructive" }).children("Error")
      ]),
      specimen("card", "Card", "background", [
        Card(h, { class: "w-full max-w-xs" }).children(
          CardHeader(h).children(
            CardTitle(h).children("Team plan"),
            CardDescription(h).children("Billed yearly. Cancel at any time.")
          ),
          CardContent(h).children(
            h.p
              .class("text-2xl font-semibold tabular-nums")
              .children("$24 / seat")
          ),
          CardFooter(h, { class: "justify-end gap-2" }).children(
            Button(h, { variant: "outline", size: "sm" }).children("Later"),
            Button(h, { size: "sm" }).children("Upgrade")
          )
        )
      ]),
      specimen("input", "Input", "card", [
        h.div.class("grid w-full max-w-xs gap-1.5").children(
          h.label
            .class("text-sm font-medium")
            .attr("for", "gallery-email")
            .children("Email"),
          Input(h, {
            props: { value: model.email },
            onUpdate: ({ value }) => GalleryMessage.TypedEmail({ value }),
            class: "text-base md:text-sm"
          }).attrs({
            id: "gallery-email",
            name: "email",
            type: "email",
            autocomplete: "email",
            placeholder: "you@example.com"
          })
        )
      ]),
      specimen("checkbox", "Checkbox", "card", [
        h.label.class("flex min-h-11 items-center gap-2.5 text-sm").children(
          Checkbox(h, {
            props: { checked: model.checked },
            attrs: { "aria-label": "Accept terms" },
            onEmit: {
              Toggled: ({ checked }) =>
                GalleryMessage.ToggledCheckbox({ checked })
            }
          }),
          "Accept terms"
        )
      ]),
      specimen("switch", "Switch", "card", [
        h.label.class("flex min-h-11 items-center gap-2.5 text-sm").children(
          Switch(h, {
            props: { checked: model.switchOn },
            onToggle: ({ checked }) => GalleryMessage.ToggledSwitch({ checked })
          }).attr("aria-label", "Send notifications"),
          "Send notifications"
        )
      ]),
      specimen("radio-group", "Radio group", "card", [
        h.props.plantedDefect
          ? BrokenRadioGroup(h, { key: "broken-radio-group" })
          : RadioGroup(h, {
              props: {
                value: model.density,
                items: [
                  { value: "default" },
                  { value: "comfortable" },
                  { value: "compact" }
                ]
              },
              labels: {
                default: "Default",
                comfortable: "Comfortable",
                compact: "Compact"
              },
              attrs: { "aria-label": "Density" },
              class: "w-auto",
              onEmit: {
                Picked: ({ value }) => GalleryMessage.PickedDensity({ value })
              }
            })
      ]),
      specimen("tabs", "Tabs", "card", [
        Tabs(h, {
          props: {
            value: model.tab,
            tabs: [{ value: "account" }, { value: "password" }]
          },
          onEmit: {
            Selected: ({ value }) => GalleryMessage.SelectedTab({ value })
          },
          view: (tabs) =>
            TabsRoot(h, tabs, { class: "w-full max-w-xs" }).children(
              TabsList(h, tabs)
                .attr("aria-label", "Account settings")
                .children(
                  TabsTrigger(h, tabs, { value: "account" }).children(
                    "Account"
                  ),
                  TabsTrigger(h, tabs, { value: "password" }).children(
                    "Password"
                  )
                ),
              TabsContent(h, tabs, { value: "account" })?.children(
                h.p
                  .class("text-muted-foreground pt-2 text-sm leading-relaxed")
                  .children("Manage your profile name and contact email.")
              ),
              TabsContent(h, tabs, { value: "password" })?.children(
                h.p
                  .class("text-muted-foreground pt-2 text-sm leading-relaxed")
                  .children("Update your password and active sessions.")
              )
            )
        })
      ]),
      specimen("select", "Select", "card", [
        Select(h, {
          props: {
            open: model.selectOpen,
            value: model.fruit,
            items: [...FRUITS]
          },
          onEmit: (event) =>
            Match.value(event).pipe(
              Match.tag("RequestedOpen", () =>
                GalleryMessage.SetSelectOpen({ open: true })
              ),
              Match.tag("RequestedClose", () =>
                GalleryMessage.SetSelectOpen({ open: false })
              ),
              Match.tag("Picked", ({ value }) =>
                GalleryMessage.PickedFruit({ value: String(value) })
              ),
              Match.orElse(() => undefined)
            ),
          view: (select) =>
            h.div.children(
              SelectTrigger(h, select, { class: "w-44" })
                .attr("aria-label", "Fruit")
                .children(SelectValue(h, select)),
              SelectContent(h, select).children(
                FRUITS.map((f) =>
                  SelectItem(h, select, { value: f.value })
                    .key(f.value)
                    .children(f.label)
                )
              )
            )
        })
      ]),
      specimen("combobox", "Combobox", "card", [
        Combobox(h, {
          props: {
            open: model.comboOpen,
            inputValue: model.comboInput,
            value: model.framework,
            items: [...FRAMEWORKS]
          },
          onEmit: (event) =>
            Match.value(event).pipe(
              Match.tag("RequestedOpen", () =>
                GalleryMessage.SetComboOpen({ open: true })
              ),
              Match.tag("RequestedClose", () =>
                GalleryMessage.SetComboOpen({ open: false })
              ),
              Match.tag("Picked", ({ value }) =>
                GalleryMessage.PickedFramework({ value: String(value ?? "") })
              ),
              Match.tag("RequestedInputValue", ({ inputValue }) =>
                GalleryMessage.TypedCombo({ value: inputValue })
              ),
              Match.orElse(() => undefined)
            ),
          view: (combobox) =>
            h.div.class("w-52").children(
              ComboboxInput(h, combobox, {
                class: "text-base md:text-sm"
              }).attrs({
                "aria-label": "Framework",
                placeholder: "Choose a framework"
              }),
              ComboboxContent(h, combobox).children(
                combobox.items.map((item) =>
                  ComboboxItem(h, combobox, { value: item.value })
                    .key(item.value)
                    .children(item.label)
                ),
                ComboboxEmpty(h, combobox).children("No matching framework.")
              )
            )
        })
      ]),
      specimen("slider", "Slider", "card", [
        h.div.class("grid w-full max-w-xs gap-2.5").children(
          h.div
            .class("flex justify-between text-sm")
            .children(
              h.span.class("font-medium").children("Volume"),
              h.span
                .class("text-muted-foreground tabular-nums")
                .children(`${model.slider}%`)
            ),
          Slider(h, {
            props: { value: model.slider, max: 100, step: 1 },
            thumbLabels: ["Volume"],
            onEmit: (event) =>
              Match.value(event).pipe(
                Match.tag("Moved", ({ value }) =>
                  GalleryMessage.MovedSlider({ value: Number(value) })
                ),
                Match.orElse(() => undefined)
              )
          })
        )
      ]),
      specimen("dialog", "Dialog", "card", [
        Dialog(h, {
          props: { open: model.dialogOpen },
          onEmit: (event) =>
            Match.value(event).pipe(
              Match.tag("RequestedOpen", () =>
                GalleryMessage.SetDialogOpen({ open: true })
              ),
              Match.tag("RequestedClose", () =>
                GalleryMessage.SetDialogOpen({ open: false })
              ),
              Match.orElse(() => undefined)
            ),
          view: (dialog) =>
            h.div.children(
              Button(h, {
                variant: "outline",
                element: dialog.trigger(h.button)
              }).children("Edit profile"),
              DialogContent(h, dialog).children(
                DialogHeader(h).children(
                  DialogTitle(h, dialog).children("Edit profile"),
                  DialogDescription(h, dialog).children(
                    "Update your display name for this workspace."
                  )
                ),
                h.div.class("grid gap-1.5").children(
                  h.label
                    .class("text-sm font-medium")
                    .attr("for", "dialog-display-name")
                    .children("Display name"),
                  Input(h, {
                    props: { value: model.displayName },
                    onUpdate: ({ value }) =>
                      GalleryMessage.TypedDisplayName({ value }),
                    class: "text-base md:text-sm"
                  }).attrs({
                    id: "dialog-display-name",
                    name: "displayName"
                  })
                ),
                DialogFooter(h, dialog, { showCloseButton: true })
              )
            )
        })
      ]),
      specimen("dropdown-menu", "Dropdown menu", "card", [
        DropdownMenu(h, {
          props: {
            open: model.menuOpen,
            sideOffset: 4,
            items: [
              { value: "profile", label: "Profile" },
              { value: "billing", label: "Billing" },
              { value: "logout", label: "Log out" }
            ]
          },
          onEmit: (event) =>
            Match.value(event).pipe(
              Match.tag("RequestedOpen", () =>
                GalleryMessage.SetMenuOpen({ open: true })
              ),
              Match.tag("RequestedClose", "Picked", () =>
                GalleryMessage.SetMenuOpen({ open: false })
              ),
              Match.orElse(() => undefined)
            ),
          view: (menu) =>
            h.div.children(
              Button(h, {
                variant: "outline",
                element: DropdownMenuTrigger(h, menu)
              }).children("Open menu"),
              DropdownMenuContent(h, menu, { class: "w-44" }).children(
                DropdownMenuLabel(h, menu).children("Account"),
                DropdownMenuItem(h, menu, { value: "profile" }).children(
                  "Profile",
                  DropdownMenuShortcut(h).children("⇧⌘P")
                ),
                DropdownMenuItem(h, menu, { value: "billing" }).children(
                  "Billing"
                ),
                DropdownMenuSeparator(h, menu),
                DropdownMenuItem(h, menu, {
                  value: "logout",
                  variant: "destructive"
                }).children("Log out")
              )
            )
        })
      ]),
      specimen("menubar", "Menubar", "background", [
        Menubar(h, {
          props: {},
          view: (menubar) =>
            MenubarRoot(h, menubar)
              .attr("aria-label", "Editor")
              .children(
                MENUBAR_MENUS.map((name) =>
                  MenubarMenu(h, {
                    key: name,
                    props: {
                      open: model.menubarOpen === name,
                      sideOffset: 8,
                      alignOffset: -4,
                      items: [
                        { value: "new", label: "New" },
                        { value: "open", label: "Open" },
                        { value: "share", label: "Share" }
                      ]
                    },
                    onEmit: (event) =>
                      Match.value(event).pipe(
                        Match.tag("RequestedOpen", () =>
                          GalleryMessage.SetMenubarOpen({ menu: name })
                        ),
                        Match.tag("RequestedClose", "Picked", () =>
                          GalleryMessage.SetMenubarOpen({ menu: null })
                        ),
                        Match.orElse(() => undefined)
                      ),
                    view: (menu) =>
                      h.div.children(
                        MenubarTrigger(h, menu).children(name),
                        MenubarContent(h, menu).children(
                          MenubarItem(h, menu, { value: "new" }).children(
                            "New",
                            MenubarShortcut(h).children("⌘N")
                          ),
                          MenubarItem(h, menu, { value: "open" }).children(
                            "Open"
                          ),
                          MenubarSeparator(h, menu),
                          MenubarItem(h, menu, { value: "share" }).children(
                            "Share"
                          )
                        )
                      )
                  })
                )
              )
        })
      ]),
      specimen("toast", "Toast (sonner)", "card", [
        Button(h, {
          variant: "secondary",
          onPress: GalleryMessage.ClickedToast()
        }).children("Show toast")
      ])
    )
  }
})
