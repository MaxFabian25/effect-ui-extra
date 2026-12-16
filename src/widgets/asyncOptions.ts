import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"

export type AsyncOptionsStatus = "idle" | "loading" | "ready" | "error"

export interface AsyncOptionsState<A, E = unknown> {
  readonly query: string
  readonly status: AsyncOptionsStatus
  readonly items: ReadonlyArray<A>
  readonly error: E | undefined
  readonly requestId: number
}

export interface AsyncOptionsLoader<A, E> {
  readonly get: Effect.Effect<AsyncOptionsState<A, E>>
  readonly search: (query: string) => Effect.Effect<void>
  readonly cancel: Effect.Effect<void>
}

export interface AsyncOptionsConfig<A, E> {
  readonly load: (query: string) => Effect.Effect<ReadonlyArray<A>, E>
  readonly debounceMs?: number | undefined
  readonly minQueryLength?: number | undefined
  readonly onChange?: ((state: AsyncOptionsState<A, E>) => void) | undefined
}

/**
 * Effect-native debounced, fiber-interruptible async option loader for
 * `Command`, `Combobox`, and `TriggerMenu`. Rapid `search()` calls interrupt
 * any in-flight fiber and ignore stale completions via monotonic `requestId`.
 * Uses `Effect.sleep` so `TestClock` controls debounce deterministically.
 */
export const makeAsyncOptionsLoader = <A, E = never>(
  config: AsyncOptionsConfig<A, E>
): Effect.Effect<AsyncOptionsLoader<A, E>> =>
  Effect.gen(function* () {
    const debounceMs = Math.max(0, config.debounceMs ?? 150)
    const minQueryLength = Math.max(0, config.minQueryLength ?? 0)

    type State = AsyncOptionsState<A, E>
    type Current = {
      readonly state: State
      readonly active?: Fiber.Fiber<unknown, unknown> | undefined
    }
    const currentRef = yield* Ref.make<Current>({
      state: {
        query: "",
        status: "idle",
        items: [],
        error: undefined,
        requestId: 0
      }
    })

    const setIfCurrent = (next: Current) =>
      Ref.modify(currentRef, (current) =>
        current.state.requestId === next.state.requestId
          ? [true, next]
          : [false, current]
      )

    const settle = Effect.fnUntraced(function* (state: State) {
      if (yield* setIfCurrent({ state })) config.onChange?.(state)
    })

    const load = Effect.fnUntraced(function* (state: State) {
      const active = yield* Effect.fiber
      if (!(yield* setIfCurrent({ state, active }))) return

      if (debounceMs > 0) {
        yield* Effect.sleep(Duration.millis(debounceMs))
        const current = yield* Ref.get(currentRef)
        if (current.state.requestId !== state.requestId) return
      }

      const result = yield* Effect.result(config.load(state.query))
      yield* settle(
        Result.isSuccess(result)
          ? { ...state, status: "ready", items: result.success }
          : { ...state, status: "error", error: result.failure }
      )
    })

    const reserve = (query?: string) =>
      Ref.modify(currentRef, (current) => {
        const prev = current.state
        if (query === undefined && prev.status !== "loading") {
          return [undefined, current]
        }
        const state: State = {
          query: query ?? prev.query,
          status:
            query === undefined || query.trim().length < minQueryLength
              ? "idle"
              : "loading",
          items: [],
          error: undefined,
          requestId: prev.requestId + 1
        }
        return [{ state, previous: current.active }, { state }]
      })

    const request = (query?: string) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const operation = yield* reserve(query)
          if (operation === undefined) return

          const { state, previous } = operation
          config.onChange?.(state)
          if (previous !== undefined) {
            yield* Effect.onInterrupt(restore(Fiber.interrupt(previous)), () =>
              state.status === "loading"
                ? settle({ ...state, status: "idle" })
                : Effect.void
            )
          }
          if (state.status === "loading") {
            yield* Effect.forkDetach(load(state), { startImmediately: true })
          }
        })
      )

    return {
      get: Effect.map(Ref.get(currentRef), ({ state }) => state),
      search: request,
      cancel: request()
    }
  })
