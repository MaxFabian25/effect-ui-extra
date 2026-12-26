import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  HtmlLocator,
  HtmlPlay,
  TestGlobalEvents,
  TestHtmlHost
} from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Deferred, Duration, Effect, Fiber, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { checkDirection, checkPattern } from "../../src/a11y/index.js"
import { checkServer } from "../../src/page/index.js"
import {
  addTokens,
  applyTriggerSelection,
  buildPaginationRange,
  Carousel,
  computeIndicatorGeometry,
  computeTreeCheckStates,
  detectTrigger,
  getCheckedByStrategy,
  initialStickToBottomState,
  InlineEdit,
  jumpToBottom,
  makeAsyncOptionsLoader,
  onStickContentGrowth,
  onStickScroll,
  Pagination,
  parseTokenText,
  ScrollPicker,
  SegmentedControl,
  stepTimeSegment,
  TimeInput,
  TokenInput,
  toggleTreeNodeCheck,
  TriggerMenu,
  TriggerMenuEvents
} from "../../src/widgets/index.js"
import type {
  AsyncOptionsState,
  ScrollPickerProps,
  TreeNode
} from "../../src/widgets/index.js"
import { runPlay } from "../play.js"

describe("StickToBottom", () => {
  it("follows streaming growth, pauses on scroll up, marks unseen, and resumes at bottom", () => {
    let s = initialStickToBottomState(true)
    const grown1 = onStickContentGrowth(s, {
      scrollTop: 100,
      scrollHeight: 400,
      clientHeight: 200
    })
    expect(grown1.shouldScrollToBottom).toBe(true)
    expect(grown1.state).toEqual({
      following: true,
      atBottom: true,
      unseen: false
    })

    s = onStickScroll(grown1.state, {
      scrollTop: 50,
      scrollHeight: 400,
      clientHeight: 200
    })
    expect(s).toEqual({ following: false, atBottom: false, unseen: false })

    const grown2 = onStickContentGrowth(s, {
      scrollTop: 50,
      scrollHeight: 520,
      clientHeight: 200
    })
    expect(grown2.shouldScrollToBottom).toBe(false)
    expect(grown2.state).toEqual({
      following: false,
      atBottom: false,
      unseen: true
    })

    const jumped = jumpToBottom()
    expect(jumped).toEqual({
      state: { following: true, atBottom: true, unseen: false },
      shouldScrollToBottom: true
    })
  })
})

describe("TreeChecked tri-state cascade", () => {
  const tree: ReadonlyArray<TreeNode> = [
    {
      value: "src",
      label: "src",
      children: [
        { value: "a", label: "a.ts" },
        { value: "b", label: "b.ts" }
      ]
    },
    { value: "readme", label: "README.md" }
  ]

  it("computes mixed parent state, cascades toggles, and supports leaves/parents/all strategies", () => {
    const partial = computeTreeCheckStates(tree, new Set(["a"]))
    expect(partial.get("src")).toBe("mixed")
    expect(partial.get("a")).toBe(true)
    expect(partial.get("b")).toBe(false)

    const allSrc = toggleTreeNodeCheck(tree, new Set(["a"]), "src")
    expect(Array.from(allSrc).sort()).toEqual(["a", "b"])
    expect(getCheckedByStrategy(tree, allSrc, "parents")).toEqual(["src"])
    expect(getCheckedByStrategy(tree, allSrc, "leaves")).toEqual(["a", "b"])
    expect(getCheckedByStrategy(tree, allSrc, "all")).toEqual(["src", "a", "b"])

    const cleared = toggleTreeNodeCheck(tree, allSrc, "src")
    expect(cleared.size).toBe(0)
  })
})

