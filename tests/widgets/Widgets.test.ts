import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vite-plus/test"
import { Effect, Redacted, Schema } from "effect"
import { auditPattern, checkPattern } from "../../src/a11y/index.js"
import { checkServer } from "../../src/page/index.js"
import {
  AreaPicker,
  Command,
  computeListboxRange,
  formatDurationMs,
  fuzzyFilter,
  fuzzyMatch,
  ImageCropper,
  Listbox,
  PasswordInput,
  recoverFocusKey,
  Resizable,
  resizePanes,
  Tree,
  Waterfall,
  zoomCropRect
} from "../../src/widgets/index.js"
import type { PaneSpec, TreeNode } from "../../src/widgets/index.js"
import { runPlay } from "../play.js"

/** A host whose elements all measure 200 by 100 px, 10 px from the corner. */
const measuredHost = TestHtmlHost.layer({
  measure: () => ({
    x: 10,
    y: 10,
    width: 200,
    height: 100,
    top: 10,
    right: 210,
    bottom: 110,
    left: 10
  })
})

describe("fuzzyMatch, fuzzyFilter, and recoverFocusKey", () => {
  it("ranks exact > prefix > word-start > substring > subsequence and ignores accents", () => {
    const results = fuzzyFilter(
      [
        { id: "subseq", title: "Go to Profile" },
        { id: "word", title: "Open Settings" },
        { id: "exact", title: "Set" },
        { id: "prefix", title: "Settings" },
        { id: "accent", title: "Sétup Café" }
      ],
      "set",
      (i) => i.title
    )
    expect(results.map((r) => r.item.id)).toEqual([
      "exact",
      "prefix",
      "accent",
      "word"
    ])

    const accentMatch = fuzzyMatch("cafe", "Sétup Café")
    expect(accentMatch?.ranges).toEqual([{ start: 6, end: 10 }])

    // NFD-decomposed combining mark stays grouped inside highlight range
    const nfdMatch = fuzzyMatch("cafe", "cafe\u0301")
    expect(nfdMatch?.ranges).toEqual([{ start: 0, end: 5 }])

    const subseq = fuzzyMatch("gp", "Git Push")
    expect(subseq?.ranges).toEqual([
      { start: 0, end: 1 },
      { start: 4, end: 5 }
    ])
  })

  it("keeps the order of equal matches and skips undefined items", () => {
    const items = ["b set", "set", undefined, "a set", "c set"]
    const results = fuzzyFilter(items, "set", (item) => item ?? "set")
    expect(results.map((r) => r.item)).toEqual([
      "set",
      "b set",
      "a set",
      "c set"
    ])
    expect(new Set(results.slice(1).map((r) => r.match.score)).size).toBe(1)
  })

  it("recovers focus to surviving parent on branch collapse, then next sibling, then previous sibling", () => {
    const parents: Record<string, string | undefined> = {
      src: undefined,
      "src/a": "src",
      "src/b": "src",
      tests: undefined
    }
    // Branch collapsed while focus was on child -> recovers to parent "src"
    expect(
      recoverFocusKey({
        previousOrder: ["src", "src/a", "src/b", "tests"],
        nextOrder: ["src", "tests"],
        lostKey: "src/b",
        parentOf: (k) => parents[k]
      })
    ).toBe("src")

    // Middle row deleted -> recovers to next surviving sibling
    expect(
      recoverFocusKey({
        previousOrder: ["a", "b", "c"],
        nextOrder: ["a", "c"],
        lostKey: "b"
      })
    ).toBe("c")

    // Last row deleted -> recovers to previous surviving sibling
    expect(
      recoverFocusKey({
        previousOrder: ["a", "b", "c"],
        nextOrder: ["a", "b"],
        lostKey: "c"
      })
    ).toBe("b")
  })
})

const PwHostMsg = UiSchema.TaggedEnum({
  Updated: { value: Schema.RedactedFromValue(Schema.String) }
})
const PasswordHost = Html.component({
  name: "PasswordHost",
  model: Schema.Struct({ secret: Schema.RedactedFromValue(Schema.String) }),
  message: PwHostMsg
}).make({
  init: () => ({ secret: Redacted.make("s3cr3t-pass!") }),
  update: { Updated: (_, { value }) => ({ secret: value }) },
  view: (h, model) =>
    PasswordInput(h, {
      props: {
        id: "account-pw",
        label: "Password",
        value: model.secret
      },
      onEmit: {
        Changed: ({ value }) => PwHostMsg.Updated({ value }),
        ToggledVisibility: () => undefined
      }
    })
})

