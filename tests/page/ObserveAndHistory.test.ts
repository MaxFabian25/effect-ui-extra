import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Redacted, Stream } from "effect"
import {
  PageHistory,
  pageHistoryLayer,
  PageObserver,
  pageObserverLayer,
  REDACTED_PLACEHOLDER
} from "../../src/page/index.js"
import type { ChangeSource, HistoryActionResult } from "../../src/page/index.js"

const makeLayer = (options?: Parameters<typeof pageHistoryLayer>[0]) =>
  pageHistoryLayer(options).pipe(Layer.provideMerge(pageObserverLayer))

const makeFields = Effect.fnUntraced(function* (
  initial: Readonly<Record<string, unknown>>
) {
  const observer = yield* PageObserver
  const history = yield* PageHistory
  const state = { ...initial }
  for (const ref of Object.keys(initial)) {
    yield* observer.registerTarget(ref, (_key, value) =>
      Effect.sync(() => {
        state[ref] = value
        return true
      })
    )
  }
  const edit = (
    ref: string,
    value: unknown,
    source: ChangeSource,
    transactionKey?: string
  ) =>
    Effect.suspend(() => {
      const previous = state[ref]
      state[ref] = value
      return observer.commit({
        ref,
        label: ref,
        key: "value",
        previous,
        value,
        source,
        reason: "edit",
        transactionKey
      })
    })
  return { edit, history, observer, state }
})

const outcomesOf = (result: HistoryActionResult) =>
  result.outcomes.map((o) => `${o.entry.ref}: ${o.outcome}`)