describe("AsyncOptionsLoader (debounced & fiber-interruptible under TestClock)", () => {
  it.effect(
    "cancels stale queries during debounce and resolves only the latest query",
    () =>
      Effect.gen(function* () {
        const calls: Array<string> = []
        const loader = yield* makeAsyncOptionsLoader<string>({
          debounceMs: 100,
          load: (q) =>
            Effect.sync(() => {
              calls.push(q)
              return [`match:${q}`]
            })
        })

        yield* loader.search("a")
        yield* TestClock.adjust(Duration.millis(50))
        yield* loader.search("ab")
        yield* TestClock.adjust(Duration.millis(120))
        yield* Effect.yieldNow

        const state = yield* loader.get
        expect(calls).toEqual(["ab"])
        expect(state.status).toBe("ready")
        expect(state.items).toEqual(["match:ab"])
      })
  )

  it.effect(
    "clears matches when filters change and distinguishes a failed read from an empty retry",
    () =>
      Effect.gen(function* () {
        let scope = "all"
        const calls: Array<string> = []
        const changes: Array<AsyncOptionsState<string, "offline">> = []
        const loader = yield* makeAsyncOptionsLoader<string, "offline">({
          debounceMs: 100,
          onChange: (state) => changes.push(state),
          load: (query) => {
            calls.push(`${scope}:${query}`)
            if (scope === "all") return Effect.succeed(["Alpha"])
            return calls.length === 2
              ? Effect.fail("offline")
              : Effect.succeed([])
          }
        })

        yield* loader.search("alpha")
        const initial = yield* loader.get
        yield* TestClock.adjust(100)
        const ready = yield* loader.get
        yield* loader.cancel
        expect(yield* loader.get).toEqual(ready)
        expect(ready).toMatchObject({ status: "ready", items: ["Alpha"] })

        scope = "team"
        yield* loader.search("alpha")
        const loading = yield* loader.get
        yield* TestClock.adjust(100)
        const failed = yield* loader.get
        yield* loader.cancel
        expect(yield* loader.get).toEqual(failed)

        yield* loader.search(failed.query)
        const retry = yield* loader.get
        yield* TestClock.adjust(100)
        const empty = yield* loader.get
        expect(calls).toEqual(["all:alpha", "team:alpha", "team:alpha"])
        expect(changes).toEqual([initial, ready, loading, failed, retry, empty])
        const pending = {
          query: "alpha",
          status: "loading",
          items: [],
          error: undefined
        }
        expect(loading).toMatchObject(pending)
        expect(failed).toMatchObject({
          ...pending,
          status: "error",
          error: "offline"
        })
        expect(retry).toMatchObject(pending)
        expect(empty).toMatchObject({ ...pending, status: "ready" })
      })
  )

  it.effect(
    "cancels a pending query to idle and skips short trimmed queries",
    () =>
      Effect.gen(function* () {
        const calls: Array<string> = []
        const changes: Array<AsyncOptionsState<string>> = []
        const loader = yield* makeAsyncOptionsLoader<string>({
          debounceMs: 100,
          minQueryLength: 2,
          onChange: (state) => changes.push(state),
          load: (query) => {
            calls.push(query)
            return Effect.succeed([query])
          }
        })

        yield* loader.search("alpha")
        yield* TestClock.adjust(100)
        yield* loader.search("beta")
        const pending = yield* loader.get
        yield* loader.cancel
        const cancelled = yield* loader.get
        yield* loader.cancel
        yield* TestClock.adjust(100)
        expect(yield* loader.get).toEqual(cancelled)
        expect(changes.slice(2)).toEqual([pending, cancelled])
        expect(pending).toMatchObject({
          query: "beta",
          status: "loading",
          items: []
        })
        expect(cancelled).toMatchObject({
          query: "beta",
          status: "idle",
          items: []
        })

        yield* loader.search(" a ")
        yield* TestClock.adjust(100)
        expect(yield* loader.get).toMatchObject({
          query: " a ",
          status: "idle",
          items: []
        })
        expect(calls).toEqual(["alpha"])
      })
  )

  const startCleanup = Effect.fnUntraced(function* (earlier: string) {
    const cleaning = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const cleanup = Deferred.succeed(cleaning, undefined).pipe(
      Effect.andThen(Deferred.await(release))
    )
    const calls: Array<string> = []
    const changes: Array<AsyncOptionsState<string>> = []
    const loader = yield* makeAsyncOptionsLoader<string>({
      debounceMs: 0,
      onChange: (state) => changes.push(state),
      load: (query) => {
        calls.push(query)
        if (query === "first") {
          return Effect.never.pipe(Effect.ensuring(cleanup))
        }
        if (query === "pending") return Effect.never
        return Effect.succeed([query])
      }
    })
    const run = (action: string) =>
      action === "cancel" ? loader.cancel : loader.search(action)

    yield* loader.search("first")
    const blocked = yield* Effect.forkChild(run(earlier), {
      startImmediately: true
    })
    yield* Deferred.await(cleaning)
    return { loader, run, blocked, release, calls, changes }
  })

  it.effect.each([
    ["middle", "latest", "ready"],
    ["middle", "middle", "ready"],
    ["middle", "cancel", "idle"],
    ["cancel", "pending", "loading"]
  ] as const)(
    "ignores the earlier $0 after $1 takes over",
    ([earlier, latest, status]) =>
      Effect.gen(function* () {
        const { loader, run, blocked, release, calls, changes } =
          yield* startCleanup(earlier)
        yield* run(latest)
        const current = yield* loader.get
        const emitted = changes.slice()
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(blocked)

        expect(yield* loader.get).toEqual(current)
        expect(changes).toEqual(emitted)
        expect(changes.at(-1)).toEqual(current)
        expect(current).toMatchObject({
          query: latest === "cancel" ? earlier : latest,
          status,
          items: status === "ready" ? [latest] : []
        })
        expect(calls).toEqual(
          latest === "cancel" ? ["first"] : ["first", latest]
        )
        yield* loader.cancel
      })
  )

  it.effect.each(["middle", "pending"])(
    "interrupting the middle caller cancels only its own request while %s loads",
    (current) =>
      Effect.gen(function* () {
        const { loader, blocked, release, calls, changes } =
          yield* startCleanup("middle")
        if (current === "pending") yield* loader.search("pending")
        const before = yield* loader.get
        yield* Fiber.interrupt(blocked)
        yield* Deferred.succeed(release, undefined)
        const after = yield* loader.get
        expect(before).toMatchObject({ query: current, status: "loading" })
        expect(changes.at(-1)).toEqual(after)
        if (current === "pending") {
          expect(after).toEqual(before)
          expect(calls).toEqual(["first", "pending"])
        } else {
          expect(after).toMatchObject({
            query: "middle",
            status: "idle",
            items: []
          })
          expect(calls).toEqual(["first"])
        }
        yield* loader.cancel
      })
  )
})