describe("PasswordInput", () => {
  it("toggles masked/revealed state, emits Redacted values, and keeps PasswordInput SSR state free of raw secret", () =>
    runPlay(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(PasswordHost, {})
            const input = HtmlLocator.label("Password")
            const showBtn = HtmlLocator.role("button", {
              name: "Show password"
            })

            yield* play.expect(input).toHaveAttribute("type", "password")
            yield* play.expect(input).toHaveAttribute("autocapitalize", "none")
            yield* play.expect(input).toHaveAttribute("spellcheck", "false")
            yield* play.expect(showBtn).toHaveAttribute("aria-pressed", false)
            yield* play.click(showBtn)

            const hideBtn = HtmlLocator.role("button", {
              name: "Hide password"
            })
            yield* play.expect(input).toHaveAttribute("type", "text")
            yield* play.expect(hideBtn).toHaveAttribute("aria-pressed", false)

            yield* play.type(input, "new-secret-99")
            const secret = play.root.model()?.secret
            expect(secret && Redacted.value(secret)).toBe("new-secret-99")
          })
        )

        // Direct PasswordInput SSR purity check + confirm SSR state never stores raw secret
        const rendered = yield* checkServer(PasswordInput, {
          id: "ssr-pw",
          label: "Password",
          value: Redacted.make("top-secret-token-xyz")
        })
        const serializedState = HtmlServer.serializeState(rendered.state)
        expect(serializedState).not.toContain("top-secret-token-xyz")
      })
    ))
})

const ListboxHostMsg = UiSchema.TaggedEnum({
  Selected: { values: Schema.Array(Schema.String) },
  RemovedSecond: {}
})
const ListboxHost = Html.component({
  name: "ListboxHost",
  model: Schema.Struct({
    selected: Schema.Array(Schema.String),
    items: Schema.Array(
      Schema.Struct({
        value: Schema.String,
        label: Schema.String,
        disabled: Schema.optional(Schema.Boolean)
      })
    )
  }),
  message: ListboxHostMsg
}).make({
  init: () => ({
    selected: ["alpha"],
    items: [
      { value: "alpha", label: "Alpha" },
      { value: "beta", label: "Beta" },
      { value: "gamma", label: "Gamma", disabled: true },
      { value: "delta", label: "Delta" }
    ]
  }),
  update: {
    Selected: ($, { values }) => $.evolve({ selected: values }),
    RemovedSecond: ($) =>
      $.evolve({ items: $.model.items.filter((i) => i.value !== "beta") })
  },
  view: (h, model) =>
    h.div(
      Listbox(h, {
        props: {
          label: "Regions",
          items: model.items,
          selected: model.selected,
          selectionMode: "multiple"
        },
        onEmit: {
          Selected: ({ values }) => ListboxHostMsg.Selected({ values })
        }
      }),
      h.button
        .attrs({ type: "button" })
        .on("click", ListboxHostMsg.RemovedSecond())
        .children("Remove Beta")
    )
})

describe("Listbox", () => {
  it("passes the a11y listbox check, Shift+Arrow range selection, and checkServer", () =>
    runPlay(
      Effect.gen(function* () {
        expect(
          computeListboxRange(
            [
              { value: "a", label: "A" },
              { value: "b", label: "B", disabled: true },
              { value: "c", label: "C" }
            ],
            "a",
            "c"
          )
        ).toEqual(["a", "c"])

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ListboxHost, {})
            yield* checkPattern(play, "listbox")

            // Shift+ArrowDown extends contiguous range skipping disabled "gamma"
            const optAlpha = HtmlLocator.role("option", { name: "Alpha" })
            yield* play.keydown(optAlpha, "ArrowDown", { shift: true })
            expect(play.root.model()?.selected).toEqual(["alpha", "beta"])

            const optBeta = HtmlLocator.role("option", { name: "Beta" })
            yield* play.keydown(optBeta, "ArrowDown", { shift: true })
            expect(play.root.model()?.selected).toEqual([
              "alpha",
              "beta",
              "delta"
            ])

            // Delete focused "beta" -> FocusRecovery moves tab stop to surviving "delta"
            yield* play.click(
              HtmlLocator.role("button", { name: "Remove Beta" })
            )
            const optDelta = HtmlLocator.role("option", { name: "Delta" })
            yield* play.expect(optDelta).toHaveAttribute("tabindex", "0")
          })
        )

        yield* checkServer(ListboxHost, {})
      })
    ))

  it("selects every enabled option with Ctrl+A and deselects one with a click", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Listbox, {
            label: "Regions",
            items: [
              { value: "a", label: "A" },
              { value: "b", label: "B", disabled: true },
              { value: "c", label: "C" }
            ],
            selected: ["a"],
            selectionMode: "multiple"
          })
          const option = HtmlLocator.role("option", { name: "A" })
          yield* play.keydown(option, "a", { ctrl: true })
          yield* play.click(option)
          expect(play.root.emitted.map(({ values }) => values)).toEqual([
            ["a", "c"],
            []
          ])
        })
      )
    ))
})

