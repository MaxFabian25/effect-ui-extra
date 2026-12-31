import { UiSchema } from "effect/ui"
import type { Component } from "effect/ui"
import {
  Accordion,
  AccordionItem,
  AlertDialog,
  Combobox,
  Dialog,
  DirectionProvider,
  Menu,
  Menubar,
  RadioGroup,
  Select,
  Slider,
  Tabs,
  Toolbar
} from "effect/ui/kit"
import { BrowserHost, Html } from "effect/ui/html"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { GlobalWindow } from "happy-dom"
import {
  auditAccessibleNames,
  auditPattern,
  checkDirection,
  checkPattern
} from "../../src/a11y/index.js"
import type {
  ApgPattern,
  CheckPatternOptions,
  Direction
} from "../../src/a11y/index.js"

let win: GlobalWindow | undefined
const savedGlobals = new Map<string, PropertyDescriptor | undefined>()

const domGlobalKeys = [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "Document",
  "Text",
  "Comment",
  "DocumentFragment",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "EventTarget",
  "DOMParser",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "navigator",
  "CSS"
] as const

beforeAll(() => {
  win = new GlobalWindow({ url: "http://localhost/" })
  for (const key of domGlobalKeys) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    const val: unknown = Reflect.get(win, key)
    if (val !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: val
      })
    }
  }
  // Minimal popover shim for happy-dom (matching effect/ui/kit test utils)
  const showing = new Set<Element>()
  const origMatches: unknown = Reflect.get(win.Element.prototype, "matches")
  Reflect.set(
    win.HTMLElement.prototype,
    "showPopover",
    function (this: HTMLElement) {
      this.dispatchEvent(
        Object.assign(new Event("beforetoggle"), { newState: "open" })
      )
      showing.add(this)
      const field =
        this.localName === "dialog"
          ? ",input,button,select,textarea,a[href],[tabindex]:not([tabindex^='-'])"
          : ""
      this.querySelector<HTMLElement>("[autofocus]" + field)?.focus()
    }
  )
  Reflect.set(
    win.HTMLElement.prototype,
    "hidePopover",
    function (this: HTMLElement) {
      showing.delete(this)
    }
  )
  Reflect.set(
    win.Element.prototype,
    "matches",
    function (this: Element, selector: string) {
      return selector === ":popover-open"
        ? showing.has(this)
        : typeof origMatches === "function" &&
            Boolean(Reflect.apply(origMatches, this, [selector]))
    }
  )
})

afterAll(async () => {
  if (win !== undefined) {
    await win.happyDOM.close()
  }
  for (const [key, desc] of savedGlobals) {
    if (desc === undefined) {
      Reflect.deleteProperty(globalThis, key)
    } else {
      Object.defineProperty(globalThis, key, desc)
    }
  }
})

const tick = Effect.sleep("40 millis")

const mountDom = <Props, Model, Msg, Events>(
  component: Component.Members<
    string,
    Props,
    Model,
    Msg,
    Events,
    never,
    Html.Elements,
    // oxlint-disable-next-line typescript/no-explicit-any -- Component.Members children type parameter is invariant across arbitrary widget mounts
    any,
    never
  >,
  props: Props
) =>
  Effect.gen(function* () {
    const container = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const div = document.createElement("div")
        document.body.appendChild(div)
        return div
      }),
      (el) => Effect.sync(() => el.remove())
    )
    yield* BrowserHost.mountEffect(component, Effect.succeed(props), container)
    yield* tick
    return { container, settle: tick }
  })

const DialogMsg = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })
const DialogDomDemo = Html.component({
  name: "DialogDomDemo",
  model: Schema.Boolean,
  message: DialogMsg
}).make({
  init: () => false,
  update: { Opened: () => true, Closed: () => false },
  view: (h, open) =>
    Dialog(h, {
      props: { open },
      onEmit: {
        RequestedOpen: () => DialogMsg.Opened(),
        RequestedClose: () => DialogMsg.Closed(),
        Settled: () => undefined
      },
      view: (d) =>
        h.div(
          d.trigger(h.button).children("Open dialog"),
          d
            .portal(h.div)
            ?.children(
              d.backdrop(h.div),
              d
                .viewport(h.div)
                .children(
                  d
                    .popup(h.div)
                    .children(
                      d.title(h.h2).children("Workspace settings"),
                      d
                        .description(h.p)
                        .children("Manage project preferences."),
                      d.close(h.button).children("Close")
                    )
                )
            )
        )
    })
})