const PaginationHostMsg = UiSchema.TaggedEnum({
  SetPage: { page: Schema.Finite }
})
const PaginationHost = Html.component({
  name: "PaginationHost",
  model: Schema.Struct({ page: Schema.Finite }),
  message: PaginationHostMsg
}).make({
  init: () => ({ page: 1 }),
  update: { SetPage: (_, { page }) => ({ page }) },
  view: (h, model) =>
    Pagination(h, {
      props: { page: model.page, totalPages: 10 },
      onEmit: { PageChanged: ({ page }) => PaginationHostMsg.SetPage({ page }) }
    })
})

describe("Pagination", () => {
  it("builds smart ellipsis windows, navigates pages, and passes SSR purity", () =>
    runPlay(
      Effect.gen(function* () {
        expect(buildPaginationRange({ page: 6, totalPages: 20 })).toEqual([
          1,
          "ellipsis",
          5,
          6,
          7,
          "ellipsis",
          20
        ])
        yield* checkServer(PaginationHost, {})

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(PaginationHost, {})
            const prev = HtmlLocator.role("button", { name: "Previous page" })
            const next = HtmlLocator.role("button", { name: "Next page" })
            yield* play.expect(prev).toHaveAttribute("disabled", "")
            yield* play.click(next)
            yield* play
              .expect(HtmlLocator.role("button", { name: "Page 2" }))
              .toHaveAttribute("aria-current", "page")
          })
        )
      })
    ))
})