const sampleTree: ReadonlyArray<TreeNode> = [
  {
    value: "src",
    label: "src",
    children: [
      { value: "src/index.ts", label: "index.ts" },
      { value: "src/tree.ts", label: "tree.ts" }
    ]
  },
  {
    value: "tests",
    label: "tests",
    children: [{ value: "tests/app.test.ts", label: "app.test.ts" }]
  },
  { value: "readme", label: "README.md" }
]

const TreeHostMsg = UiSchema.TaggedEnum({
  Expanded: { expanded: Schema.Array(Schema.String) },
  Selected: { value: Schema.String }
})
const TreeHost = Html.component({
  name: "TreeHost",
  model: Schema.Struct({
    expanded: Schema.Array(Schema.String),
    selected: Schema.NullOr(Schema.String)
  }),
  message: TreeHostMsg
}).make({
  init: () => ({ expanded: [], selected: null }),
  update: {
    Expanded: ($, { expanded }) => $.evolve({ expanded }),
    Selected: ($, { value }) => $.evolve({ selected: value })
  },
  view: (h, model) =>
    Tree(h, {
      props: {
        label: "Workspace files",
        nodes: [...sampleTree],
        expanded: model.expanded,
        selected: model.selected
      },
      onEmit: {
        ToggledExpand: ({ expanded }) => TreeHostMsg.Expanded({ expanded }),
        Selected: ({ value }) => TreeHostMsg.Selected({ value })
      }
    })
})

describe("Tree", () => {
  it("passes the a11y tree check, ArrowRight/ArrowLeft expand/collapse, '*' expand siblings, and checkServer", () =>
    runPlay(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(TreeHost, {})
            yield* checkPattern(play, "tree")

            const srcItem = HtmlLocator.role("treeitem", { name: "src" })
            // ArrowRight on collapsed branch expands it
            yield* play.keydown(srcItem, "ArrowRight")
            expect(play.root.model()?.expanded).toEqual(["src"])
            yield* play
              .expect(HtmlLocator.role("treeitem", { name: "index.ts" }))
              .toExist()

            // ArrowRight on expanded branch moves focus to first child
            yield* play.keydown(srcItem, "ArrowRight")
            const indexItem = HtmlLocator.role("treeitem", { name: "index.ts" })
            yield* play.expect(indexItem).toHaveAttribute("tabindex", "0")

            // ArrowLeft on leaf moves focus to parent "src"
            yield* play.keydown(indexItem, "ArrowLeft")
            yield* play.expect(srcItem).toHaveAttribute("tabindex", "0")

            // ArrowLeft on expanded branch collapses it
            yield* play.keydown(srcItem, "ArrowLeft")
            expect(play.root.model()?.expanded).toEqual([])

            // '*' expands all sibling branches
            yield* play.keydown(srcItem, "*")
            expect(play.root.model()?.expanded).toEqual(["src", "tests"])

            // Clicking an expanded branch collapses it; clicking again re-expands it
            yield* play.click(srcItem)
            expect(play.root.model()?.expanded).toEqual(["tests"])
            yield* play.click(srcItem)
            expect(play.root.model()?.expanded).toEqual(["tests", "src"])
          })
        )

        yield* checkServer(TreeHost, {})
      })
    ))

  it("skips a disabled parent on ArrowLeft", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Tree, {
            label: "Files",
            nodes: [
              {
                value: "root",
                label: "root",
                children: [
                  {
                    value: "locked",
                    label: "locked",
                    disabled: true,
                    children: [{ value: "leaf", label: "leaf" }]
                  }
                ]
              }
            ],
            expanded: ["root", "locked"],
            selected: null
          })
          const item = (name: string) => HtmlLocator.role("treeitem", { name })
          yield* play.keydown(item("leaf"), "ArrowLeft")
          yield* play.expect(item("root")).toHaveAttribute("tabindex", "0")
          yield* play.expect(item("locked")).toHaveAttribute("tabindex", "-1")
        })
      )
    ))
})

