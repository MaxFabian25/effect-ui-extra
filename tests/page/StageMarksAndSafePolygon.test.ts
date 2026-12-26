import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  computeSafePolygon,
  isPointInSafePolygon
} from "../../src/motion/index.js"
import {
  createHistoryStage,
  createMarkRegistry,
  makePageHistory,
  makePageObserver
} from "../../src/page/index.js"
import type {
  ChangeSource,
  ObservedChange,
  PageHistoryService
} from "../../src/page/index.js"

describe("Transactional PageHistory staging and Observe marks", () => {
  it.effect(
    "stages mutations in isolation, discards cleanly, or commits as a batch tracked by marks",
    () =>
      Effect.gen(function* () {
        const observer = yield* makePageObserver
        const history = yield* makePageHistory(observer, { coalesce: false })
        const stage = createHistoryStage()
        const marks = createMarkRegistry()

        const initialSnap = yield* history.snapshot
        marks.mark("before-wizard", initialSnap, "Start of setup wizard", 1000)

        // Stage and discard without touching history
        const reverted: Array<string> = []
        stage.stage({
          id: 1,
          ref: "field-a",
          label: "Field A",
          key: "value",
          previous: "old",
          value: "draft",
          source: "pointer",
          reason: "input",
          committed: true,
          redacted: false
        })
        expect(stage.pending().length).toBe(1)
        expect(stage.discard((c) => reverted.push(c.ref))).toBe(1)
        expect(reverted).toEqual(["field-a"])
        expect((yield* history.snapshot).entries.length).toBe(0)

        // Stage two changes and commit atomically
        stage.stage({
          id: 2,
          ref: "title",
          label: "Title",
          key: "value",
          previous: "Untitled",
          value: "Q4 Plan",
          source: "agent",
          reason: "agent-edit",
          committed: true,
          redacted: false
        })
        stage.stage({
          id: 3,
          ref: "owner",
          label: "Owner",
          key: "value",
          previous: "None",
          value: "Max",
          source: "agent",
          reason: "agent-edit",
          committed: true,
          redacted: false
        })
        const committed = yield* stage.commit(history, "wizard-save")
        expect(committed).toBe(2)

        const afterSnap = yield* history.snapshot
        expect(afterSnap.entries.length).toBe(2)
        expect(
          afterSnap.entries.every((e) => e.transactionKey === "wizard-save")
        ).toBe(true)

        const since = marks.changesSince("before-wizard", afterSnap)
        expect(since.map((e) => e.ref)).toEqual(["title", "owner"])
        expect(marks.listMarks().length).toBe(1)
      })
  )

  it.effect("one undo and one redo move each committed batch", () =>
    Effect.gen(function* () {
      const observer = yield* makePageObserver
      const history = yield* makePageHistory(observer)
      const state: Record<string, unknown> = { title: "Q4", owner: "Max" }
      for (const ref of ["title", "owner"]) {
        yield* observer.registerTarget(ref, (_key, value) =>
          Effect.sync(() => {
            state[ref] = value
            return true
          })
        )
      }
      const edit = {
        label: "Field",
        key: "value",
        source: "agent",
        reason: "edit",
        committed: true,
        redacted: false
      } as const
      // Both stages use the default key, so only the checkpoints separate them.
      const first = createHistoryStage()
      first.stage({
        ...edit,
        id: 1,
        ref: "title",
        previous: "Untitled",
        value: "Q3"
      })
      first.stage({
        ...edit,
        id: 2,
        ref: "owner",
        previous: "None",
        value: "Max"
      })
      yield* first.commit(history)
      const second = createHistoryStage()
      second.stage({
        ...edit,
        id: 3,
        ref: "title",
        previous: "Q3",
        value: "Q4"
      })
      yield* second.commit(history)

      yield* history.undo
      expect(state).toEqual({ title: "Q3", owner: "Max" })
      yield* history.undo
      expect(state).toEqual({ title: "Untitled", owner: "None" })
      yield* history.redo
      expect(state).toEqual({ title: "Q3", owner: "Max" })
    })
  )

  const change = (
    id: number,
    ref: string,
    previous: number,
    value: number,
    source: ChangeSource = "keyboard"
  ): ObservedChange => ({
    id,
    ref,
    label: ref,
    key: "value",
    previous,
    value,
    source,
    reason: "edit",
    committed: true,
    redacted: false
  })

  it.effect.each<{
    readonly name: string
    readonly maxEntries?: number
    readonly before: (
      h: PageHistoryService
    ) => ReadonlyArray<Effect.Effect<unknown>>
    readonly after: (
      h: PageHistoryService
    ) => ReadonlyArray<Effect.Effect<unknown>>
    readonly expected: ReadonlyArray<string>
  }>([
    {
      name: "an edit after the oldest entry was dropped",
      maxEntries: 2,
      before: (h) => [
        h.record(change(1, "a", 0, 1)),
        h.record(change(2, "b", 0, 1))
      ],
      after: (h) => [h.record(change(3, "c", 0, 1))],
      expected: ["c=1"]
    },
    {
      name: "an edit that folds into a marked entry",
      before: (h) => [h.record(change(1, "a", 0, 1))],
      after: (h) => [h.record(change(2, "a", 1, 2))],
      expected: ["a=2"]
    },
    {
      name: "an edit that folds into a marked entry and keeps its id",
      before: (h) => [h.record(change(1, "a", 0, 1))],
      after: (h) => [h.record(change(1, "a", 1, 2))],
      expected: ["a=2"]
    },
    {
      name: "no edit that was made and undone since",
      before: () => [],
      after: (h) => [h.record(change(1, "a", 0, 1)), h.undo],
      expected: []
    },
    {
      name: "an edit after an undo past the mark",
      before: (h) => [
        h.record(change(1, "a", 0, 1)),
        h.record(change(2, "b", 0, 1))
      ],
      after: (h) => [h.undo, h.record(change(3, "c", 0, 1))],
      expected: ["c=1"]
    },
    {
      name: "a change with a lower id than the marked entry",
      before: (h) => [h.record(change(5, "a", 0, 1))],
      after: (h) => [h.record(change(2, "b", 0, 1))],
      expected: ["b=1"]
    },
    {
      name: "a change that repeats a marked one with the same id",
      before: (h) => [h.record(change(1, "a", 0, 1))],
      after: (h) => [
        h.checkpoint,
        h.record(change(1, "a", 1, 0)),
        h.checkpoint,
        h.record(change(1, "a", 0, 1))
      ],
      expected: ["a=0", "a=1"]
    },
    {
      name: "a marked edit that was undone and made again by hand",
      before: (h) => [h.record(change(1, "a", 0, 1))],
      after: (h) => [h.undo, h.record(change(2, "a", 0, 1))],
      expected: ["a=1"]
    },
    {
      name: "an edit that was undone at the mark and redone",
      before: (h) => [h.record(change(1, "a", 0, 1)), h.undo],
      after: (h) => [h.redo],
      expected: ["a=1"]
    },
    {
      name: "no marked edit whose previous value undoAgent corrected",
      before: (h) => [
        h.record(change(1, "a", 0, 1, "agent")),
        h.record(change(2, "a", 1, 2))
      ],
      after: (h) => [h.undoAgent],
      expected: []
    },
    {
      name: "no change that undoAgent reverted since",
      before: () => [],
      after: (h) => [
        h.record(change(1, "a", 0, 1, "agent")),
        h.record(change(2, "a", 1, 2)),
        h.undoAgent
      ],
      expected: ["a=2"]
    }
  ])("changesSince finds $name", ({ after, before, expected, maxEntries }) =>
    Effect.gen(function* () {
      const history = yield* makePageHistory(yield* makePageObserver, {
        maxEntries
      })
      const marks = createMarkRegistry()
      yield* Effect.all(before(history), { concurrency: 1, discard: true })
      marks.mark("m", yield* history.snapshot)
      yield* Effect.all(after(history), { concurrency: 1, discard: true })
      const since = marks.changesSince("m", yield* history.snapshot)
      expect(since.map((e) => `${e.ref}=${String(e.value)}`)).toEqual(expected)
    })
  )
})

describe("Popup safePolygon diagonal travel corridor", () => {
  it("accepts diagonal pointer points moving toward the submenu and rejects points outside", () => {
    const origin = { x: 100, y: 100 }
    const popup = { left: 200, top: 40, right: 340, bottom: 260 }

    const poly = computeSafePolygon(origin, popup)
    expect(poly.length).toBe(4)

    // Mid-corridor diagonal move toward bottom of submenu stays open
    expect(isPointInSafePolygon({ x: 150, y: 140 }, origin, popup)).toBe(true)
    // Inside popup stays open
    expect(isPointInSafePolygon({ x: 250, y: 120 }, origin, popup)).toBe(true)
    // Moving away to the left exits the corridor
    expect(isPointInSafePolygon({ x: 40, y: 100 }, origin, popup)).toBe(false)
    // Far above the corridor exits
    expect(isPointInSafePolygon({ x: 150, y: 10 }, origin, popup)).toBe(false)
  })
})
