import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import type { Scope } from "effect/Scope"
import * as Stream from "effect/Stream"
import { PageObserver } from "./observe.js"
import type {
  ChangeSource,
  ObservedChange,
  PageObserverService
} from "./observe.js"

export interface HistoryEntry {
  readonly id: number
  readonly ref: string
  readonly label: string
  readonly key: string
  readonly previous: unknown
  readonly value: unknown
  readonly source: ChangeSource
  readonly reason: string
  readonly redacted: boolean
  readonly reverted: boolean
  /** Entries with the same number are undone and redone together. */
  readonly step: number
  readonly transactionKey?: string | undefined
}

export interface HistorySnapshot {
  readonly entries: ReadonlyArray<HistoryEntry>
  /** Number of active entries before the redo tail (0 = start). */
  readonly cursor: number
  readonly canUndo: boolean
  readonly canRedo: boolean
}

export interface HistoryChangeOutcome {
  readonly entry: HistoryEntry
  /**
   * `"skipped-redacted"`: the entry or the current value of its field is a
   * secret, so nothing was written. `"missing-target"`: no handler restored it.
   */
  readonly outcome: "applied" | "skipped-redacted" | "missing-target"
}

export interface HistoryActionResult {
  /** At least one change of the step was written. */
  readonly applied: boolean
  /** The first entry of `outcomes`. */
  readonly entry?: HistoryEntry | undefined
  /** At least one change of the step was skipped because of a secret. */
  readonly skippedRedacted: boolean
  /** At least one change of the step had no target. */
  readonly missingTarget: boolean
  /** Every change of the step, in the order in which it was undone or redone. */
  readonly outcomes: ReadonlyArray<HistoryChangeOutcome>
}

export interface UndoSourceResult {
  readonly source: ChangeSource
  readonly revertedCount: number
  readonly skippedRedacted: ReadonlyArray<HistoryEntry>
  readonly missingTargets: ReadonlyArray<HistoryEntry>
}

export interface PageHistoryOptions {
  /**
   * Fold consecutive edits on the same `ref:key` from the same `source` (and
   * matching `transactionKey` when present) into one undo entry until
   * `checkpoint()` is called. Defaults to `true`.
   */
  readonly coalesce?: boolean | undefined
  /**
   * Maximum number of entries retained. Defaults to `100`. Old undo steps are
   * dropped whole, and the newest step is kept whole even when it is larger.
   */
  readonly maxEntries?: number | undefined
  /** Restrict history recording to specific keys (e.g. `["value", "checked"]`). */
  readonly keys?: ReadonlyArray<string> | undefined
}

export interface PageHistoryService {
  readonly snapshot: Effect.Effect<HistorySnapshot>
  readonly changes: Stream.Stream<HistorySnapshot>
  /** Explicitly records a committed change (also called automatically when subscribed to `PageObserver`). */
  readonly record: (change: ObservedChange) => Effect.Effect<void>
  /** Starts a fresh undo group so the next edit will not coalesce into the previous entry. */
  readonly checkpoint: Effect.Effect<void>
  /**
   * Steps back one edit, or a whole transaction: neighbouring entries with one
   * `transactionKey` and no `checkpoint` between them. Changes without a target
   * are left out, and the rest of the transaction still goes back. Never writes a
   * redacted value, and never writes over a secret that still stands in a field.
   */
  readonly undo: Effect.Effect<HistoryActionResult>
  /** Re-applies what the last `undo` took back, by the same rules, skipping entries that `undoSource` reverted. */
  readonly redo: Effect.Effect<HistoryActionResult>
  /**
   * Reverts every non-reverted entry made by `source` in reverse chronological
   * order, leaving edits by other sources intact and never writing redacted values.
   * A field that another source edited later keeps that later value, and undoing
   * the later edit then restores the value from before the reverted one. This
   * holds for each field of a transaction on its own. A secret from another
   * source stays too, also after `undo` skipped it.
   */
  readonly undoSource: (source: ChangeSource) => Effect.Effect<UndoSourceResult>
  /** Convenience wrapper for `undoSource("agent")`: rolls back every AI agent change. */
  readonly undoAgent: Effect.Effect<UndoSourceResult>
  readonly clear: Effect.Effect<void>
}

export class PageHistory extends Context.Service<
  PageHistory,
  PageHistoryService
>()("effect-ui-extra/page/history/PageHistory") {}