const ResizableHostMsg = UiSchema.TaggedEnum({
  Resized: { sizes: Schema.Array(Schema.Finite) }
})
const ResizableHost = Html.component({
  name: "ResizableHost",
  model: Schema.Array(Schema.Finite),
  message: ResizableHostMsg
}).make({
  init: () => [30, 70],
  update: { Resized: (_, { sizes }) => sizes },
  view: (h, sizes) =>
    Resizable(h, {
      props: {
        sizes,
        step: 5,
        largeStep: 15,
        panes: [
          {
            id: "sidebar",
            label: "Sidebar",
            minSize: 15,
            maxSize: 60,
            collapsible: true
          },
          { id: "main", label: "Editor", minSize: 40, maxSize: 85 }
        ]
      },
      onEmit: {
        Resized: ({ sizes: next }) => ResizableHostMsg.Resized({ sizes: next })
      }
    })
})

describe("Resizable", () => {
  it("enforces min/max constraints, keyboard Arrow/Shift+Arrow/Home/End/Enter collapse, and checkServer", () =>
    runPlay(
      Effect.gen(function* () {
        expect(
          resizePanes(
            [30, 70],
            [
              { id: "a", label: "A", minSize: 20, maxSize: 50 },
              { id: "b", label: "B", minSize: 50, maxSize: 80 }
            ],
            0,
            100
          )
        ).toEqual([50, 50])

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(ResizableHost, {})
            const sep = HtmlLocator.role("separator", {
              name: "Resize Sidebar"
            })

            yield* play
              .expect(sep)
              .toHaveAttribute("aria-orientation", "vertical")
            yield* play.expect(sep).toHaveAttribute("aria-valuenow", "30")

            yield* play.keydown(sep, "ArrowRight")
            expect(play.root.model()).toEqual([35, 65])

            yield* play.keydown(sep, "ArrowRight", { shift: true })
            expect(play.root.model()).toEqual([50, 50])

            yield* play.keydown(sep, "End")
            expect(play.root.model()).toEqual([60, 40])

            yield* play.keydown(sep, "Home")
            expect(play.root.model()).toEqual([15, 85])

            // Enter collapses collapsible sidebar to 0 and Enter again restores to 15
            yield* play.keydown(sep, "Enter")
            expect(play.root.model()).toEqual([0, 100])
            yield* play.keydown(sep, "Enter")
            expect(play.root.model()).toEqual([15, 85])
          })
        )

        yield* checkServer(ResizableHost, {})
      })
    ))

  const pane = (id: string, spec: Partial<PaneSpec> = {}) => ({
    id,
    label: id,
    ...spec
  })
  const collapsible = pane("side", { minSize: 15, collapsible: true })
  const drag = { button: 0, pointerId: 1, x: 100, y: 0 }

  it.each([
    ["horizontal", "rtl", "ArrowLeft", "ArrowRight"],
    ["vertical", "ltr", "ArrowDown", "ArrowUp"],
    ["vertical", "rtl", "ArrowDown", "ArrowUp"]
  ] as const)(
    "grows and shrinks a %s pane in %s with %s and %s",
    (orientation, dir, grow, shrink) =>
      runPlay(
        Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(Resizable, {
              panes: [pane("a"), pane("b")],
              sizes: [50, 50],
              orientation,
              dir
            })
            const sep = HtmlLocator.role("separator")
            yield* play.keydown(sep, grow)
            yield* play.keydown(sep, shrink)
            expect(play.root.emitted.map((event) => event.sizes)).toEqual([
              [55, 45],
              [45, 55]
            ])
          })
        )
      )
  )

  it("keeps a collapsed pane closed until its handle moves the other way", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const left = {
            panes: [collapsible, pane("main")],
            sizes: [0, 100],
            handle: "Resize side",
            shrink: "ArrowLeft",
            edge: "Home",
            grow: "ArrowRight",
            opened: [15, 85]
          }
          const right = {
            panes: [pane("list"), collapsible, pane("main")],
            sizes: [50, 0, 50],
            handle: "Resize list",
            shrink: "ArrowRight",
            edge: "End",
            grow: "ArrowLeft",
            opened: [35, 15, 50]
          }
          for (const { edge, grow, handle, opened, panes, shrink, sizes } of [
            left,
            right
          ]) {
            const play = yield* HtmlPlay.make(Resizable, { panes, sizes })
            const sep = HtmlLocator.role("separator", { name: handle })
            yield* play.keydown(sep, shrink)
            yield* play.keydown(sep, edge)
            yield* play.keydown(sep, grow)
            expect(play.root.emitted.map((event) => event.sizes)).toEqual([
              sizes,
              sizes,
              opened
            ])
          }
        })
      )
    ))

  it("closes a pane again when a drag returns to where it was collapsed", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Resizable, {
            panes: [collapsible, pane("main")],
            sizes: [0, 100]
          })
          const sep = HtmlLocator.role("separator")
          yield* play.fire(sep, "pointerdown", drag)
          yield* TestHost.settle
          for (const x of [99, 160, 100])
            yield* play.fire(sep, "pointermove", { ...drag, x })
          expect(play.root.emitted.map((event) => event.sizes)).toEqual([
            [0, 100],
            [30, 70],
            [0, 100]
          ])
        }).pipe(Effect.provide(measuredHost))
      )
    ))

  it.each([
    ["the neighbour's minimum", [30, 30, 40], {}, "5", "55", 55],
    ["the neighbour's maximum", [30, 30, 40], { maxSize: 40 }, "20", "55", 55],
    ["a collapsed neighbour", [60, 0, 40], collapsible, "5", "60", 60],
    [
      "a neighbour collapsed above its minimum",
      [54, 6, 40],
      { collapsible: true, collapsedSize: 6 },
      "5",
      "54",
      54
    ],
    ["a size under the minimum", [0, 30, 70], {}, "0", "25", 25],
    ["a size over the maximum", [60, 3, 37], {}, "5", "60", 58]
  ])("announces the range that %s leaves", (_, sizes, spec, min, max, end) =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Resizable, {
            panes: [pane("a"), pane("b", { ...spec, id: "b" }), pane("c")],
            sizes
          })
          const sep = HtmlLocator.role("separator", { name: "Resize a" })
          yield* play.expect(sep).toHaveAttribute("aria-valuemin", min)
          yield* play.expect(sep).toHaveAttribute("aria-valuemax", max)
          yield* play.keydown(sep, "End")
          expect(play.root.emitted[0]?.sizes[0]).toBe(end)
        })
      )
    )
  )

  it.each([
    ["Enter", [0, 0, 100], true],
    ["ArrowRight", [0, 10, 90], false]
  ])(
    "leaves a pane closed when %s finds no room for its minimum in %j",
    (key, sizes, neighbourCollapses) =>
      runPlay(
        Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(Resizable, {
              panes: [
                collapsible,
                pane("next", { collapsible: neighbourCollapses }),
                pane("main")
              ],
              sizes
            })
            yield* play.keydown(
              HtmlLocator.role("separator", { name: "Resize side" }),
              key
            )
            expect(play.root.emitted.map((event) => event.sizes)).toEqual([
              sizes
            ])
          })
        )
      )
  )
})