const AlertDialogDomDemo = Html.component({
  name: "AlertDialogDomDemo",
  model: Schema.Boolean,
  message: DialogMsg
}).make({
  init: () => false,
  update: { Opened: () => true, Closed: () => false },
  view: (h, open) =>
    AlertDialog(h, {
      props: { open },
      onEmit: {
        RequestedOpen: () => DialogMsg.Opened(),
        RequestedClose: () => DialogMsg.Closed(),
        Settled: () => undefined
      },
      view: (d) =>
        h.div(
          d.trigger(h.button).children("Delete item"),
          d
            .portal(h.div)
            ?.children(
              d.backdrop(h.div),
              d
                .viewport(h.div)
                .children(
                  d
                    .popup(h.div)
                    .children(
                      d.title(h.h2).children("Delete item?"),
                      d.description(h.p).children("This cannot be undone."),
                      d.close(h.button).children("Cancel")
                    )
                )
            )
        )
    })
})

const TabsMsg = UiSchema.TaggedEnum({ Selected: { value: Schema.String } })
const TabsDomDemo = Html.component({
  name: "TabsDomDemo",
  props: Schema.Struct({ direction: Schema.Literals(["ltr", "rtl"]) }),
  model: Schema.String,
  message: TabsMsg
}).make({
  init: () => "a",
  update: { Selected: (_, { value }) => value },
  view: (h, tab) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        Tabs(h, {
          props: {
            value: tab,
            tabs: [{ value: "a" }, { value: "b" }, { value: "c" }]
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
                      .tab({ element: h.button, value: "a" })
                      .children("Alpha"),
                    tabs
                      .tab({ element: h.button, value: "b" })
                      .children("Beta"),
                    tabs
                      .tab({ element: h.button, value: "c" })
                      .children("Gamma")
                  ),
                tabs.panel({ element: h.div, value: "a" })?.children("A"),
                tabs.panel({ element: h.div, value: "b" })?.children("B"),
                tabs.panel({ element: h.div, value: "c" })?.children("C")
              )
        })
    })
})

const RadioMsg = UiSchema.TaggedEnum({ Picked: { value: Schema.String } })
const RadioDomDemo = Html.component({
  name: "RadioDomDemo",
  props: Schema.Struct({ direction: Schema.Literals(["ltr", "rtl"]) }),
  model: Schema.String,
  message: RadioMsg
}).make({
  init: () => "a",
  update: { Picked: (_, { value }) => value },
  view: (h, value) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        RadioGroup(h, {
          props: {
            value,
            items: [{ value: "a" }, { value: "b" }, { value: "c" }]
          },
          onEmit: {
            Picked: ({ value: next }) => RadioMsg.Picked({ value: next })
          },
          view: (rg) =>
            rg.root(h.div.attr("aria-label", "Size")).children(
              rg.radio({
                element: h.button.attr("aria-label", "Small"),
                value: "a"
              }),
              rg.radio({
                element: h.button.attr("aria-label", "Medium"),
                value: "b"
              }),
              rg.radio({
                element: h.button.attr("aria-label", "Large"),
                value: "c"
              })
            )
        })
    })
})

const ToolbarDomDemo = Html.component({
  name: "ToolbarDomDemo",
  props: Schema.Struct({ direction: Schema.Literals(["ltr", "rtl"]) }),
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
            items: [{ value: "cut" }, { value: "copy" }, { value: "paste" }]
          },
          view: (tb) =>
            tb
              .root(h.div.attr("aria-label", "Clipboard"))
              .children(
                tb.button({ element: h.button, value: "cut" }).children("Cut"),
                tb
                  .button({ element: h.button, value: "copy" })
                  .children("Copy"),
                tb
                  .button({ element: h.button, value: "paste" })
                  .children("Paste")
              )
        })
    })
})

const SliderMsg = UiSchema.TaggedEnum({ Moved: { value: Schema.Finite } })
const SliderDomDemo = Html.component({
  name: "SliderDomDemo",
  props: Schema.Struct({ direction: Schema.Literals(["ltr", "rtl"]) }),
  model: Schema.Finite,
  message: SliderMsg
}).make({
  init: () => 40,
  update: { Moved: (_, { value }) => value },
  view: (h, value) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        Slider(h, {
          props: { value, min: 0, max: 100, step: 10 },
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
                    input: h.input.attr("aria-label", "Brightness")
                  })
                )
              )
            )
        })
    })
})