const TokenHostMsg = UiSchema.TaggedEnum({
  Set: { tokens: Schema.Array(Schema.String) }
})
const TokenHost = Html.component({
  name: "TokenHost",
  model: Schema.Struct({ tokens: Schema.Array(Schema.String) }),
  message: TokenHostMsg
}).make({
  init: () => ({ tokens: ["effect"] }),
  update: { Set: (_, { tokens }) => ({ tokens: [...tokens] }) },
  view: (h, model) =>
    TokenInput(h, {
      props: { label: "Tags", tokens: model.tokens },
      onEmit: {
        TokensChanged: ({ tokens }) => TokenHostMsg.Set({ tokens: [...tokens] })
      }
    })
})

describe("TokenInput", () => {
  it("parses comma/Enter tokens, deduplicates, and removes via Backspace highlight-then-delete", () =>
    runPlay(
      Effect.gen(function* () {
        expect(parseTokenText("alpha, beta\ngamma")).toEqual([
          "alpha",
          "beta",
          "gamma"
        ])
        expect(addTokens(["Effect"], ["effect", "Bun"])).toEqual([
          "Effect",
          "Bun"
        ])
        yield* checkServer(TokenHost, {})

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(TokenHost, {})
            const input = HtmlLocator.role("textbox", { name: "Tags" })
            yield* play.type(input, "bun,")
            yield* play
              .expect(HtmlLocator.role("button", { name: "Remove bun" }))
              .toExist()

            // First Backspace highlights last chip; Delete removes it
            yield* play.keydown(input, "Backspace")
            yield* play.keydown(input, "Delete")
            expect(
              HtmlLocator.queryAllByRole(play.root.container, "button", {
                name: "Remove bun"
              })
            ).toHaveLength(0)

            // Rejecting duplicate keeps draft instead of silently wiping it
            yield* play.type(input, "effect")
            yield* play.keydown(input, "Enter")
            yield* play.expect(input).toHaveValue("effect")
          })
        )
      })
    ))

  it("keeps refused tokens apart, and stays silent about a lone comma", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TokenInput, {
            label: "Tags",
            tokens: ["a", "b"]
          })
          const input = HtmlLocator.role("textbox", { name: "Tags" })
          const status = HtmlLocator.role("status")
          yield* play.type(input, ",")
          yield* play.expect(input).toHaveValue("")
          yield* play.expect(status).toHaveText("")
          yield* play.type(input, "a,b")
          yield* play.expect(input).toHaveValue("a, b")
          yield* play.expect(status).toHaveText("Item already added")
          yield* play.type(input, "a, bx")
          yield* play.expect(input).toHaveValue("a, bx")
          expect(play.root.emitted).toEqual([])
          yield* play.type(input, "a, bx,")
          expect(play.root.emitted.map(({ tokens }) => tokens)).toEqual([
            ["a", "b", "bx"]
          ])
        })
      )
    ))

  it.each([
    ["a1b-c;d", [",", "-", ";"], ["a1b", "c", "d"]],
    ["New York, Oslo", [", "], ["New York", "Oslo"]],
    ["a,b", ["", "."], ["a,b"]],
    ["a,b", [], ["a,b"]],
    [" , ", undefined, []]
  ])("splits %j at each of %j", (text, delimiters, tokens) => {
    expect(parseTokenText(text, delimiters)).toEqual(tokens)
  })
})