const fieldOf = (change: { readonly ref: string; readonly key: string }) =>
  `${change.ref.length}:${change.ref}${change.key}`

export const makePageHistory = (
  observer: PageObserverService,
  options: PageHistoryOptions = {}
): Effect.Effect<PageHistoryService, never, Scope> =>
  Effect.gen(function* () {
    const coalesce = options.coalesce ?? true
    const maxEntries = options.maxEntries ?? 100
    const allowedKeys =
      options.keys !== undefined ? new Set(options.keys) : undefined

    let entries: Array<HistoryEntry> = []
    let cursor = 0
    let sealed = false
    let step = 0
    let openTransaction: string | undefined
    // Fields whose current value is a secret, with the source that wrote it.
    // History holds no copy of a secret, so writing over one would lose it.
    const standingSecrets = new Map<string, ChangeSource>()
    const pubsub = yield* PubSub.unbounded<HistorySnapshot>()

    const seal = () => {
      sealed = true
      openTransaction = undefined
    }

    const dropOldSteps = () => {
      const excess = entries.length - maxEntries
      const newest = entries[entries.length - 1]?.step
      const start = entries.findIndex(
        (e, i) =>
          e.step === newest || (i >= excess && e.step !== entries[i - 1]?.step)
      )
      entries = entries.slice(start)
    }

    const getSnapshot = (): HistorySnapshot => {
      const canUndo = entries.slice(0, cursor).some((e) => !e.reverted)
      const canRedo = entries.slice(cursor).some((e) => !e.reverted)
      return {
        entries: [...entries],
        cursor,
        canUndo,
        canRedo
      }
    }

    const notify = () =>
      PubSub.publish(pubsub, getSnapshot()).pipe(Effect.asVoid)

    const record = (change: ObservedChange): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!change.committed) return
        if (change.source === "history") return
        if (allowedKeys !== undefined && !allowedKeys.has(change.key)) return
        if (maxEntries <= 0) return

        if (change.redacted) {
          standingSecrets.set(fieldOf(change), change.source)
        } else {
          standingSecrets.delete(fieldOf(change))
        }

        if (
          change.transactionKey === undefined ||
          change.transactionKey !== openTransaction
        ) {
          step++
          openTransaction = change.transactionKey
        }

        // Drop redo branch on new edit after seeking back
        if (cursor < entries.length) {
          entries = entries.slice(0, cursor)
        }

        const prev = entries[entries.length - 1]
        const canCoalesce =
          coalesce &&
          !sealed &&
          prev !== undefined &&
          !prev.reverted &&
          !prev.redacted &&
          !change.redacted &&
          prev.ref === change.ref &&
          prev.key === change.key &&
          prev.source === change.source &&
          prev.transactionKey === change.transactionKey

        sealed = false
        if (canCoalesce) {
          if (Object.is(prev.previous, change.value)) {
            entries.pop()
            // The next edit must not fold into the entry before the dropped one.
            sealed = true
          } else {
            entries[entries.length - 1] = {
              ...prev,
              id: change.id,
              value: change.value,
              reason: change.reason
            }
          }
        } else {
          entries.push({
            id: change.id,
            ref: change.ref,
            label: change.label,
            key: change.key,
            previous: change.previous,
            value: change.value,
            source: change.source,
            reason: change.reason,
            redacted: change.redacted,
            reverted: false,
            step,
            ...(change.transactionKey !== undefined
              ? { transactionKey: change.transactionKey }
              : {})
          })
          dropOldSteps()
        }

        cursor = entries.length
        yield* notify()
      })

    // Synchronously attach to observer commits for the lifetime of this Scope (race-free)
    yield* observer.onCommit(record)

    const move = (
      changes: ReadonlyArray<HistoryEntry>,
      reason: "undo" | "redo"
    ): Effect.Effect<HistoryActionResult> =>
      Effect.gen(function* () {
        const outcomes: Array<HistoryChangeOutcome> = []
        for (const entry of changes) {
          if (entry.redacted || standingSecrets.has(fieldOf(entry))) {
            outcomes.push({ entry, outcome: "skipped-redacted" })
            continue
          }
          const [from, to] =
            reason === "undo"
              ? [entry.value, entry.previous]
              : [entry.previous, entry.value]
          const ok = yield* observer.restoreTarget(
            entry.ref,
            entry.key,
            to,
            reason
          )
          outcomes.push({ entry, outcome: ok ? "applied" : "missing-target" })
          if (ok) {
            yield* observer.commit({
              ref: entry.ref,
              label: entry.label,
              key: entry.key,
              previous: from,
              value: to,
              source: "history",
              reason
            })
          }
        }
        if (changes.length > 0) yield* notify()
        const has = (outcome: HistoryChangeOutcome["outcome"]) =>
          outcomes.some((o) => o.outcome === outcome)
        return {
          applied: has("applied"),
          ...(changes[0] !== undefined ? { entry: changes[0] } : {}),
          skippedRedacted: has("skipped-redacted"),
          missingTarget: has("missing-target"),
          outcomes
        }
      })

    const undo: Effect.Effect<HistoryActionResult> = Effect.suspend(() => {
      const active = entries.slice(0, cursor).filter((e) => !e.reverted)
      const last = active[active.length - 1]
      const changes = active.filter((e) => e.step === last?.step)
      if (changes[0] !== undefined) {
        cursor = entries.indexOf(changes[0])
        seal()
      }
      return move(changes.reverse(), "undo")
    })

    const redo: Effect.Effect<HistoryActionResult> = Effect.suspend(() => {
      const undone = entries.slice(cursor).filter((e) => !e.reverted)
      const changes = undone.filter((e) => e.step === undone[0]?.step)
      const last = changes[changes.length - 1]
      // Needs no seal, because the undo before it left one.
      if (last !== undefined) cursor = entries.indexOf(last) + 1
      return move(changes, "redo")
    })

    const undoSource = (
      source: ChangeSource
    ): Effect.Effect<UndoSourceResult> =>
      Effect.gen(function* () {
        let revertedCount = 0
        const skippedRedacted: Array<HistoryEntry> = []
        const missingTargets: Array<HistoryEntry> = []

        for (let i = cursor - 1; i >= 0; i--) {
          const entry = entries[i]
          if (entry === undefined || entry.source !== source || entry.reverted)
            continue

          if (entry.redacted) {
            const updated: HistoryEntry = { ...entry, reverted: true }
            entries[i] = updated
            skippedRedacted.push(updated)
            continue
          }

          const findNext = () =>
            entries.findIndex(
              (e, j) =>
                j > i &&
                !e.reverted &&
                e.ref === entry.ref &&
                e.key === entry.key
            )
          const nextIdx = findNext()
          const next = entries[nextIdx]
          const field = fieldOf(entry)
          const secretBy = standingSecrets.get(field)
          const replaced =
            (secretBy !== undefined && secretBy !== source) ||
            (next !== undefined && nextIdx < cursor && next.source !== source)

          if (!replaced && secretBy === source) standingSecrets.delete(field)

          const ok =
            replaced ||
            (yield* observer.restoreTarget(
              entry.ref,
              entry.key,
              entry.previous,
              "undo"
            ))
          if (!ok) {
            if (
              !replaced &&
              secretBy === source &&
              standingSecrets.get(field) === undefined
            ) {
              standingSecrets.set(field, source)
            }
            missingTargets.push(entry)
            continue
          }

          entries[i] = { ...entry, reverted: true }
          revertedCount++
          // Undoing the next edit must not bring back the value reverted here.
          // Search again, because an edit during the restore drops the redo tail.
          const laterIdx = findNext()
          const later = entries[laterIdx]
          if (later !== undefined && !later.redacted) {
            entries[laterIdx] = { ...later, previous: entry.previous }
          }
          if (!replaced) {
            yield* observer.commit({
              ref: entry.ref,
              label: entry.label,
              key: entry.key,
              previous: entry.value,
              value: entry.previous,
              source: "history",
              reason: `undo-${source}`
            })
          }
        }

        seal()
        yield* notify()
        return {
          source,
          revertedCount,
          skippedRedacted,
          missingTargets
        }
      })

    return {
      snapshot: Effect.sync(getSnapshot),
      changes: Stream.fromPubSub(pubsub),
      record,
      checkpoint: Effect.sync(seal),
      undo,
      redo,
      undoSource,
      undoAgent: undoSource("agent"),
      clear: Effect.gen(function* () {
        entries = []
        cursor = 0
        sealed = false
        yield* notify()
      })
    }
  })

/**
 * Provides `PageHistory` wired to an existing `PageObserver`.
 */
export const pageHistoryLayer = (
  options?: PageHistoryOptions
): Layer.Layer<PageHistory, never, PageObserver> =>
  Layer.effect(
    PageHistory,
    PageObserver.use((observer) => makePageHistory(observer, options))
  )