const MenubarMsg = UiSchema.TaggedEnum({
  Opened: { menu: Schema.String },
  Closed: { menu: Schema.String }
})
const MenubarDomDemo = Html.component({
  name: "MenubarDomDemo",
  props: Schema.Struct({ direction: Schema.Literals(["ltr", "rtl"]) }),
  model: Schema.NullOr(Schema.String),
  message: MenubarMsg
}).make({
  init: () => null,
  update: {
    Opened: (_, { menu }) => menu,
    Closed: ($, { menu }) => ($.model === menu ? null : $.model)
  },
  view: (h, openMenu) =>
    DirectionProvider(h, {
      props: { direction: h.props.direction },
      view: () =>
        Menubar(h, {
          props: { orientation: "horizontal" },
          view: (bar) =>
            bar.root(h.div).children(
              ...(
                [
                  [
                    "file",
                    [
                      { value: "new", label: "New" },
                      { value: "open", label: "Open" }
                    ]
                  ],
                  [
                    "edit",
                    [
                      { value: "copy", label: "Copy" },
                      { value: "paste", label: "Paste" }
                    ]
                  ],
                  ["view", [{ value: "zoom", label: "Zoom" }]]
                ] as const
              ).map(([name, items]) =>
                Menu(h, {
                  key: name,
                  props: { open: openMenu === name, items: [...items] },
                  onEmit: {
                    RequestedOpen: () => MenubarMsg.Opened({ menu: name }),
                    RequestedClose: () => MenubarMsg.Closed({ menu: name }),
                    Picked: () => undefined,
                    Highlighted: () => undefined,
                    RequestedQuery: () => undefined,
                    Settled: () => undefined
                  },
                  view: (menu) =>
                    h.div(
                      menu.trigger({ element: h.button }).children(name),
                      menu
                        .positioner(h.div)
                        .children(
                          menu
                            .popup(h.div)
                            .children(
                              ...items.map((item) =>
                                menu
                                  .item({ element: h.div, value: item.value })
                                  .children(item.label)
                              )
                            )
                        )
                    )
                })
              )
            )
        })
    })
})

const SelectDomMsg = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Picked: { value: Schema.String }
})
const selectDomItems = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" }
]
const SelectDomDemo = Html.component({
  name: "SelectDomDemo",
  model: Schema.Struct({ open: Schema.Boolean, value: Schema.String }),
  message: SelectDomMsg
}).make({
  init: () => ({ open: false, value: "light" }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Closed: ($) => $.evolve({ open: false }),
    Picked: ($, { value }) => $.evolve({ value })
  },
  view: (h, model) =>
    Select(h, {
      props: { open: model.open, value: model.value, items: selectDomItems },
      onEmit: {
        RequestedOpen: () => SelectDomMsg.Opened(),
        RequestedClose: () => SelectDomMsg.Closed(),
        Picked: ({ value }) => SelectDomMsg.Picked({ value: String(value) }),
        Settled: () => undefined
      },
      view: (sel) =>
        h.div(
          sel.label(h.div).children("Theme"),
          sel.trigger(h.button).children(sel.value(h.span)),
          sel
            .positioner(h.div)
            .children(
              sel
                .popup(h.div)
                .children(
                  ...selectDomItems.map(({ label, value }) =>
                    sel
                      .item({ element: h.div, value })
                      .children(sel.itemText(h.div).children(label))
                  )
                )
            )
        )
    })
})