const SegHostMsg = UiSchema.TaggedEnum({ Set: { value: Schema.String } })
const SegHost = Html.component({
  name: "SegHost",
  props: Schema.Struct({
    dir: Schema.optional(Schema.Literals(["ltr", "rtl"]))
  }),
  model: Schema.Struct({ value: Schema.String }),
  message: SegHostMsg
}).make({
  init: () => ({ value: "day" }),
  update: { Set: (_, { value }) => ({ value }) },
  view: (h, model) =>
    SegmentedControl(h, {
      props: {
        label: "Range",
        value: model.value,
        dir: h.props.dir,
        options: [
          { value: "day", label: "Day" },
          { value: "week", label: "Week" },
          { value: "month", label: "Month" }
        ]
      },
      onEmit: { ValueChanged: ({ value }) => SegHostMsg.Set({ value }) }
    })
})

describe("SegmentedControl and sliding indicator geometry", () => {
  it("computes indicator geometry and passes the a11y radio-group + LTR/RTL checks", () =>
    runPlay(
      Effect.gen(function* () {
        expect(
          computeIndicatorGeometry(
            { left: 10, top: 0, width: 300, height: 40 },
            { left: 110, top: 0, width: 100, height: 40 }
          )
        ).toEqual({
          offset: 100,
          size: 100,
          cssVars: {
            "--indicator-offset": "100px",
            "--indicator-size": "100px"
          }
        })

        yield* Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(SegHost, {})
            yield* checkPattern(play, "radio-group")
          })
        )

        yield* checkDirection(
          (dir) => HtmlPlay.make(SegHost, { dir }),
          "radio-group"
        )
      })
    ))
})

const InlineHostMsg = UiSchema.TaggedEnum({ Saved: { value: Schema.String } })
const InlineHost = Html.component({
  name: "InlineHost",
  model: Schema.Struct({ title: Schema.String }),
  message: InlineHostMsg
}).make({
  init: () => ({ title: "Draft" }),
  update: { Saved: (_, { value }) => ({ title: value }) },
  view: (h, model) =>
    InlineEdit(h, {
      props: { label: "Title", value: model.title },
      onEmit: {
        Committed: ({ value }) => InlineHostMsg.Saved({ value }),
        Cancelled: () => undefined
      }
    })
})

describe("InlineEdit", () => {
  it("enters edit mode on click, reverts on Escape, and commits on Enter", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(InlineHost, {})
          const btn = HtmlLocator.role("button", { name: "Title: Draft" })
          yield* play.click(btn)

          const input = HtmlLocator.role("textbox", { name: "Title" })
          yield* play.type(input, "Temporary")
          yield* play.keydown(input, "Escape")
          yield* play
            .expect(HtmlLocator.role("button", { name: "Title: Draft" }))
            .toExist()

          yield* play.click(
            HtmlLocator.role("button", { name: "Title: Draft" })
          )
          yield* play.type(
            HtmlLocator.role("textbox", { name: "Title" }),
            "Published"
          )
          yield* play.keydown(
            HtmlLocator.role("textbox", { name: "Title" }),
            "Enter"
          )
          yield* play
            .expect(HtmlLocator.role("button", { name: "Title: Published" }))
            .toExist()
        })
      )
    ))
})

const TriggerHostMsg = UiSchema.TaggedEnum({
  Set: { text: Schema.String, caret: Schema.Finite }
})
const TriggerHost = Html.component({
  name: "TriggerHost",
  model: Schema.Struct({ text: Schema.String, caret: Schema.Finite }),
  message: TriggerHostMsg
}).make({
  init: () => ({ text: "Hi @al", caret: 6 }),
  update: { Set: (_, { caret, text }) => ({ text, caret }) },
  view: (h, model) =>
    TriggerMenu(h, {
      props: {
        label: "Composer",
        text: model.text,
        caret: model.caret,
        suggestions: [
          { value: "alice", label: "Alice" },
          { value: "bob", label: "Bob" }
        ]
      },
      onEmit: {
        TextChanged: ({ caret, text }) => TriggerHostMsg.Set({ text, caret }),
        SuggestionApplied: ({ caret, text }) =>
          TriggerHostMsg.Set({ text, caret })
      }
    })
})

