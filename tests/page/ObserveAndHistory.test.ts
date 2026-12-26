import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import {
  PageHistory,
  pageHistoryLayer,
  PageObserver,
  pageObserverLayer,
  REDACTED_PLACEHOLDER
} from "../../src/page/index.js"
import type { ChangeSource } from "../../src/page/index.js"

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
  const edit = (ref: string, value: unknown, source: ChangeSource) =>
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
        reason: "edit"
      })
    })
  return { edit, history, observer, state }
})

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