const CmdHostMsg = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Ran: { value: Schema.String }
})
const CommandHost = Html.component({
  name: "CommandHost",
  model: Schema.Struct({
    open: Schema.Boolean,
    lastRan: Schema.NullOr(Schema.String)
  }),
  message: CmdHostMsg
}).make({
  init: () => ({ open: false, lastRan: null }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Closed: ($) => $.evolve({ open: false }),
    Ran: ($, { value }) => $.evolve({ lastRan: value })
  },
  view: (h, model) =>
    Command(h, {
      props: {
        open: model.open,
        label: "Command palette",
        placeholder: "Type a command...",
        items: [
          {
            value: "git-push",
            label: "Git Push",
            group: "Git",
            shortcut: "⌘⇧P"
          },
          {
            value: "open-settings",
            label: "Open Settings",
            group: "App",
            keywords: ["preferences"]
          },
          { value: "toggle-theme", label: "Toggle Dark Theme", group: "App" }
        ]
      },
      onEmit: {
        RequestedOpen: () => CmdHostMsg.Opened(),
        RequestedClose: () => CmdHostMsg.Closed(),
        Selected: ({ value }) => CmdHostMsg.Ran({ value })
      }
    })
})

describe("Command", () => {
  it("checks movement in a fixed command list and still requires Escape for popups", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const props = {
            label: "Commands",
            open: true,
            items: [
              { value: "one", label: "First" },
              { value: "two", label: "Second" }
            ]
          }
          const fixed = yield* HtmlPlay.make(Command, props)
          yield* checkPattern(fixed, "combobox", {
            comboboxList: "always-visible"
          })
          expect(fixed.root.model()?.activeValue).toBe("two")

          const popup = yield* HtmlPlay.make(Command, props)
          const faults = yield* auditPattern(popup, "combobox")
          expect(faults.map((fault) => fault.rule)).toEqual([
            "combobox-escape-close"
          ])

          const closed = yield* HtmlPlay.make(CommandHost, {})
          const initial = yield* auditPattern(closed, "combobox", {
            comboboxList: "always-visible"
          })
          expect(initial.map((fault) => fault.rule)).toEqual([
            "combobox-always-visible"
          ])
          expect(closed.root.model()?.open).toBe(false)
        })
      )
    ))

  it("passes the a11y combobox check, fuzzy filters with <mark> highlights, executes on Enter, and passes checkServer", () =>
    runPlay(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(CommandHost, {})
            yield* checkPattern(play, "combobox")

            const input = HtmlLocator.role("combobox", {
              name: "Command palette"
            })
            yield* play.keydown(input, "ArrowDown")
            yield* play.type(input, "gp")
            // "gp" fuzzy-matches "Git Push" and highlights G and P with <mark>
            expect(play.root.all(Locator.tag("mark")).length).toBe(2)

            yield* play.keydown(input, "Enter")
            expect(play.root.model()?.lastRan).toBe("git-push")
            expect(play.root.model()?.open).toBe(false)
          })
        )

        yield* checkServer(CommandHost, {})
      })
    ))
})