describe("TriggerMenu and caret parser", () => {
  const apple = { value: "apple", label: "Apple" }
  const banana = { value: "banana", label: "Banana" }
  const cherry = { value: "cherry", label: "Cherry" }
  const mentions = {
    label: "Mentions",
    text: "@",
    caret: 1,
    suggestions: [apple, banana, cherry]
  }
  const box = HtmlLocator.role("combobox", { name: "Mentions" })
  const selected = Locator.attr("aria-selected", "true")
  const appliedApple = TriggerMenuEvents.SuggestionApplied({
    trigger: "@",
    value: "apple",
    text: "@apple ",
    caret: 7
  })

  it("keeps the keyboard choice when suggestions reorder for the same query", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TriggerMenu, mentions)
          yield* play.keydown(box, "ArrowDown")
          yield* play.keydown(box, "ArrowDown")
          yield* play.expect(selected).toHaveText("Cherry")

          play.root.setProps({
            ...mentions,
            suggestions: [{ ...cherry, insertText: "@pie" }, apple, banana]
          })
          yield* play.expect(selected).toHaveText("Cherry")
          const id = Locator.get(play.root.container, selected).attrs?.id
          expect(id).toBeTypeOf("string")
          yield* play.expect(box).toHaveAttribute("aria-activedescendant", id)
          yield* play.keydown(box, "Enter")
          expect(play.root.emitted).toEqual([
            TriggerMenuEvents.SuggestionApplied({
              trigger: "@",
              value: "cherry",
              text: "@pie ",
              caret: 5
            })
          ])
        })
      )
    ))

  it("requires a fresh choice when the selected suggestion disappears", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TriggerMenu, mentions)
          yield* play.keydown(box, "ArrowDown")
          yield* play.expect(selected).toHaveText("Banana")

          play.root.setProps({ ...mentions, suggestions: [apple, cherry] })
          yield* play.expect(selected).toBeAbsent()
          yield* play
            .expect(box)
            .toHaveAttribute("aria-activedescendant", false)
          yield* play.keydown(box, "Enter")
          yield* play.expectIgnored()
          expect(play.root.emitted).toEqual([])

          yield* play.keydown(box, "ArrowDown")
          yield* play.expect(selected).toHaveText("Apple")
          yield* play.keydown(box, "Enter")
          expect(play.root.emitted).toEqual([appliedApple])
        })
      )
    ))

  it("uses the first match again when the parent changes the query", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TriggerMenu, mentions)
          yield* play.keydown(box, "ArrowDown")
          yield* play.expect(selected).toHaveText("Banana")
          play.root.setProps({ ...mentions, text: "@a", caret: 2 })
          yield* play.expect(HtmlLocator.role("option")).toHaveCount(2)
          yield* play.expect(selected).toHaveText("Apple")
          const id = Locator.get(play.root.container, selected).attrs?.id
          expect(id).toBeTypeOf("string")
          yield* play.expect(box).toHaveAttribute("aria-activedescendant", id)
          yield* play.keydown(box, "Enter")
          expect(play.root.emitted).toEqual([appliedApple])
        })
      )
    ))

  it("ignores emails, detects @mentions, and replaces the exact trigger range on Enter", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          expect(detectTrigger("mail a@b.com", 12)).toBeUndefined()
          const match = detectTrigger("hello @ali", 10)
          expect(match).toEqual({
            trigger: "@",
            query: "ali",
            rangeStart: 6,
            rangeEnd: 10
          })
          expect(
            match && applyTriggerSelection("hello @ali!", match, "@alice")
          ).toEqual({ text: "hello @alice !", caret: 13 })

          const play = yield* HtmlPlay.make(TriggerHost, {})
          const input = HtmlLocator.role("combobox", { name: "Composer" })
          yield* play
            .expect(HtmlLocator.role("option", { name: "Alice" }))
            .toExist()
          yield* play.keydown(input, "Enter")
          yield* play.expect(input).toHaveValue("Hi @alice ")
        })
      )
    ))
})

const press = { button: 0, pointerId: 1, x: 100, y: 100 }