const ComboDomMsg = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Picked: { value: Schema.NullOr(Schema.String) },
  Typed: { inputValue: Schema.String }
})
const comboDomItems = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry" }
]
const ComboboxDomDemo = Html.component({
  name: "ComboboxDomDemo",
  model: Schema.Struct({
    open: Schema.Boolean,
    value: Schema.NullOr(Schema.String),
    inputValue: Schema.String
  }),
  message: ComboDomMsg
}).make({
  init: () => ({ open: false, value: null, inputValue: "" }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Closed: ($) => $.evolve({ open: false }),
    Picked: ($, { value }) => $.evolve({ value }),
    Typed: ($, { inputValue }) => $.evolve({ inputValue })
  },
  view: (h, model) =>
    Combobox(h, {
      props: {
        open: model.open,
        value: model.value,
        inputValue: model.inputValue,
        items: comboDomItems
      },
      onEmit: {
        RequestedOpen: () => ComboDomMsg.Opened(),
        RequestedClose: () => ComboDomMsg.Closed(),
        Picked: ({ value }) => {
          const picked: unknown = Array.isArray(value) ? value[0] : value
          return ComboDomMsg.Picked({
            value: typeof picked === "string" ? picked : null
          })
        },
        RequestedInputValue: ({ inputValue }) =>
          ComboDomMsg.Typed({ inputValue }),
        Highlighted: () => undefined,
        Settled: () => undefined
      },
      view: (cb) =>
        h.div(
          cb
            .inputGroup(h.div)
            .children(
              cb.input(h.input.attr("aria-label", "Fruit")),
              cb
                .trigger(h.button.attr("aria-label", "Open fruits"))
                .children("v")
            ),
          cb
            .positioner(h.div)
            .children(
              cb
                .popup(h.div)
                .children(
                  cb
                    .list(h.div)
                    .children(
                      ...cb.items.map(({ label, value }) =>
                        cb.item({ element: h.div, value }).children(label)
                      )
                    )
                )
            )
        )
    })
})

const MenuDomMsg = UiSchema.TaggedEnum({ Opened: {}, Closed: {} })
const MenuDomDemo = Html.component({
  name: "MenuDomDemo",
  model: Schema.Boolean,
  message: MenuDomMsg
}).make({
  init: () => false,
  update: { Opened: () => true, Closed: () => false },
  view: (h, open) =>
    Menu(h, {
      props: {
        open,
        items: [
          { value: "copy", label: "Copy" },
          { value: "paste", label: "Paste" },
          { value: "wrap", label: "Wrap lines", checked: true }
        ]
      },
      onEmit: {
        RequestedOpen: () => MenuDomMsg.Opened(),
        RequestedClose: () => MenuDomMsg.Closed(),
        Picked: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.div(
          menu.trigger({ element: h.button }).children("Edit"),
          menu
            .positioner(h.div)
            .children(
              menu
                .popup(h.div)
                .children(
                  menu.item({ element: h.div, value: "copy" }).children("Copy"),
                  menu
                    .item({ element: h.div, value: "paste" })
                    .children("Paste"),
                  menu
                    .checkboxItem({ element: h.div, value: "wrap" })
                    .children("Wrap lines")
                )
            )
        )
    })
})

const AccordionDomMsg = UiSchema.TaggedEnum({
  Toggled: { value: Schema.Array(Schema.String) }
})
const AccordionDomDemo = Html.component({
  name: "AccordionDomDemo",
  model: Schema.Array(Schema.String),
  message: AccordionDomMsg
}).make({
  init: () => ["a"],
  update: { Toggled: (_, { value }) => value },
  view: (h, open) =>
    Accordion(h, {
      props: { value: open },
      onEmit: { Toggled: ({ value }) => AccordionDomMsg.Toggled({ value }) },
      view: (acc) =>
        acc.root(h.div).children(
          ...(
            [
              ["a", "First", "First answer"],
              ["b", "Second", "Second answer"]
            ] as const
          ).map(([value, title, body]) =>
            AccordionItem(h, {
              key: value,
              props: { value },
              view: (item) =>
                item
                  .root(h.div)
                  .children(
                    item
                      .header(h.h3)
                      .children(item.trigger(h.button).children(title)),
                    item.panel(h.div)?.children(body)
                  )
            })
          )
        )
    })
})

describe("effect/ui/kit APG audit on BrowserHost (happy-dom, full onMount + activeElement)", () => {
  it.live("Dialog passes APG dialog pattern including Escape dismissal", () =>
    Effect.gen(function* () {
      const target = yield* mountDom(DialogDomDemo, {})
      yield* checkPattern(target, "dialog")
    })
  )

  it.live(
    "AlertDialog passes APG alertdialog pattern including Escape dismissal",
    () =>
      Effect.gen(function* () {
        const target = yield* mountDom(AlertDialogDomDemo, {})
        yield* checkPattern(target, "alertdialog")
      })
  )

  it.live("Tabs passes checkDirection in real DOM", () =>
    checkDirection(
      (direction: Direction) => mountDom(TabsDomDemo, { direction }),
      "tabs"
    )
  )

  it.live("RadioGroup passes checkDirection in real DOM", () =>
    checkDirection(
      (direction: Direction) => mountDom(RadioDomDemo, { direction }),
      "radio-group"
    )
  )

  it.live("Toolbar passes checkDirection in real DOM", () =>
    checkDirection(
      (direction: Direction) => mountDom(ToolbarDomDemo, { direction }),
      "toolbar"
    )
  )

  it.live("Slider passes checkDirection in real DOM", () =>
    checkDirection(
      (direction: Direction) => mountDom(SliderDomDemo, { direction }),
      "slider"
    )
  )

  it.live("Menubar passes checkDirection in real DOM", () =>
    checkDirection(
      (direction: Direction) => mountDom(MenubarDomDemo, { direction }),
      "menubar"
    )
  )

  it.live("Select passes APG combobox pattern in real DOM", () =>
    Effect.gen(function* () {
      const target = yield* mountDom(SelectDomDemo, {})
      yield* checkPattern(target, "combobox")
    })
  )

  it.live("Combobox passes APG combobox pattern in real DOM", () =>
    Effect.gen(function* () {
      const target = yield* mountDom(ComboboxDomDemo, {})
      yield* checkPattern(target, "combobox")
    })
  )

  it.live("Menu passes APG menu pattern in real DOM", () =>
    Effect.gen(function* () {
      const target = yield* mountDom(MenuDomDemo, {})
      yield* checkPattern(target, "menu")
    })
  )

  it.live("Accordion passes APG accordion pattern in real DOM", () =>
    Effect.gen(function* () {
      const target = yield* mountDom(AccordionDomDemo, {})
      yield* checkPattern(target, "accordion")
    })
  )
})

/** Puts plain HTML in the page and removes it when the scope closes. */
const mountHtml = (html: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const container = document.createElement("div")
      container.innerHTML = html
      document.body.appendChild(container)
      return container
    }),
    (el) => Effect.sync(() => el.remove())
  )