describe("ImageCropper", () => {
  it("resizes a fixed ratio by its height with Shift+ArrowDown and Shift+ArrowUp", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          // 1:2 on a 200x100 image is a normalized ratio of 1 to 4.
          const play = yield* HtmlPlay.make(ImageCropper, {
            label: "Photo",
            src: "photo.png",
            alt: "",
            imageWidth: 200,
            imageHeight: 100,
            aspectRatio: 0.5,
            crop: { x: 0.1, y: 0.1, width: 0.1, height: 0.4 },
            step: 0.2
          })
          const region = HtmlLocator.role("application")
          yield* play.keydown(region, "ArrowDown", { shift: true })
          yield* play.keydown(region, "ArrowUp", { shift: true })
          expect(play.root.emitted.map(({ crop }) => crop)).toEqual([
            { x: 0.1, y: 0.1, width: 0.15, height: 0.6 },
            { x: 0.1, y: 0.1, width: 0.05, height: 0.2 }
          ])
        })
      )
    ))

  it("keeps the center when zooming in at the minimum size", () => {
    const crop = { x: 0.5, y: 0.5, width: 0.05, height: 0.05 }
    expect(zoomCropRect(crop, 1.1)).toEqual(crop)
  })
})

describe("AreaPicker", () => {
  it.each([
    ["ltr", 25],
    ["rtl", 75]
  ] as const)("reads the pressed point in %s", (dir, x) =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(AreaPicker, { label: "Focus", dir })
          yield* play.fire(
            Locator.attr("data-area-picker", ""),
            "pointerdown",
            { button: 0, pointerId: 1, x: 60, y: 30 }
          )
          yield* TestHost.settle
          expect(play.root.emitted.map(({ value }) => value)).toEqual([
            { x, y: 80 }
          ])
        }).pipe(Effect.provide(measuredHost))
      )
    )
  )
})

describe("Waterfall", () => {
  it.each([
    ["b", "ArrowUp", ["a"]],
    ["b", "ArrowDown", ["c"]],
    ["c", "Home", ["a"]],
    ["a", "End", ["c"]],
    ["a", "Home", ["a"]],
    ["c", "End", ["c"]],
    ["a", "ArrowUp", []],
    ["c", "ArrowDown", []],
    ["b", "x", []]
  ])("from %s, %s selects %j", (from, key, expected) =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Waterfall, {
            label: "Trace",
            spans: ["a", "b", "c"].map((id, startMs) => ({
              id,
              label: id,
              startMs,
              durationMs: 1
            }))
          })
          yield* play.keydown(
            HtmlLocator.role("button", { name: `${from}, 1ms` }),
            key
          )
          if (expected.length === 0) yield* play.expectIgnored()
          expect(play.root.emitted.map(({ id }) => id)).toEqual(expected)
        })
      )
    )
  )
})

describe("formatDurationMs", () => {
  it.each([
    [999.4, "999ms"],
    [999.6, "1.00s"],
    [-999.6, "-1.00s"]
  ])("rounds %d to %s", (ms, text) => {
    expect(formatDurationMs(ms)).toBe(text)
  })
})
