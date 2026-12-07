import { Clock, Effect, Layer, Match, Predicate, Schema } from "effect"
import type { Scope } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import type { Play } from "effect/ui/testing"
import {
  A11yFocus,
  auditAccessibleNames,
  auditMarkup,
  auditPattern
} from "effect-ui-extra/a11y"
import type { ApgPattern } from "effect-ui-extra/a11y"
import { Button } from "@/components/ui/button"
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
import { toast, Toaster, ToastProvider } from "@/components/ui/sonner"
import { Switch } from "@/components/ui/switch"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger
} from "@/components/ui/tabs"
import type {
  A11yReport,
  A11yViolationItem,
  ComponentA11yResult
} from "./a11yTypes.ts"
import { BrokenRadioGroup } from "./BrokenRadioGroup.ts"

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

const MENUBAR_APG_NOTE =
  "APG omitted in TestHost: #21 found the kit holds focus on the menubar root before browser mount (roving-tabindex-count, menubar-arrow-forward)."

const VOID_TAGS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr"
])

const escapeAttr = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")

const escapeText = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const serializeTestElement = (node: TestHost.TestElement): string => {
  const inner = node.children
    .map((child) =>
      Predicate.isTagged(child, "Text")
        ? escapeText(child.text)
        : serializeTestElement(child)
    )
    .join("")
  if (node.tag.startsWith("#")) return inner
  const attrs = Object.entries(node.attrs)
    .map(([key, value]) => ` ${key}="${escapeAttr(value)}"`)
    .join("")
  if (VOID_TAGS.has(node.tag.toLowerCase())) {
    return `<${node.tag}${attrs}>`
  }
  return `<${node.tag}${attrs}>${inner}</${node.tag}>`
}

const EmptyMessage = UiSchema.TaggedEnum({
  Noop: {}
})

const ButtonSpecimen = Html.component({
  name: "AuditButton",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    h.div.children(
      Button(h, {}).children("Primary"),
      Button(h, { variant: "secondary" }).children("Secondary"),
      Button(h, { variant: "outline" }).children("Outline"),
      Button(h, { variant: "ghost" }).children("Ghost"),
      Button(h, { variant: "destructive" }).children("Delete"),
      Button(h, { variant: "link" }).children("Link")
    )
})

const InputMessage = UiSchema.TaggedEnum({
  Typed: { value: Schema.String }
})

const InputSpecimen = Html.component({
  name: "AuditInput",
  model: Schema.String,
  message: InputMessage
}).make({
  init: () => "",
  update: { Typed: (_, { value }) => value },
  view: (h, value) =>
    h.div.children(
      h.label.attr("for", "audit-email").children("Email"),
      Input(h, {
        props: { value },
        onUpdate: ({ value: next }) => InputMessage.Typed({ value: next })
      }).attrs({
        id: "audit-email",
        name: "email",
        type: "email"
      })
    )
})

const BoolMessage = UiSchema.TaggedEnum({
  Set: { value: Schema.Boolean }
})

const CheckboxSpecimen = Html.component({
  name: "AuditCheckbox",
  model: Schema.Boolean,
  message: BoolMessage
}).make({
  init: () => true,
  update: { Set: (_, { value }) => value },
  view: (h, checked) =>
    h.label.children(
      Checkbox(h, {
        props: { checked },
        attrs: { "aria-label": "Accept terms" },
        onEmit: { Toggled: ({ checked: value }) => BoolMessage.Set({ value }) }
      }),
      "Accept terms"
    )
})

const SwitchSpecimen = Html.component({
  name: "AuditSwitch",
  model: Schema.Boolean,
  message: BoolMessage
}).make({
  init: () => true,
  update: { Set: (_, { value }) => value },
  view: (h, checked) =>
    h.label.children(
      Switch(h, {
        props: { checked },
        onToggle: ({ checked: value }) => BoolMessage.Set({ value })
      }).attr("aria-label", "Send notifications"),
      "Send notifications"
    )
})

const StringMessage = UiSchema.TaggedEnum({
  Set: { value: Schema.String }
})