const flip = (el: Element, attr: string) =>
  el.setAttribute(attr, el.getAttribute(attr) === "true" ? "false" : "true")

type Wire = (root: Element) => void

/** Toggles `attr` on a click and on the listed key events, such as `"keyup: "`. */
const toggles =
  (attr: string, ...on: ReadonlyArray<string>): Wire =>
  (root) => {
    for (const el of root.querySelectorAll(`[${attr}]`)) {
      const onEvent = (event: Event) => {
        const key: unknown = Reflect.get(event, "key")
        const id = typeof key === "string" ? `${event.type}:${key}` : event.type
        if (!on.includes(id)) return
        flip(el, attr)
        const panel = document.getElementById(
          el.getAttribute("aria-controls") ?? ""
        )
        if (panel !== null) {
          panel.style.display =
            el.getAttribute("aria-expanded") === "true" ? "" : "none"
        }
      }
      for (const type of ["click", "keydown", "keyup"])
        el.addEventListener(type, onEvent)
    }
  }

/** Moves through the items with ArrowDown and ArrowUp and stops at both ends. */
const clamps =
  (mode: "roving" | "focus" | "descendant", keys = ["ArrowDown", "ArrowUp"]) =>
  (root: Element): void => {
    const box = root.children[0]
    if (box === undefined) return
    const items = Array.from(box.querySelectorAll<HTMLElement>("[id]"))
    const at = () =>
      mode === "descendant"
        ? items.findIndex(
            (item) => item.id === box.getAttribute("aria-activedescendant")
          )
        : mode === "focus" && items.some((i) => i === document.activeElement)
          ? items.findIndex((i) => i === document.activeElement)
          : items.findIndex((item) => item.tabIndex === 0)
    box.addEventListener("keydown", (event) => {
      const key: unknown = Reflect.get(event, "key")
      if (typeof key !== "string") return
      const last = items.length - 1
      const next =
        !keys.includes(key) && key.startsWith("Arrow")
          ? at()
          : key === "ArrowDown"
            ? Math.min(last, at() + 1)
            : key === "ArrowUp"
              ? Math.max(0, at() - 1)
              : key === "End"
                ? last
                : key === "Home"
                  ? 0
                  : at()
      const item = items[next]
      if (item === undefined) return
      if (mode === "descendant") {
        box.setAttribute("aria-activedescendant", item.id)
        return
      }
      if (mode === "roving")
        for (const other of items)
          other.setAttribute("tabindex", other === item ? "0" : "-1")
      item.focus()
    })
  }

