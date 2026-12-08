import { Match, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { ApgPattern } from "effect-ui-extra/a11y"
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
import { BrokenRadioGroup } from "./BrokenRadioGroup.ts"

export const SPECIMEN_CARD_CLASS =
  "bg-card text-card-foreground border-border/80 flex min-h-36 flex-1 flex-wrap content-center items-center justify-center gap-3 rounded-xl border p-5"

export const SPECIMEN_BG_CLASS =
  "bg-background text-foreground flex min-h-36 flex-1 flex-wrap content-center items-center justify-center gap-3 py-1"

export const MENUBAR_APG_NOTE =
  "APG check omitted in TestHost (#21: roving-tabindex-count and menubar-arrow-forward fail before browser mount). Accessible names and markup run live."

const FRUITS = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "blueberry", label: "Blueberry" },
  { value: "grapes", label: "Grapes" }
] as const

const FRAMEWORKS = [
  { value: "effect-ui", label: "Effect UI" },
  { value: "react", label: "React" },
  { value: "svelte", label: "Svelte" },
  { value: "solid", label: "Solid" }
] as const

const MENUBAR_MENUS = ["File", "Edit", "View"] as const

const EmptyMessage = UiSchema.TaggedEnum({
  Noop: {}
})

export const ButtonSpecimen = Html.component({
  name: "SpecimenButton",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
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
    )
})

export const BadgeSpecimen = Html.component({
  name: "SpecimenBadge",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    h.div
      .class(SPECIMEN_CARD_CLASS)
      .children(
        Badge(h).children("Default"),
        Badge(h, { variant: "secondary" }).children("Secondary"),
        Badge(h, { variant: "outline" }).children("Outline"),
        Badge(h, { variant: "destructive" }).children("Error")
      )
})

export const CardSpecimen = Html.component({
  name: "SpecimenCard",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    h.div
      .class(SPECIMEN_BG_CLASS)
      .children(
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
      )
})

const InputMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String }
})

const InputSpecimenPropsSchema = Schema.Struct({
  labelFor: Schema.optional(Schema.String)
})

export const InputSpecimen = Html.component({
  name: "SpecimenInput",
  props: InputSpecimenPropsSchema,
  model: Schema.String,
  message: InputMessage
}).make({
  init: () => "",
  update: { Typed: (_, { value }) => value },
  view: (h, email) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      h.div.class("grid w-full max-w-xs gap-1.5").children(
        h.label
          .class("text-sm font-medium")
          .attr("for", h.props.labelFor ?? "gallery-email")
          .children("Email"),
        Input(h, {
          props: { value: email },
          onUpdate: ({ value }) => InputMessage.Typed({ value }),
          class: "text-base md:text-sm"
        }).attrs({
          id: "gallery-email",
          name: "email",
          type: "email",
          autocomplete: "email",
          placeholder: "you@example.com"
        })
      )
    )
})

const BoolMessage = UiSchema.TaggedEnum({
  Set: { value: Schema.Boolean }
})

export const CheckboxSpecimen = Html.component({
  name: "SpecimenCheckbox",
  model: Schema.Boolean,
  message: BoolMessage
}).make({
  init: () => true,
  update: { Set: (_, { value }) => value },
  view: (h, checked) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      h.label.class("flex min-h-11 items-center gap-2.5 text-sm").children(
        Checkbox(h, {
          props: { checked },
          attrs: { "aria-label": "Accept terms" },
          onEmit: {
            Toggled: ({ checked: next }) => BoolMessage.Set({ value: next })
          }
        }),
        "Accept terms"
      )
    )
})

export const SwitchSpecimen = Html.component({
  name: "SpecimenSwitch",
  model: Schema.Boolean,
  message: BoolMessage
}).make({
  init: () => true,
  update: { Set: (_, { value }) => value },
  view: (h, checked) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      h.label.class("flex min-h-11 items-center gap-2.5 text-sm").children(
        Switch(h, {
          props: { checked },
          onToggle: ({ checked: next }) => BoolMessage.Set({ value: next })
        }).attr("aria-label", "Send notifications"),
        "Send notifications"
      )
    )
})

const StringMessage = UiSchema.TaggedEnum({
  Set: { value: Schema.String }
})