const CleanRadioGroupSpecimen = Html.component({
  name: "AuditRadioGroup",
  model: Schema.String,
  message: StringMessage
}).make({
  init: () => "comfortable",
  update: { Set: (_, { value }) => value },
  view: (h, value) =>
    RadioGroup(h, {
      props: {
        value,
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
      onEmit: {
        Picked: ({ value: next }) => StringMessage.Set({ value: next })
      }
    })
})

const TabsSpecimen = Html.component({
  name: "AuditTabs",
  model: Schema.String,
  message: StringMessage
}).make({
  init: () => "account",
  update: { Set: (_, { value }) => value },
  view: (h, value) =>
    Tabs(h, {
      props: {
        value,
        tabs: [{ value: "account" }, { value: "password" }]
      },
      onEmit: {
        Selected: ({ value: next }) => StringMessage.Set({ value: next })
      },
      view: (tabs) =>
        TabsRoot(h, tabs).children(
          TabsList(h, tabs)
            .attr("aria-label", "Account settings")
            .children(
              TabsTrigger(h, tabs, { value: "account" }).children("Account"),
              TabsTrigger(h, tabs, { value: "password" }).children("Password")
            ),
          TabsContent(h, tabs, { value: "account" })?.children(
            "Manage your profile name and contact email."
          ),
          TabsContent(h, tabs, { value: "password" })?.children(
            "Update your password and active sessions."
          )
        )
    })
})

const SelectMessage = UiSchema.TaggedEnum({
  SetOpen: { open: Schema.Boolean },
  Picked: { value: Schema.String }
})

const SelectSpecimen = Html.component({
  name: "AuditSelect",
  model: Schema.Struct({ open: Schema.Boolean, value: Schema.String }),
  message: SelectMessage
}).make({
  init: () => ({ open: false, value: "blueberry" }),
  update: {
    SetOpen: ($, { open }) => $.evolve({ open }),
    Picked: ($, { value }) => $.evolve({ value, open: false })
  },
  view: (h, model) =>
    Select(h, {
      props: {
        open: model.open,
        value: model.value,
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
          SelectTrigger(h, select)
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
})

const ComboMessage = UiSchema.TaggedEnum({
  SetOpen: { open: Schema.Boolean },
  Typed: { value: Schema.String },
  Picked: { value: Schema.String }
})

const ComboboxSpecimen = Html.component({
  name: "AuditCombobox",
  model: Schema.Struct({
    open: Schema.Boolean,
    input: Schema.String,
    value: Schema.String
  }),
  message: ComboMessage
}).make({
  init: () => ({
    open: false,
    input: "Effect UI",
    value: "effect-ui"
  }),
  update: {
    SetOpen: ($, { open }) => $.evolve({ open }),
    Typed: ($, { value }) => $.evolve({ input: value }),
    Picked: ($, { value }) =>
      $.evolve({
        value,
        open: false,
        input: FRAMEWORKS.find((f) => f.value === value)?.label ?? value
      })
  },
  view: (h, model) =>
    Combobox(h, {
      props: {
        open: model.open,
        inputValue: model.input,
        value: model.value,
        items: [...FRAMEWORKS]
      },
      onEmit: (event) =>
        Match.value(event).pipe(
          Match.tag("RequestedOpen", () =>
            ComboMessage.SetOpen({ open: true })
          ),
          Match.tag("RequestedClose", () =>
            ComboMessage.SetOpen({ open: false })
          ),
          Match.tag("Picked", ({ value }) =>
            ComboMessage.Picked({ value: String(value ?? "") })
          ),
          Match.tag("RequestedInputValue", ({ inputValue }) =>
            ComboMessage.Typed({ value: inputValue })
          ),
          Match.orElse(() => undefined)
        ),
      view: (combobox) =>
        h.div.children(
          ComboboxInput(h, combobox).attrs({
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
})

const NumberMessage = UiSchema.TaggedEnum({
  Moved: { value: Schema.Finite }
})

const SliderSpecimen = Html.component({
  name: "AuditSlider",
  model: Schema.Finite,
  message: NumberMessage
}).make({
  init: () => 60,
  update: { Moved: (_, { value }) => value },
  view: (h, value) =>
    Slider(h, {
      props: { value, max: 100, step: 1 },
      thumbLabels: ["Volume"],
      onEmit: (event) =>
        Match.value(event).pipe(
          Match.tag("Moved", ({ value: next }) =>
            NumberMessage.Moved({ value: Number(next) })
          ),
          Match.orElse(() => undefined)
        )
    })
})

const DialogSpecimen = Html.component({
  name: "AuditDialog",
  model: Schema.Struct({ open: Schema.Boolean, name: Schema.String }),
  message: SelectMessage
}).make({
  init: () => ({ open: false, name: "Ada Lovelace" }),
  update: {
    SetOpen: ($, { open }) => $.evolve({ open }),
    Picked: ($, { value }) => $.evolve({ name: value })
  },
  view: (h, model) =>
    Dialog(h, {
      props: { open: model.open },
      onEmit: (event) =>
        Match.value(event).pipe(
          Match.tag("RequestedOpen", () =>
            SelectMessage.SetOpen({ open: true })
          ),
          Match.tag("RequestedClose", () =>
            SelectMessage.SetOpen({ open: false })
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
            h.div.children(
              h.label.attr("for", "audit-dialog-name").children("Display name"),
              Input(h, {
                props: { value: model.name },
                onUpdate: ({ value }) => SelectMessage.Picked({ value })
              }).attrs({ id: "audit-dialog-name", name: "displayName" })
            ),
            DialogFooter(h, dialog, { showCloseButton: true })
          )
        )
    })
})

const DropdownMenuSpecimen = Html.component({
  name: "AuditDropdownMenu",
  model: Schema.Boolean,
  message: BoolMessage
}).make({
  init: () => false,
  update: { Set: (_, { value }) => value },
  view: (h, open) =>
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
          Match.tag("RequestedOpen", () => BoolMessage.Set({ value: true })),
          Match.tag("RequestedClose", "Picked", () =>
            BoolMessage.Set({ value: false })
          ),
          Match.orElse(() => undefined)
        ),
      view: (menu) =>
        h.div.children(
          Button(h, {
            variant: "outline",
            element: DropdownMenuTrigger(h, menu)
          }).children("Open menu"),
          DropdownMenuContent(h, menu).children(
            DropdownMenuLabel(h, menu).children("Account"),
            DropdownMenuItem(h, menu, { value: "profile" }).children(
              "Profile",
              DropdownMenuShortcut(h).children("⇧⌘P")
            ),
            DropdownMenuItem(h, menu, { value: "billing" }).children("Billing"),
            DropdownMenuSeparator(h, menu),
            DropdownMenuItem(h, menu, {
              value: "logout",
              variant: "destructive"
            }).children("Log out")
          )
        )
    })
})

const MenubarMessage = UiSchema.TaggedEnum({
  SetOpen: { menu: Schema.NullOr(Schema.String) }
})

const MenubarSpecimen = Html.component({
  name: "AuditMenubar",
  model: Schema.NullOr(Schema.String),
  message: MenubarMessage
}).make({
  init: () => null,
  update: { SetOpen: (_, { menu }) => menu },
  view: (h, openMenu) =>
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
                      MenubarItem(h, menu, { value: "open" }).children("Open"),
                      MenubarSeparator(h, menu),
                      MenubarItem(h, menu, { value: "share" }).children("Share")
                    )
                  )
              })
            )
          )
    })
})