const list = (role: string, itemRole: string, stop: number, attrs = "") =>
  `<div role="${role}" aria-label="L" ${attrs}>${["a", "b", "c"]
    .map(
      (id, i) =>
        `<div id="${id}" role="${itemRole}"${stop < 0 ? "" : ` tabindex="${i === stop ? 0 : -1}"`}>${id}</div>`
    )
    .join("")}</div>`

const box = (role: string) =>
  `<div role="${role}" tabindex="0" aria-checked="false" aria-label="A"></div>`
const trigger = (attrs: string) =>
  `<div role="button" aria-expanded="false" aria-controls="p" ${attrs}>T</div><div id="p" style="display:none">P</div>`
const radios = (a: string, b: string) =>
  `<div role="radiogroup" aria-label="R"><input type="radio" aria-label="A" ${a}><input type="radio" aria-label="B" ${b}></div>`
const allKeys = ["click", "keydown:Enter", "keydown: "]

const plainCases: ReadonlyArray<{
  readonly name: string
  readonly pattern: ApgPattern
  readonly html: string
  readonly wire?: Wire
  readonly options?: CheckPatternOptions
  readonly rules: ReadonlyArray<string>
}> = [
  {
    name: "a switch that toggles on the release of Space",
    pattern: "switch",
    html: box("switch"),
    wire: toggles("aria-checked", "click", "keyup: "),
    rules: []
  },
  {
    name: "a native button switch that handles the release of Space itself",
    pattern: "switch",
    html: `<button role="switch" aria-checked="false" aria-label="A"></button>`,
    wire: (root) => {
      const el = root.children[0]
      el?.addEventListener("keyup", (event) => event.preventDefault())
      toggles("aria-checked", "click", "keyup: ")(root)
    },
    rules: []
  },
  {
    name: "a native checkbox as a switch",
    pattern: "switch",
    html: `<input type="checkbox" role="switch" aria-label="A">`,
    rules: []
  },
  {
    name: "a checkbox that toggles on the release of Space",
    pattern: "checkbox",
    html: box("checkbox"),
    wire: toggles("aria-checked", "click", "keyup: "),
    rules: []
  },
  {
    name: "a checkbox that ignores clicks",
    pattern: "checkbox",
    html: box("checkbox"),
    wire: toggles("aria-checked", "keydown: "),
    rules: ["click-toggle"]
  },
  ...(["disclosure", "accordion"] as const).flatMap((pattern) => [
    {
      name: `${pattern} with a trigger that works by keyboard`,
      pattern,
      html: trigger(`tabindex="0"`),
      wire: toggles("aria-expanded", ...allKeys),
      rules: []
    },
    {
      name: `${pattern} with a trigger that works by mouse only`,
      pattern,
      html: trigger(""),
      wire: toggles("aria-expanded", "click"),
      rules: ["focusable", "keyboard-enter-toggle", "keyboard-space-toggle"]
    },
    {
      name: `${pattern} with a trigger that ignores Space`,
      pattern,
      html: trigger(`tabindex="0"`),
      wire: toggles("aria-expanded", "click", "keydown:Enter"),
      rules: ["keyboard-space-toggle"]
    }
  ]),
  {
    name: "a disclosure that moves the focus to its panel before the key is released",
    pattern: "disclosure",
    html: `<button aria-expanded="false" aria-controls="p">T</button><div id="p" tabindex="-1">P</div>`,
    wire: (root) => {
      const [button, panel] = root.querySelectorAll<HTMLElement>("button, div")
      button?.addEventListener("click", () => {
        flip(button, "aria-expanded")
        if (button.getAttribute("aria-expanded") === "true") panel?.focus()
      })
      button?.addEventListener("keyup", (event) => {
        if (Reflect.get(event, "key") === "Enter") flip(button, "aria-expanded")
      })
    },
    rules: []
  },
  {
    name: "a disclosure whose trigger is a link",
    pattern: "disclosure",
    html: `<a href="#p" role="button" aria-expanded="false">T</a>`,
    wire: toggles("aria-expanded", "click", "keydown: "),
    rules: []
  },
  {
    name: "a disclosure whose trigger is a summary",
    pattern: "disclosure",
    html: `<details><summary role="button" aria-expanded="false">T</summary></details>`,
    wire: toggles("aria-expanded", "click"),
    rules: []
  },
  {
    name: "a disclosure whose trigger is an input of type button",
    pattern: "disclosure",
    html: `<input type="button" value="T" aria-expanded="false">`,
    wire: toggles("aria-expanded", "click"),
    rules: []
  },
  {
    name: "a disclosure trigger that reads the code of the key",
    pattern: "disclosure",
    html: trigger(`tabindex="0"`),
    wire: (root) => {
      toggles("aria-expanded", "click")(root)
      const el = root.children[0]
      el?.addEventListener("keydown", (event) => {
        const code: unknown = Reflect.get(event, "code")
        if (code === "Enter" || code === "Space") flip(el, "aria-expanded")
      })
    },
    rules: []
  },
  {
    name: "a disclosure that moves the focus to its panel when Enter is pressed",
    pattern: "disclosure",
    html: `<button aria-expanded="false">T</button><div tabindex="-1">P</div>`,
    wire: (root) => {
      const [button, panel] = root.querySelectorAll<HTMLElement>("button, div")
      toggles("aria-expanded", "click", "keydown:Enter")(root)
      button?.addEventListener("keydown", (event) => {
        if (Reflect.get(event, "key") === "Enter") panel?.focus()
      })
    },
    rules: []
  },
  {
    name: "a disabled disclosure trigger that takes no focus",
    pattern: "disclosure",
    html: trigger(`aria-disabled="true"`),
    rules: []
  },
  {
    name: "an accordion that always shows one panel",
    pattern: "accordion",
    html: `<button aria-expanded="true" aria-controls="p">A</button><div id="p">P</div><button aria-expanded="false" aria-controls="q">B</button><div id="q">Q</div>`,
    wire: (root) => {
      const all = root.querySelectorAll("button")
      for (const button of all)
        button.addEventListener("click", () => {
          for (const other of all)
            other.setAttribute("aria-expanded", String(other === button))
        })
    },
    rules: []
  },
  {
    name: "an expanded accordion panel that CSS hides",
    pattern: "accordion",
    html: `<button aria-expanded="true" aria-controls="p">A</button><div id="p" style="visibility:hidden">P</div>`,
    options: { staticOnly: true },
    rules: ["panel-visible"]
  },
  {
    name: "an accordion panel that stays hidden after its trigger opens",
    pattern: "accordion",
    html: `<button aria-expanded="false" aria-controls="p">A</button><div id="p" hidden>P</div>`,
    wire: toggles("aria-expanded", "click"),
    rules: ["panel-visible"]
  },
  {
    name: "an accordion panel with a broken label after its trigger opens",
    pattern: "accordion",
    html: `<button aria-expanded="false" aria-controls="p">A</button><div id="p" aria-labelledby="gone">P</div>`,
    wire: toggles("aria-expanded", "click"),
    rules: ["aria-labelledby-ref"]
  },
  {
    name: "an accordion trigger that opens a panel it doesn't name",
    pattern: "accordion",
    html: `<button aria-expanded="false">A</button><div>P</div>`,
    wire: toggles("aria-expanded", "click"),
    rules: ["aria-controls-missing"]
  },
  {
    name: "an accordion trigger that names a missing panel once it is open",
    pattern: "accordion",
    html: `<button aria-expanded="false" aria-controls="gone">A</button>`,
    wire: toggles("aria-expanded", "click"),
    rules: ["aria-controls-ref"]
  },
  {
    name: "native radio buttons of one name",
    pattern: "radio-group",
    html: radios(`name="g"`, `name="g" checked`),
    rules: []
  },
  {
    name: "native radio buttons without a common name",
    pattern: "radio-group",
    html: radios(`name="g"`, `name="h"`),
    options: { staticOnly: true },
    rules: ["roving-tabindex-count"]
  },
  {
    name: "a listbox that starts on its last option and stops there",
    pattern: "listbox",
    html: list("listbox", "option", 2),
    wire: clamps("roving"),
    rules: []
  },
  {
    name: "a listbox on its last option without arrow keys",
    pattern: "listbox",
    html: list("listbox", "option", 2),
    wire: clamps("roving", []),
    rules: ["keyboard-arrow-down"]
  },
  {
    name: "a listbox on its last option with ArrowUp only",
    pattern: "listbox",
    html: list("listbox", "option", 2),
    wire: clamps("roving", ["ArrowUp"]),
    rules: ["keyboard-arrow-down"]
  },
  {
    name: "a menu that starts on its last item and stops there",
    pattern: "menu",
    html: list("menu", "menuitem", 2),
    wire: clamps("roving"),
    rules: []
  },
  {
    name: "a menu on its last item without arrow keys",
    pattern: "menu",
    html: list("menu", "menuitem", 2),
    wire: clamps("roving", []),
    rules: ["menu-arrow-down"]
  },
  {
    name: "a menu that moves aria-activedescendant",
    pattern: "menu",
    html: list(
      "menu",
      "menuitem",
      -1,
      `tabindex="0" aria-activedescendant="a"`
    ),
    wire: clamps("descendant"),
    rules: []
  },
  {
    name: "a menu that moves the focus and keeps its tab stop",
    pattern: "menu",
    html: list("menu", "menuitem", 0),
    wire: clamps("focus"),
    rules: []
  }
]