export const CleanRadioGroupSpecimen = Html.component({
  name: "SpecimenRadioGroup",
  model: Schema.String,
  message: StringMessage
}).make({
  init: () => "comfortable",
  update: { Set: (_, { value }) => value },
  view: (h, density) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      RadioGroup(h, {
        props: {
          value: density,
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
          Picked: ({ value }) => StringMessage.Set({ value })
        }
      })
    )
})

export const BrokenRadioGroupSpecimen = Html.component({
  name: "SpecimenBrokenRadioGroup",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    h.div
      .class(SPECIMEN_CARD_CLASS)
      .children(BrokenRadioGroup(h, { key: "broken-radio-group" }))
})

export const TabsSpecimen = Html.component({
  name: "SpecimenTabs",
  model: Schema.String,
  message: StringMessage
}).make({
  init: () => "account",
  update: { Set: (_, { value }) => value },
  view: (h, tab) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      Tabs(h, {
        props: {
          value: tab,
          tabs: [{ value: "account" }, { value: "password" }]
        },
        onEmit: {
          Selected: ({ value }) => StringMessage.Set({ value })
        },
        view: (tabs) =>
          TabsRoot(h, tabs, { class: "w-full max-w-xs" }).children(
            TabsList(h, tabs)
              .attr("aria-label", "Account settings")
              .children(
                TabsTrigger(h, tabs, { value: "account" }).children("Account"),
                TabsTrigger(h, tabs, { value: "password" }).children("Password")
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
    )
})

const SelectMessage = UiSchema.TaggedEnum({
  SetOpen: { open: Schema.Boolean },
  Picked: { value: Schema.String }
})

export const SelectSpecimen = Html.component({
  name: "SpecimenSelect",
  model: Schema.Struct({
    open: Schema.Boolean,
    fruit: Schema.String
  }),
  message: SelectMessage
}).make({
  init: () => ({ open: false, fruit: "blueberry" }),
  update: {
    SetOpen: ($, { open }) => $.evolve({ open }),
    Picked: ($, { value }) => $.evolve({ fruit: value, open: false })
  },
  view: (h, model) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      Select(h, {
        props: {
          open: model.open,
          value: model.fruit,
          items: [...FRUITS]
        },
        onEmit: (event) =>
          Match.value(event).pipe(
            Match.tag("RequestedOpen", () =>
              SelectMessage.SetOpen({ open: true })
            ),
            Match.tag("RequestedClose", () =>
              SelectMessage.SetOpen({ open: false })
            ),
            Match.tag("Picked", ({ value }) =>
              SelectMessage.Picked({ value: String(value) })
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
    )
})

const ComboboxMessage = UiSchema.TaggedEnum({
  SetOpen: { open: Schema.Boolean },
  Typed: { value: Schema.String },
  Picked: { value: Schema.String }
})

export const ComboboxSpecimen = Html.component({
  name: "SpecimenCombobox",
  model: Schema.Struct({
    open: Schema.Boolean,
    input: Schema.String,
    framework: Schema.String
  }),
  message: ComboboxMessage
}).make({
  init: () => ({
    open: false,
    input: "Effect UI",
    framework: "effect-ui"
  }),
  update: {
    SetOpen: ($, { open }) => $.evolve({ open }),
    Typed: ($, { value }) => $.evolve({ input: value }),
    Picked: ($, { value }) =>
      $.evolve({
        framework: value,
        open: false,
        input: FRAMEWORKS.find((f) => f.value === value)?.label ?? value
      })
  },
  view: (h, model) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      Combobox(h, {
        props: {
          open: model.open,
          inputValue: model.input,
          value: model.framework,
          items: [...FRAMEWORKS]
        },
        onEmit: (event) =>
          Match.value(event).pipe(
            Match.tag("RequestedOpen", () =>
              ComboboxMessage.SetOpen({ open: true })
            ),
            Match.tag("RequestedClose", () =>
              ComboboxMessage.SetOpen({ open: false })
            ),
            Match.tag("Picked", ({ value }) =>
              ComboboxMessage.Picked({ value: String(value ?? "") })
            ),
            Match.tag("RequestedInputValue", ({ inputValue }) =>
              ComboboxMessage.Typed({ value: inputValue })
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
    )
})

const SliderMessage = UiSchema.TaggedEnum({
  Moved: { value: Schema.Finite }
})

export const SliderSpecimen = Html.component({
  name: "SpecimenSlider",
  model: Schema.Finite,
  message: SliderMessage
}).make({
  init: () => 60,
  update: { Moved: (_, { value }) => value },
  view: (h, slider) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      h.div.class("grid w-full max-w-xs gap-2.5").children(
        h.div
          .class("flex justify-between text-sm")
          .children(
            h.span.class("font-medium").children("Volume"),
            h.span
              .class("text-muted-foreground tabular-nums")
              .children(`${slider}%`)
          ),
        Slider(h, {
          props: { value: slider, max: 100, step: 1 },
          thumbLabels: ["Volume"],
          onEmit: (event) =>
            Match.value(event).pipe(
              Match.tag("Moved", ({ value }) =>
                SliderMessage.Moved({ value: Number(value) })
              ),
              Match.orElse(() => undefined)
            )
        })
      )
    )
})

const DialogMessage = UiSchema.TaggedEnum({
  SetOpen: { open: Schema.Boolean },
  TypedDisplayName: { value: Schema.String }
})

export const DialogSpecimen = Html.component({
  name: "SpecimenDialog",
  model: Schema.Struct({
    open: Schema.Boolean,
    displayName: Schema.String
  }),
  message: DialogMessage
}).make({
  init: () => ({ open: false, displayName: "Alex Mercer" }),
  update: {
    SetOpen: ($, { open }) => $.evolve({ open }),
    TypedDisplayName: ($, { value }) => $.evolve({ displayName: value })
  },
  view: (h, model) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      Dialog(h, {
        props: { open: model.open },
        onEmit: (event) =>
          Match.value(event).pipe(
            Match.tag("RequestedOpen", () =>
              DialogMessage.SetOpen({ open: true })
            ),
            Match.tag("RequestedClose", () =>
              DialogMessage.SetOpen({ open: false })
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
                    DialogMessage.TypedDisplayName({ value }),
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
    )
})

const MenuMessage = UiSchema.TaggedEnum({
  SetOpen: { open: Schema.Boolean }
})

export const DropdownMenuSpecimen = Html.component({
  name: "SpecimenDropdownMenu",
  model: Schema.Boolean,
  message: MenuMessage
}).make({
  init: () => false,
  update: { SetOpen: (_, { open }) => open },
  view: (h, open) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      DropdownMenu(h, {
        props: {
          open,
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
              MenuMessage.SetOpen({ open: true })
            ),
            Match.tag("RequestedClose", "Picked", () =>
              MenuMessage.SetOpen({ open: false })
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
    )
})

const MenubarMessage = UiSchema.TaggedEnum({
  SetOpen: { menu: Schema.NullOr(Schema.String) }
})

export const MenubarSpecimen = Html.component({
  name: "SpecimenMenubar",
  model: Schema.NullOr(Schema.String),
  message: MenubarMessage
}).make({
  init: () => null,
  update: { SetOpen: (_, { menu }) => menu },
  view: (h, openMenu) =>
    h.div.class(SPECIMEN_BG_CLASS).children(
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
                    open: openMenu === name,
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
                        MenubarMessage.SetOpen({ menu: name })
                      ),
                      Match.tag("RequestedClose", "Picked", () =>
                        MenubarMessage.SetOpen({ menu: null })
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
    )
})

const ToastMessage = UiSchema.TaggedEnum({
  Trigger: {}
})

export const ToastTriggerSpecimen = Html.component({
  name: "SpecimenToastTrigger",
  model: Schema.Struct({ count: Schema.Finite }),
  message: ToastMessage
}).make({
  init: () => ({ count: 0 }),
  update: {
    Trigger: ($) =>
      $.evolve({ count: $.model.count + 1 }).send(
        ToastProvider,
        toast.success({
          id: `saved-${$.model.count}`,
          title: "Preset saved",
          description: "The preset code is in the URL."
        })
      )
  },
  view: (h) =>
    h.div.class(SPECIMEN_CARD_CLASS).children(
      Button(h, {
        variant: "secondary",
        onPress: ToastMessage.Trigger()
      }).children("Show toast")
    )
})

export const SectionIdSchema = Schema.Literals([
  "basics",
  "forms",
  "selection",
  "overlays"
])
export type SectionId = typeof SectionIdSchema.Type

export interface SectionMeta {
  readonly id: SectionId
  readonly label: string
}

export const GALLERY_SECTIONS: ReadonlyArray<SectionMeta> = [
  { id: "basics", label: "Basics" },
  { id: "forms", label: "Forms" },
  { id: "selection", label: "Selection" },
  { id: "overlays", label: "Overlays" }
]

/**
 * Maps a URL fragment such as `#section-forms` to a validated `SectionId`,
 * defaulting to `"basics"` when absent or unrecognized.
 */
export const readSectionHash = (hash: string | null | undefined): SectionId => {
  const raw = (hash ?? "").replace(/^#/, "").trim().toLowerCase()
  if (raw === "section-forms") return "forms"
  if (raw === "section-selection") return "selection"
  if (raw === "section-overlays") return "overlays"
  return "basics"
}

export type SpecimenId =
  | "button"
  | "badge"
  | "card"
  | "input"
  | "checkbox"
  | "switch"
  | "radio-group"
  | "tabs"
  | "select"
  | "combobox"
  | "slider"
  | "dialog"
  | "dropdown-menu"
  | "menubar"
  | "toast"

export interface SpecimenMeta {
  readonly id: SpecimenId
  readonly section: SectionId
  readonly label: string
  readonly audited: boolean
  readonly pattern: ApgPattern | null
  readonly apgNote: string | null
}

/**
 * Single source of truth for the gallery figures, per-component badges, and
 * live browser accessibility audit. Every audited entry maps 1-to-1 to the
 * shared component mounted in both `Gallery.ts` and `a11yRunner.ts`.
 */
export const GALLERY_SPECIMENS: ReadonlyArray<SpecimenMeta> = [
  {
    id: "button",
    section: "basics",
    label: "Button",
    audited: true,
    pattern: null,
    apgNote: null
  },
  {
    id: "badge",
    section: "basics",
    label: "Badge",
    audited: false,
    pattern: null,
    apgNote: null
  },
  {
    id: "card",
    section: "basics",
    label: "Card",
    audited: true,
    pattern: null,
    apgNote: null
  },
  {
    id: "input",
    section: "forms",
    label: "Input",
    audited: true,
    pattern: null,
    apgNote: null
  },
  {
    id: "checkbox",
    section: "forms",
    label: "Checkbox",
    audited: true,
    pattern: "checkbox",
    apgNote: null
  },
  {
    id: "switch",
    section: "forms",
    label: "Switch",
    audited: true,
    pattern: "switch",
    apgNote: null
  },
  {
    id: "radio-group",
    section: "forms",
    label: "Radio group",
    audited: true,
    pattern: "radio-group",
    apgNote: null
  },
  {
    id: "tabs",
    section: "selection",
    label: "Tabs",
    audited: true,
    pattern: "tabs",
    apgNote: null
  },
  {
    id: "select",
    section: "selection",
    label: "Select",
    audited: true,
    pattern: "combobox",
    apgNote: null
  },
  {
    id: "combobox",
    section: "selection",
    label: "Combobox",
    audited: true,
    pattern: "combobox",
    apgNote: null
  },
  {
    id: "slider",
    section: "selection",
    label: "Slider",
    audited: true,
    pattern: "slider",
    apgNote: null
  },
  {
    id: "dialog",
    section: "overlays",
    label: "Dialog",
    audited: true,
    pattern: "dialog",
    apgNote: null
  },
  {
    id: "dropdown-menu",
    section: "overlays",
    label: "Dropdown menu",
    audited: true,
    pattern: "menu",
    apgNote: null
  },
  {
    id: "menubar",
    section: "overlays",
    label: "Menubar",
    audited: true,
    pattern: null,
    apgNote: MENUBAR_APG_NOTE
  },
  {
    id: "toast",
    section: "overlays",
    label: "Toast (sonner)",
    audited: true,
    pattern: null,
    apgNote: null
  }
]

export const AUDITED_SPECIMEN_IDS: ReadonlyArray<SpecimenId> =
  GALLERY_SPECIMENS.filter((entry) => entry.audited).map((entry) => entry.id)