const ToastMessage = UiSchema.TaggedEnum({
  Trigger: {}
})

const ToastTriggerSpecimen = Html.component({
  name: "AuditToastTrigger",
  model: Schema.Struct({ count: Schema.Finite }),
  message: ToastMessage
}).make({
  init: () => ({ count: 0 }),
  update: {
    Trigger: ($) =>
      $.evolve({ count: $.model.count + 1 }).send(
        ToastProvider,
        toast.success({
          id: `audit-toast-${$.model.count}`,
          title: "Preset saved",
          description: "The preset code is in the URL."
        })
      )
  },
  view: (h) =>
    Button(h, {
      variant: "secondary",
      onPress: ToastMessage.Trigger()
    }).children("Show toast")
})

const ToastSpecimen = Html.component({
  name: "AuditToast",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    ToastProvider(h, {
      props: { limit: 3 },
      view: (toastProvider) =>
        h.div.children(
          ToastTriggerSpecimen(h, { key: "trigger", props: {} }),
          Toaster(h, toastProvider)
        )
    })
})

const auditOne = <Model, Msg, Events, Props>(entry: {
  readonly id: string
  readonly label: string
  readonly pattern: ApgPattern | null
  readonly apgNote: string | null
  readonly mount: Effect.Effect<
    HtmlPlay.HtmlPlay<Model, Msg, Events, Props>,
    Play.StepError,
    TestHost.TestHost | Scope.Scope
  >
}): Effect.Effect<ComponentA11yResult, string> => {
  const AuditLayer = Layer.mergeAll(TestHost.layer(), A11yFocus.layer)
  return Effect.gen(function* () {
    const play = yield* entry.mount
    const apgViolations =
      entry.pattern === null ? [] : yield* auditPattern(play, entry.pattern)
    const nameViolations = yield* auditAccessibleNames(play)
    const markupViolations = auditMarkup(
      serializeTestElement(play.root.container)
    )
    const violations: Array<A11yViolationItem> = [
      ...apgViolations.map((v) => ({
        check: "apg" as const,
        rule: v.rule,
        message: v.message
      })),
      ...nameViolations.map((v) => ({
        check: "names" as const,
        rule: v.rule,
        message: v.message
      })),
      ...markupViolations.map((v) => ({
        check: "markup" as const,
        rule: v.rule,
        message: v.message
      }))
    ]
    return {
      id: entry.id,
      label: entry.label,
      pattern: entry.pattern,
      apgNote: entry.apgNote,
      apgCount: apgViolations.length,
      namesCount: nameViolations.length,
      markupCount: markupViolations.length,
      violations
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(AuditLayer),
    Effect.mapError((cause) => `${entry.label}: ${String(cause)}`)
  )
}

/**
 * Runs `effect-ui-extra/a11y`'s real APG pattern, accessible-name, and markup
 * checks inside the browser on every interactive playground component.
 * When `plantedDefect` is true, audits `BrokenRadioGroup` (the #21 defect)
 * instead of the clean `shadcn-effect` `RadioGroup`.
 */
export const runLiveA11yAudit = (options: {
  readonly plantedDefect: boolean
}): Effect.Effect<A11yReport, string> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const results: Array<ComponentA11yResult> = [
      yield* auditOne({
        id: "button",
        label: "Button",
        pattern: null,
        apgNote: null,
        mount: HtmlPlay.make(ButtonSpecimen, {})
      }),
      yield* auditOne({
        id: "input",
        label: "Input",
        pattern: null,
        apgNote: null,
        mount: HtmlPlay.make(InputSpecimen, {})
      }),
      yield* auditOne({
        id: "checkbox",
        label: "Checkbox",
        pattern: "checkbox",
        apgNote: null,
        mount: HtmlPlay.make(CheckboxSpecimen, {})
      }),
      yield* auditOne({
        id: "switch",
        label: "Switch",
        pattern: "switch",
        apgNote: null,
        mount: HtmlPlay.make(SwitchSpecimen, {})
      }),
      options.plantedDefect
        ? yield* auditOne({
            id: "radio-group",
            label: "Radio group",
            pattern: "radio-group",
            apgNote: null,
            mount: HtmlPlay.make(BrokenRadioGroup, {})
          })
        : yield* auditOne({
            id: "radio-group",
            label: "Radio group",
            pattern: "radio-group",
            apgNote: null,
            mount: HtmlPlay.make(CleanRadioGroupSpecimen, {})
          }),
      yield* auditOne({
        id: "tabs",
        label: "Tabs",
        pattern: "tabs",
        apgNote: null,
        mount: HtmlPlay.make(TabsSpecimen, {})
      }),
      yield* auditOne({
        id: "select",
        label: "Select",
        pattern: "combobox",
        apgNote: null,
        mount: HtmlPlay.make(SelectSpecimen, {})
      }),
      yield* auditOne({
        id: "combobox",
        label: "Combobox",
        pattern: "combobox",
        apgNote: null,
        mount: HtmlPlay.make(ComboboxSpecimen, {})
      }),
      yield* auditOne({
        id: "slider",
        label: "Slider",
        pattern: "slider",
        apgNote: null,
        mount: HtmlPlay.make(SliderSpecimen, {})
      }),
      yield* auditOne({
        id: "dialog",
        label: "Dialog",
        pattern: "dialog",
        apgNote: null,
        mount: HtmlPlay.make(DialogSpecimen, {})
      }),
      yield* auditOne({
        id: "dropdown-menu",
        label: "Dropdown menu",
        pattern: "menu",
        apgNote: null,
        mount: HtmlPlay.make(DropdownMenuSpecimen, {})
      }),
      yield* auditOne({
        id: "menubar",
        label: "Menubar",
        pattern: null,
        apgNote: MENUBAR_APG_NOTE,
        mount: HtmlPlay.make(MenubarSpecimen, {})
      }),
      yield* auditOne({
        id: "toast",
        label: "Toast (sonner)",
        pattern: null,
        apgNote: null,
        mount: HtmlPlay.make(ToastSpecimen, {})
      })
    ]
    const finishedAt = yield* Clock.currentTimeMillis
    const totalViolations = results.reduce(
      (sum, row) => sum + row.violations.length,
      0
    )
    return {
      results,
      totalViolations,
      durationMs: Math.max(0, Math.round(finishedAt - startedAt))
    }
  })