describe("PageObserver and PageHistory (coalesced Undo/Redo, redaction, and undoAgent)", () => {
  it.effect(
    "coalesces drag steps into one committed change and drops no-op drags",
    () =>
      Effect.gen(function* () {
        const observer = yield* PageObserver

        // Slider drag: 20 -> 35 -> 50 -> commit 65
        yield* observer.recordStep({
          ref: "audio/volume",
          label: "Volume",
          key: "value",
          previous: 20,
          value: 35,
          source: "pointer",
          reason: "drag"
        })
        yield* observer.recordStep({
          ref: "audio/volume",
          label: "Volume",
          key: "value",
          previous: 35,
          value: 50,
          source: "pointer",
          reason: "drag"
        })
        const committed = yield* observer.commit({
          ref: "audio/volume",
          label: "Volume",
          key: "value",
          previous: 50,
          value: 65,
          source: "pointer",
          reason: "drag-end"
        })

        expect(committed?.previous).toBe(20)
        expect(committed?.value).toBe(65)

        // Dragging away and back to original value commits nothing
        yield* observer.recordStep({
          ref: "audio/volume",
          label: "Volume",
          key: "value",
          previous: 65,
          value: 90,
          source: "pointer",
          reason: "drag"
        })
        const noop = yield* observer.commit({
          ref: "audio/volume",
          label: "Volume",
          key: "value",
          previous: 90,
          value: 65,
          source: "pointer",
          reason: "drag-end"
        })
        expect(noop).toBeUndefined()

        const log = yield* observer.log
        expect(log.length).toBe(1)
        expect(log[0]?.previous).toBe(20)
        expect(log[0]?.value).toBe(65)
      }).pipe(Effect.provide(pageObserverLayer))
  )

  it.effect(
    "supports coalesced undo/redo, checkpoints, branching after seek, and never re-records history changes",
    () =>
      Effect.gen(function* () {
        const observer = yield* PageObserver
        const history = yield* PageHistory

        const state: Record<string, unknown> = {
          title: "Draft",
          theme: "light"
        }
        yield* observer.registerTarget("doc/title", (_key, val) =>
          Effect.sync(() => {
            state.title = val
            return true
          })
        )
        yield* observer.registerTarget("prefs/theme", (_key, val) =>
          Effect.sync(() => {
            state.theme = val
            return true
          })
        )

        // Rapid typing edits coalesce into one undo entry
        yield* observer.commit({
          ref: "doc/title",
          label: "Title",
          key: "value",
          previous: "Draft",
          value: "Draft 1",
          source: "keyboard",
          reason: "typing"
        })
        state.title = "Draft 1"
        yield* observer.commit({
          ref: "doc/title",
          label: "Title",
          key: "value",
          previous: "Draft 1",
          value: "Draft 12",
          source: "keyboard",
          reason: "typing"
        })
        state.title = "Draft 12"

        // Checkpoint starts a new undo group
        yield* history.checkpoint
        yield* observer.commit({
          ref: "prefs/theme",
          label: "Theme",
          key: "value",
          previous: "light",
          value: "dark",
          source: "pointer",
          reason: "click"
        })
        state.theme = "dark"

        const snap1 = yield* history.snapshot
        expect(snap1.entries.length).toBe(2)
        expect(snap1.entries[0]?.previous).toBe("Draft")
        expect(snap1.entries[0]?.value).toBe("Draft 12")
        expect(snap1.canUndo).toBe(true)
        expect(snap1.canRedo).toBe(false)

        // Undo theme -> light
        const u1 = yield* history.undo
        expect(u1.applied).toBe(true)
        expect(state.theme).toBe("light")

        // Undo coalesced title -> Draft
        const u2 = yield* history.undo
        expect(u2.applied).toBe(true)
        expect(state.title).toBe("Draft")

        // Redo title -> Draft 12
        const r1 = yield* history.redo
        expect(r1.applied).toBe(true)
        expect(state.title).toBe("Draft 12")

        // Making a new edit after seeking drops the redo branch (theme=dark)
        yield* observer.commit({
          ref: "prefs/theme",
          label: "Theme",
          key: "value",
          previous: "light",
          value: "system",
          source: "pointer",
          reason: "click"
        })
        state.theme = "system"

        const snap2 = yield* history.snapshot
        expect(snap2.entries.length).toBe(2)
        expect(snap2.entries[1]?.value).toBe("system")
        expect(snap2.canRedo).toBe(false)
      }).pipe(Effect.provide(makeLayer()))
  )

  it.effect(
    "undoAgent() rolls back all AI agent changes in reverse order while preserving user edits and never restoring redacted secrets",
    () =>
      Effect.gen(function* () {
        const observer = yield* PageObserver
        const history = yield* PageHistory

        const state: Record<string, unknown> = {
          name: "Initial",
          budget: 100,
          apiKey: "orig-secret",
          note: "user-initial"
        }
        let secretRestoreCalls = 0

        yield* observer.registerTarget("proj/name", (_k, v) =>
          Effect.sync(() => {
            state.name = v
            return true
          })
        )
        yield* observer.registerTarget("proj/budget", (_k, v) =>
          Effect.sync(() => {
            state.budget = v
            return true
          })
        )
        yield* observer.registerTarget("proj/apiKey", (_k, v) =>
          Effect.sync(() => {
            secretRestoreCalls++
            state.apiKey = v
            return true
          })
        )
        yield* observer.registerTarget("proj/note", (_k, v) =>
          Effect.sync(() => {
            state.note = v
            return true
          })
        )

        // 1. User makes a manual edit
        yield* observer.commit({
          ref: "proj/note",
          label: "Note",
          key: "value",
          previous: "user-initial",
          value: "keep-this-user-edit",
          source: "keyboard",
          reason: "typing"
        })
        state.note = "keep-this-user-edit"

        // 2. Agent makes two normal edits + one Schema.Redacted edit
        yield* observer.commit({
          ref: "proj/name",
          label: "Project name",
          key: "value",
          previous: "Initial",
          value: "Agent Renamed",
          source: "agent",
          reason: "agent-action"
        })
        state.name = "Agent Renamed"

        yield* observer.commit({
          ref: "proj/budget",
          label: "Budget",
          key: "value",
          previous: 100,
          value: 500,
          source: "agent",
          reason: "agent-action"
        })
        state.budget = 500

        yield* observer.commit({
          ref: "proj/apiKey",
          label: "API Key",
          key: "value",
          previous: Redacted.make("orig-secret"),
          value: Redacted.make("new-secret-value"),
          source: "agent",
          reason: "agent-action"
        })
        state.apiKey = "new-secret-value"

        // Verify raw secret never entered observer log or history
        const log = yield* observer.log
        const secretEntry = log.find((e) => e.ref === "proj/apiKey")
        expect(secretEntry?.redacted).toBe(true)
        expect(secretEntry?.previous).toBe(REDACTED_PLACEHOLDER)
        expect(secretEntry?.value).toBe(REDACTED_PLACEHOLDER)
        expect(JSON.stringify(log)).not.toContain("new-secret-value")
        expect(JSON.stringify(log)).not.toContain("orig-secret")

        // Roll back all agent actions
        const res = yield* history.undoAgent
        expect(res.revertedCount).toBe(2)
        expect(res.skippedRedacted.length).toBe(1)
        expect(res.missingTargets).toEqual([])

        // Agent's non-secret edits rolled back; user's edit kept; redacted field untouched!
        expect(state.name).toBe("Initial")
        expect(state.budget).toBe(100)
        expect(state.note).toBe("keep-this-user-edit")
        expect(state.apiKey).toBe("new-secret-value")
        expect(secretRestoreCalls).toBe(0)
      }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("folds no edit into the entry before a checkpoint", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ t: 0 })
      yield* edit("t", 1, "keyboard")
      yield* history.checkpoint
      yield* edit("t", 2, "keyboard")
      yield* edit("t", 1, "keyboard")
      yield* edit("t", 3, "keyboard")

      yield* history.undo
      expect(state.t).toBe(1)
      yield* history.undo
      expect(state.t).toBe(0)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("redo leaves out the changes that undoAgent reverted", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ a: 0, b: 0, c: 0 })
      yield* edit("a", 1, "keyboard")
      yield* edit("b", 1, "agent")
      yield* edit("c", 1, "keyboard")
      yield* edit("b", 2, "agent")
      yield* history.undoAgent
      yield* history.undo
      yield* history.undo
      expect(state).toEqual({ a: 0, b: 0, c: 0 })

      yield* history.redo
      yield* history.redo
      expect(state).toEqual({ a: 1, b: 0, c: 1 })
      expect((yield* history.snapshot).canRedo).toBe(false)
      expect((yield* history.redo).applied).toBe(false)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent keeps a later edit of the same field", () =>
    Effect.gen(function* () {
      const { edit, history, observer, state } = yield* makeFields({
        name: "X"
      })
      yield* edit("name", "agent 0", "agent")
      yield* history.checkpoint
      yield* edit("name", "agent 1", "agent")
      yield* edit("name", "user 1", "keyboard")
      yield* edit("name", "agent 2", "agent")
      yield* edit("name", "user 2", "keyboard")
      const commits = (yield* observer.log).length

      expect((yield* history.undoAgent).revertedCount).toBe(3)
      expect(state.name).toBe("user 2")
      expect((yield* observer.log).length).toBe(commits)

      yield* history.undo
      expect(state.name).toBe("user 1")
      yield* history.undo
      expect(state.name).toBe("X")
      yield* history.redo
      yield* history.redo
      expect(state.name).toBe("user 2")
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent tells two keys of one ref apart", () =>
    Effect.gen(function* () {
      const observer = yield* PageObserver
      const history = yield* PageHistory
      const box: Record<string, unknown> = { width: 2, height: 2 }
      yield* observer.registerTarget("box", (key, value) =>
        Effect.sync(() => {
          box[key] = value
          return true
        })
      )
      const edit = { ref: "box", label: "Box", reason: "edit", value: 2 }
      yield* observer.commit({
        ...edit,
        key: "width",
        previous: 1,
        source: "agent"
      })
      yield* observer.commit({
        ...edit,
        key: "height",
        previous: 0,
        source: "keyboard"
      })

      yield* history.undoAgent
      expect(box).toEqual({ width: 1, height: 2 })
      yield* history.undo
      expect(box).toEqual({ width: 1, height: 0 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("keeps redaction state separate for colliding field strings", () =>
    Effect.gen(function* () {
      const observer = yield* PageObserver
      const history = yield* PageHistory
      const state: Record<string, unknown> = {
        plain: 1,
        secret: "new-secret"
      }
      let secretRestoreCalls = 0

      yield* observer.registerTarget("a", (key, value) =>
        Effect.sync(() => {
          if (key === "b::c") state.plain = value
          return true
        })
      )
      yield* observer.registerTarget("a::b", (key, value) =>
        Effect.sync(() => {
          if (key === "c") {
            secretRestoreCalls++
            state.secret = value
          }
          return true
        })
      )

      yield* observer.commit({
        ref: "a",
        label: "Plain field",
        key: "b::c",
        previous: 0,
        value: 1,
        source: "keyboard",
        reason: "edit"
      })
      yield* observer.commit({
        ref: "a::b",
        label: "Secret field",
        key: "c",
        previous: Redacted.make("old-secret"),
        value: Redacted.make("new-secret"),
        source: "keyboard",
        reason: "edit"
      })

      expect((yield* history.undo).skippedRedacted).toBe(true)
      const plainUndo = yield* history.undo
      expect(plainUndo.applied).toBe(true)
      expect(state.plain).toBe(0)
      expect(state.secret).toBe("new-secret")
      expect(secretRestoreCalls).toBe(0)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent also corrects an undone edit of the same field", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ name: "X" })
      yield* edit("name", "agent", "agent")
      yield* edit("name", "user", "keyboard")
      yield* history.undo
      yield* history.undoAgent
      expect(state.name).toBe("X")

      yield* history.redo
      expect(state.name).toBe("user")
      yield* history.undo
      expect(state.name).toBe("X")
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent keeps an edit that is made while it restores", () =>
    Effect.gen(function* () {
      const { edit, history, observer, state } = yield* makeFields({
        name: "X",
        note: ""
      })
      yield* edit("name", "agent", "agent")
      yield* edit("name", "user", "keyboard")
      yield* history.undo
      yield* observer.registerTarget("name", (_key, value) =>
        Effect.gen(function* () {
          state.name = value
          yield* edit("note", "typed", "keyboard")
          return true
        })
      )
      yield* history.undoAgent
      expect(state).toEqual({ name: "X", note: "typed" })

      yield* history.undo
      expect(state).toEqual({ name: "X", note: "" })
      yield* history.redo
      expect(state).toEqual({ name: "X", note: "typed" })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent keeps a later secret and its placeholder", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ key: "X" })
      yield* edit("key", "agent", "agent")
      yield* edit("key", Redacted.make("secret"), "keyboard")
      yield* history.undoAgent
      expect(state.key).toEqual(Redacted.make("secret"))
      expect((yield* history.snapshot).entries[1]?.previous).toBe(
        REDACTED_PLACEHOLDER
      )
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent reports every change of a field without a target", () =>
    Effect.gen(function* () {
      const observer = yield* PageObserver
      const history = yield* PageHistory
      const base = { ref: "gone", label: "Gone", key: "value", reason: "edit" }
      yield* observer.commit({
        ...base,
        previous: 0,
        value: 1,
        source: "agent"
      })
      yield* history.checkpoint
      yield* observer.commit({
        ...base,
        previous: 1,
        value: 2,
        source: "agent"
      })

      const result = yield* history.undoAgent
      expect(result.revertedCount).toBe(0)
      expect(result.missingTargets.map((e) => e.value)).toEqual([2, 1])
    }).pipe(Effect.provide(makeLayer()))
  )
})

describe("PageHistory transactions", () => {
  it.effect("one undo and one redo move every change of a transaction", () =>
    Effect.gen(function* () {
      const { edit, history, observer, state } = yield* makeFields({
        before: 0,
        a: 0,
        b: 0
      })
      yield* edit("before", 1, "keyboard")
      yield* edit("a", 1, "agent", "t")
      yield* edit("b", 1, "agent", "t")
      yield* edit("a", 2, "agent", "t")
      expect(
        (yield* history.snapshot).entries.map((entry) => entry.step)
      ).toEqual([1, 2, 2, 2])

      const undone = yield* history.undo
      expect(state).toEqual({ before: 1, a: 0, b: 0 })
      expect(undone.outcomes.map((o) => [o.entry.ref, o.entry.value])).toEqual([
        ["a", 2],
        ["b", 1],
        ["a", 1]
      ])
      expect(undone.entry).toBe(undone.outcomes[0]?.entry)
      expect(undone).toMatchObject({
        applied: true,
        skippedRedacted: false,
        missingTarget: false
      })
      expect(yield* history.snapshot).toMatchObject({
        cursor: 1,
        canUndo: true,
        canRedo: true
      })

      const redone = yield* history.redo
      expect(state).toEqual({ before: 1, a: 2, b: 1 })
      expect(redone.outcomes.map((o) => o.entry.value)).toEqual([1, 1, 2])
      expect(yield* history.snapshot).toMatchObject({
        cursor: 4,
        canRedo: false
      })
      expect(
        (yield* observer.log)
          .slice(4)
          .map((c) => [c.ref, c.previous, c.value, c.reason])
      ).toEqual([
        ["a", 2, 1, "undo"],
        ["b", 1, 0, "undo"],
        ["a", 1, 0, "undo"],
        ["a", 0, 1, "redo"],
        ["b", 0, 1, "redo"],
        ["a", 1, 2, "redo"]
      ])
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("an edit after an undo doesn't fold into the entry before it", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ a: 0 })
      yield* edit("a", 1, "keyboard")
      yield* history.checkpoint
      yield* edit("a", 2, "keyboard")
      yield* history.undo
      yield* edit("a", 3, "keyboard")
      yield* history.undo
      expect(state.a).toBe(1)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undo and redo at the ends report and publish nothing", () =>
    Effect.gen(function* () {
      const { edit, history } = yield* makeFields({ a: 0 })
      const published = yield* history.changes.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true })
      )
      const nothing = {
        applied: false,
        skippedRedacted: false,
        missingTarget: false,
        outcomes: []
      }
      expect(yield* history.undo).toEqual(nothing)
      expect(yield* history.redo).toEqual(nothing)
      yield* edit("a", 1, "keyboard")
      expect((yield* Fiber.join(published))[0]?.cursor).toBe(1)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect.each<{
    readonly name: string
    readonly between: "checkpoint" | "undo-redo" | "undoAgent" | "edit"
  }>([
    { name: "a checkpoint", between: "checkpoint" },
    { name: "an undo and a redo", between: "undo-redo" },
    { name: "undoAgent", between: "undoAgent" },
    { name: "an edit without a key", between: "edit" }
  ])("$name separates two transactions with one key", ({ between }) =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ a: 0, b: 0, x: 0 })
      yield* edit("a", 1, "keyboard", "t")
      if (between === "checkpoint") yield* history.checkpoint
      if (between === "undo-redo") {
        yield* history.undo
        yield* history.redo
      }
      if (between === "undoAgent") yield* history.undoAgent
      if (between === "edit") yield* edit("x", 1, "keyboard")
      yield* edit("b", 1, "keyboard", "t")

      yield* history.undo
      expect(state).toMatchObject({ a: 1, b: 0 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("different keys and edits without a key take one undo each", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({
        a: 0,
        b: 0,
        c: 0,
        d: 0
      })
      yield* edit("a", 1, "keyboard", "t")
      yield* edit("b", 1, "keyboard", "u")
      yield* edit("c", 1, "keyboard")
      yield* edit("d", 1, "keyboard")
      yield* history.undo
      expect(state).toEqual({ a: 1, b: 1, c: 1, d: 0 })
      yield* history.undo
      expect(state).toEqual({ a: 1, b: 1, c: 0, d: 0 })
      yield* history.undo
      expect(state).toEqual({ a: 1, b: 0, c: 0, d: 0 })
      yield* history.redo
      expect(state).toEqual({ a: 1, b: 1, c: 0, d: 0 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("a change that cancels itself doesn't split its transaction", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ a: 0, b: 0, c: 0 })
      yield* edit("a", 1, "agent", "t")
      yield* edit("b", 1, "agent", "t")
      yield* edit("b", 0, "agent", "t")
      yield* edit("c", 1, "agent", "t")
      yield* history.undo
      expect(state).toEqual({ a: 0, b: 0, c: 0 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("a missing target leaves the rest of a transaction to go on", () =>
    Effect.gen(function* () {
      const { edit, history, observer, state } = yield* makeFields({
        a: 0,
        gone: 0,
        c: 0
      })
      yield* edit("a", 1, "agent", "t")
      yield* edit("gone", 1, "agent", "t")
      yield* edit("c", 1, "agent", "t")
      yield* observer.registerTarget("gone", () => Effect.succeed(false))
      const commits = (yield* observer.log).length

      const undone = yield* history.undo
      expect(state).toEqual({ a: 0, gone: 1, c: 0 })
      expect(outcomesOf(undone)).toEqual([
        "c: applied",
        "gone: missing-target",
        "a: applied"
      ])
      expect(undone).toMatchObject({
        applied: true,
        skippedRedacted: false,
        missingTarget: true
      })
      expect((yield* observer.log).slice(commits).map((c) => c.ref)).toEqual([
        "c",
        "a"
      ])
      expect((yield* history.snapshot).canUndo).toBe(false)

      yield* history.redo
      expect(state).toEqual({ a: 1, gone: 1, c: 1 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent keeps the one field that the user edited later", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ a: 0, b: 0, c: 0 })
      yield* edit("a", 1, "agent", "t")
      yield* edit("b", 1, "agent", "t")
      yield* edit("c", 1, "keyboard", "t")
      yield* edit("b", "user", "keyboard")

      expect((yield* history.undoAgent).revertedCount).toBe(2)
      expect(state).toEqual({ a: 0, b: "user", c: 1 })
      yield* history.undo
      expect(state).toEqual({ a: 0, b: 0, c: 1 })
      // The user's own part of the transaction is still there to undo.
      expect(outcomesOf(yield* history.undo)).toEqual(["c: applied"])
      expect(state).toEqual({ a: 0, b: 0, c: 0 })
      yield* history.redo
      yield* history.redo
      expect(state).toEqual({ a: 0, b: "user", c: 1 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect.each<{
    readonly name: string
    readonly maxEntries: number
    readonly edits: ReadonlyArray<readonly [ref: string, key?: string]>
    readonly kept: ReadonlyArray<string>
  }>([
    {
      name: "drops an old transaction whole",
      maxEntries: 3,
      edits: [["a", "t"], ["b", "t"], ["c"], ["d"]],
      kept: ["c", "d"]
    },
    {
      name: "keeps only the newest edit when the transaction before it goes",
      maxEntries: 2,
      edits: [["a", "t"], ["b", "t"], ["c"]],
      kept: ["c"]
    },
    {
      name: "keeps one entry at 1",
      maxEntries: 1,
      edits: [["a"], ["b"]],
      kept: ["b"]
    },
    {
      name: "drops no more than it has to",
      maxEntries: 3,
      edits: [["a"], ["b", "t"], ["c", "t"], ["d"]],
      kept: ["b", "c", "d"]
    },
    {
      name: "keeps the newest transaction whole",
      maxEntries: 2,
      edits: [["a"], ["b", "t"], ["c", "t"], ["d", "t"]],
      kept: ["b", "c", "d"]
    },
    {
      name: "keeps nothing at 0",
      maxEntries: 0,
      edits: [["a"], ["b", "t"]],
      kept: []
    }
  ])("maxEntries $name", ({ edits, kept, maxEntries }) =>
    Effect.gen(function* () {
      const { edit, history } = yield* makeFields({ a: 0, b: 0, c: 0, d: 0 })
      for (const [ref, key] of edits) yield* edit(ref, 1, "keyboard", key)
      const { cursor, entries } = yield* history.snapshot
      expect(entries.map((e) => e.ref)).toEqual(kept)
      expect(cursor).toBe(kept.length)
    }).pipe(Effect.provide(makeLayer({ maxEntries })))
  )
})

describe("PageHistory and a secret that still stands in a field", () => {
  const secret = Redacted.make("typed")

  it.effect("undoAgent keeps a typed secret that undo skipped", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ key: "X" })
      yield* edit("key", "agent", "agent")
      yield* edit("key", secret, "keyboard")
      expect((yield* history.undo).skippedRedacted).toBe(true)

      const result = yield* history.undoAgent
      expect(state.key).toBe(secret)
      expect(result.revertedCount).toBe(1)
      expect((yield* history.snapshot).canUndo).toBe(false)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undo and redo leave it and report it", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ key: "X", other: 0 })
      yield* edit("key", "agent", "agent", "t")
      yield* edit("other", 1, "agent", "t")
      yield* edit("key", secret, "keyboard")
      yield* history.undo

      const undone = yield* history.undo
      expect(state).toEqual({ key: secret, other: 0 })
      expect(outcomesOf(undone)).toEqual([
        "other: applied",
        "key: skipped-redacted"
      ])
      expect(undone).toMatchObject({
        applied: true,
        skippedRedacted: true,
        missingTarget: false
      })
      yield* history.redo
      yield* history.redo
      expect(state).toEqual({ key: secret, other: 1 })
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("a later plain edit ends the protection", () =>
    Effect.gen(function* () {
      const { edit, history, observer, state } = yield* makeFields({ key: "X" })
      yield* edit("key", "agent", "agent")
      yield* edit("key", secret, "keyboard")
      state.key = "plain"
      yield* observer.commit({
        ref: "key",
        label: "key",
        key: "value",
        previous: "",
        value: "plain",
        source: "keyboard",
        reason: "edit"
      })
      yield* history.undo
      yield* history.undo
      expect(state.key).toBe("")
      yield* history.undo
      expect(state.key).toBe("X")
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("undoAgent writes over the agent's own secret", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ key: "X" })
      yield* edit("key", "agent", "agent")
      yield* edit("key", secret, "agent")
      yield* history.undo
      yield* history.undoAgent
      expect(state.key).toBe("X")
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("keeps an agent secret when no agent edit can restore it", () =>
    Effect.gen(function* () {
      const { edit, history, state } = yield* makeFields({ key: "X" })
      yield* edit("key", "user", "keyboard")
      yield* edit("key", secret, "agent")
      expect((yield* history.undo).skippedRedacted).toBe(true)

      const result = yield* history.undoAgent
      expect(result.revertedCount).toBe(0)
      yield* history.undo
      expect(state.key).toBe(secret)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("keeps a secret after an undoSource missing target", () =>
    Effect.gen(function* () {
      const observer = yield* PageObserver
      const history = yield* PageHistory
      let state: unknown = secret

      yield* observer.commit({
        ref: "gone",
        label: "Gone",
        key: "value",
        previous: "X",
        value: "user",
        source: "keyboard",
        reason: "edit"
      })
      yield* observer.commit({
        ref: "gone",
        label: "Gone",
        key: "value",
        previous: secret,
        value: secret,
        source: "agent",
        reason: "edit"
      })
      expect((yield* history.undo).skippedRedacted).toBe(true)
      yield* history.undoAgent

      yield* observer.registerTarget("gone", (_key, value) =>
        Effect.sync(() => {
          state = value
          return true
        })
      )
      expect((yield* history.undo).skippedRedacted).toBe(true)
      expect(state).toBe(secret)
    }).pipe(Effect.provide(makeLayer()))
  )

  it.effect(
    "restores source-secret protection after its target is missing",
    () =>
      Effect.gen(function* () {
        const observer = yield* PageObserver
        const history = yield* PageHistory
        let state: unknown = secret

        yield* observer.commit({
          ref: "gone",
          label: "Gone",
          key: "value",
          previous: "X",
          value: "agent",
          source: "agent",
          reason: "edit"
        })
        yield* observer.commit({
          ref: "gone",
          label: "Gone",
          key: "value",
          previous: secret,
          value: secret,
          source: "agent",
          reason: "edit"
        })
        expect((yield* history.undo).skippedRedacted).toBe(true)

        const result = yield* history.undoAgent
        expect(result.missingTargets).toHaveLength(1)

        yield* observer.registerTarget("gone", (_key, value) =>
          Effect.sync(() => {
            state = value
            return true
          })
        )
        expect((yield* history.undo).skippedRedacted).toBe(true)
        expect(state).toBe(secret)
      }).pipe(Effect.provide(makeLayer()))
  )

  it.effect("keeps another source's secret across source-specific undos", () =>
    Effect.gen(function* () {
      const observer = yield* PageObserver
      const history = yield* PageHistory
      let state: unknown = secret

      yield* observer.registerTarget("field", (_key, value) =>
        Effect.sync(() => {
          state = value
          return true
        })
      )
      yield* observer.commit({
        ref: "field",
        label: "Field",
        key: "value",
        previous: "initial",
        value: "program",
        source: "programmatic",
        reason: "edit"
      })
      yield* observer.commit({
        ref: "field",
        label: "Field",
        key: "value",
        previous: "program",
        value: "user",
        source: "keyboard",
        reason: "edit"
      })
      yield* observer.commit({
        ref: "field",
        label: "Field",
        key: "value",
        previous: secret,
        value: secret,
        source: "agent",
        reason: "edit"
      })
      expect((yield* history.undo).skippedRedacted).toBe(true)
      yield* history.undoSource("keyboard")
      yield* history.undoSource("programmatic")
      expect(state).toBe(secret)
    }).pipe(Effect.provide(makeLayer()))
  )
})