describe("ScrollPicker", () => {
  const options = ["a", "b", "c", "d"].map((value) => ({ value, label: value }))
  const picker = Effect.fnUntraced(function* (
    props: Partial<ScrollPickerProps>
  ) {
    const play = yield* HtmlPlay.make(ScrollPicker, {
      label: "Wheel",
      options,
      ...props
    })
    const values = () => play.root.emitted.map(({ value }) => value).join("")
    const drag = Effect.fnUntraced(function* (
      name: string,
      ys: ReadonlyArray<number>
    ) {
      const option = HtmlLocator.role("option", { name })
      yield* play.fire(option, "pointerdown", press)
      for (const y of ys)
        yield* play.fire(option, "pointermove", { ...press, y })
      yield* play.fire(option, "pointerup", press)
      yield* play.fire(option, "click", { ...press, clickCount: 1 })
      if (!values().endsWith(name)) yield* play.expectIgnored()
    })
    return { play, drag, values }
  })

  it("selects a clicked option", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const { play, values } = yield* picker({})
          yield* play.click(HtmlLocator.role("option", { name: "c" }))
          expect(values()).toBe("c")
        })
      )
    ))

  it.each([
    ["a shaky click selects the option", "c", [94], "c"],
    ["a drag keeps the dragged option", "d", [60], "b"],
    ["dragging back returns to the start", "c", [60, 100], "ba"],
    ["a drag against the end is no click", "c", [120], ""]
  ])("%s", (_, name, ys, expected) =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const { drag, values } = yield* picker({})
          yield* drag(name, ys)
          expect(values()).toBe(expected)
        })
      )
    )
  )

  it("still takes a click after a drag, from a screen reader and a mouse", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const { drag, play, values } = yield* picker({})
          yield* drag("d", [60])
          yield* play.fire(HtmlLocator.role("option", { name: "c" }), "click", {
            ...press,
            clickCount: 0
          })
          yield* play.click(HtmlLocator.role("option", { name: "a" }))
          expect(values()).toBe("bca")
        })
      )
    ))

  it("selects nothing for an unknown value, and a small move keeps it so", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const { play, values } = yield* picker({ value: "gone" })
          const wheel = HtmlLocator.role("listbox")
          yield* play.expect(Locator.attr("aria-selected", "true")).toBeAbsent()
          yield* play
            .expect(wheel)
            .toHaveAttribute("aria-activedescendant", false)
          yield* play.fire(wheel, "pointerdown", press)
          yield* play.fire(wheel, "pointermove", { ...press, y: 99 })
          expect(values()).toBe("")
          yield* play.keydown(wheel, "ArrowDown")
          expect(values()).toBe("a")
        })
      )
    ))

  it("goes to the first and last enabled option with Home and End", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const { play, values } = yield* picker({
            options: options.map((option) => ({
              ...option,
              disabled: option.value === "a" || option.value === "d"
            }))
          })
          const wheel = HtmlLocator.role("listbox")
          yield* play.keydown(wheel, "End")
          yield* play.keydown(wheel, "Home")
          expect(values()).toBe("cb")
        })
      )
    ))
})