const apgNames = [
  ["switch", "APG Switch"],
  ["checkbox", "APG Checkbox"],
  ["disclosure", "APG Disclosure"],
  ["accordion", "APG Accordion"],
  ["tabs", "APG Tabs"],
  ["radio-group", "APG Radio Group"],
  ["toolbar", "APG Toolbar"],
  ["slider", "APG Slider"],
  ["dialog", "APG Dialog (Modal)"],
  ["alertdialog", "APG Alert Dialog"],
  ["listbox", "APG Listbox"],
  ["combobox", "APG Combobox"],
  ["menu", "APG Menu"],
  ["menubar", "APG Menubar"],
  ["tree", "APG Tree View"]
] as const satisfies ReadonlyArray<readonly [ApgPattern, string]>

describe("audits of plain HTML", () => {
  for (const { html, name, options, pattern, rules, wire } of plainCases)
    it.effect(`${name}: ${rules.join(", ") || "passes"}`, () =>
      Effect.gen(function* () {
        const container = yield* mountHtml(html)
        wire?.(container)
        const found = yield* auditPattern(container, pattern, {
          ...options,
          settle: Effect.void
        })
        expect(found.map((v) => v.rule)).toEqual(rules)
      })
    )

  for (const [pattern, apg] of apgNames)
    it.effect(`names ${apg} in a violation of ${pattern}`, () =>
      Effect.gen(function* () {
        const container = yield* mountHtml("")
        const found = yield* auditPattern(container, pattern)
        expect(found.map((v) => [v.pattern, v.apg])).toEqual([[pattern, apg]])
      })
    )

  it.effect("reports each broken reference in aria-labelledby", () =>
    Effect.gen(function* () {
      const container = yield* mountHtml(
        `<span id="ok">Save</span><button id="empty" aria-labelledby=" ">A</button><button id="half" aria-labelledby="ok gone lost">B</button>`
      )
      const found = yield* auditAccessibleNames(container)
      expect(found).toEqual([
        {
          rule: "aria-labelledby-empty",
          role: "button",
          element: '<button id="empty" role="button" name="A">',
          message: "aria-labelledby is present but empty."
        },
        ...["gone", "lost"].map((id) => ({
          rule: "aria-labelledby-ref",
          role: "button",
          element: '<button id="half" role="button" name="Save">',
          message: `aria-labelledby references missing id "${id}".`
        }))
      ])
    })
  )

  it.effect("sends a click to a native checkbox for Space", () =>
    Effect.gen(function* () {
      const container = yield* mountHtml(
        `<input type="checkbox" aria-label="A">`
      )
      const seen: Array<string> = []
      for (const type of ["click", "change"])
        container.addEventListener(type, () => seen.push(type))
      yield* checkPattern(container, "checkbox", { settle: Effect.void })
      expect(seen).toEqual(["click", "change", "click", "change"])
    })
  )

  it.effect("checks the names of the controls that a reader can see", () =>
    Effect.gen(function* () {
      const container = yield* mountHtml(`
        <details><summary>S</summary><button id="closed"></button></details>
        <details open><summary>S</summary><button id="open"></button></details>
        <div style="display:none"><button id="none"></button></div>
        <button id="invisible" style="visibility:hidden"></button>
        <div style="visibility:hidden">
          <button id="visible-again" style="visibility:visible"></button>
        </div>
        <map name="m"><area id="area" href="/a" style="display:none"></map>`)
      const found = yield* auditAccessibleNames(container)
      expect(found.map((v) => /id="([^"]*)"/.exec(v.element)?.[1])).toEqual([
        "open",
        "visible-again",
        "area"
      ])
    })
  )
})