describe("TimeInput", () => {
  it("drags a segment while another one loses focus", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TimeInput, {
            label: "Start",
            value: "10:30"
          })
          const minute = HtmlLocator.role("spinbutton", { name: "Minute" })
          yield* play.fire(minute, "pointerdown", press)
          yield* play.fire(
            HtmlLocator.role("spinbutton", { name: "Hour" }),
            "blur",
            {}
          )
          yield* play.fire(minute, "pointermove", { ...press, y: 60 })
          expect(play.root.emitted.map(({ value }) => value)).toEqual(["10:32"])
        })
      )
    ))

  it("ends a drag when the window loses focus", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeInput, {
        label: "Start",
        value: "10:30"
      })
      const minute = HtmlLocator.role("spinbutton", { name: "Minute" })
      yield* play.fire(minute, "pointerdown", press)
      yield* TestHost.settle
      expect(play.root.model()?.drag).not.toBeNull()
      yield* TestGlobalEvents.fire("window", "blur")
      yield* TestHost.settle
      expect(play.root.model()?.drag).toBeNull()
    }).pipe(
      Effect.provide(Layer.merge(TestHost.layer(), TestGlobalEvents.layer)),
      Effect.scoped,
      Effect.runPromise
    ))

  it.each([
    [24, "00", "0"],
    [12, "12", "1"]
  ] as const)(
    "shows and steps an empty value as midnight on a %d-hour clock",
    (hourCycle, shown, min) =>
      runPlay(
        Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(TimeInput, {
              label: "Start",
              value: "",
              hourCycle
            })
            const hour = HtmlLocator.role("spinbutton", { name: "Hour" })
            yield* play.expect(hour).toHaveText(shown)
            yield* play.expect(hour).toHaveAttribute("aria-valuemin", min)
            yield* play.keydown(hour, "ArrowUp")
            expect(play.root.emitted.map(({ value }) => value)).toEqual([
              "01:00"
            ])
          })
        )
      )
  )

  it("moves the focus between segments with ArrowRight and ArrowLeft", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(TimeInput, {
            label: "Start",
            value: "10:30"
          })
          const hour = HtmlLocator.role("spinbutton", { name: "Hour" })
          const minute = HtmlLocator.role("spinbutton", { name: "Minute" })
          yield* play.focus(hour)
          yield* play.keydown(hour, "ArrowRight")
          yield* play.expect(minute).toBeFocused()
          yield* play.keydown(minute, "ArrowLeft")
          yield* play.expect(hour).toBeFocused()
        }).pipe(Effect.provide(TestHtmlHost.layer()))
      )
    ))

  it.each(["minute", "period"] as const)("steps %s by 0 nowhere", (segment) => {
    const time = { hours: 1, minutes: 0, seconds: 0 }
    expect(stepTimeSegment(time, segment, 0)).toEqual(time)
  })
})

describe("Carousel", () => {
  const slides = ["one", "two", "three"].map((id) => ({
    id,
    label: id,
    content: id
  }))

  it.each(["ltr", "rtl"] as const)(
    "moves the track with the pointer in %s",
    (dir) =>
      runPlay(
        Effect.scoped(
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(Carousel, {
              label: "Slides",
              slides,
              index: 1,
              dir
            })
            const track = Locator.attr("data-carousel-track", "")
            yield* play.fire(track, "pointerdown", press)
            yield* play.fire(track, "pointermove", { ...press, x: 110 })
            yield* play
              .expect(track)
              .toHaveStyle({ transform: "translate3d(10px, 0, 0)" })
          })
        )
      )
  )

  it("goes back with the previous button and stays within the slides", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Carousel, {
            label: "Slides",
            slides
          })
          const region = HtmlLocator.role("region")
          yield* play.click(HtmlLocator.role("button", { name: "Next slide" }))
          yield* play.expect(region).toHaveAttribute("data-index", "1")
          yield* play.click(
            HtmlLocator.role("button", { name: "Previous slide" })
          )
          yield* play.expect(region).toHaveAttribute("data-index", "0")
          yield* play.keydown(region, "ArrowLeft")
          expect(play.root.emitted).toMatchObject([{ index: 1 }, { index: 0 }])

          const beyond = yield* HtmlPlay.make(Carousel, {
            label: "Slides",
            slides,
            index: 9
          })
          yield* beyond.expect(region).toHaveAttribute("data-index", "2")
          expect(beyond.root.model()?.index).toBe(2)
        })
      )
    ))

  it("names the paused button for what it does, without a pressed state", () =>
    runPlay(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Carousel, {
            label: "Slides",
            slides,
            autoplay: true
          })
          yield* play.click(
            HtmlLocator.role("button", { name: "Pause slide show" })
          )
          yield* play
            .expect(HtmlLocator.role("button", { name: "Play slide show" }))
            .toHaveAttribute("aria-pressed", false)
        })
      )
    ))
})
