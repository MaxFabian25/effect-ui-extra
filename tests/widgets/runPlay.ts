import type { Html } from "effect/ui/html"
import { TestHost } from "effect/ui/testing"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { A11yFocus } from "../../src/a11y/index.js"

const playLayer = Layer.mergeAll(
  TestHost.layer(),
  A11yFocus.layer,
  TestClock.layer()
)

export const runPlay = <A, E>(
  eff: Effect.Effect<
    A,
    E,
    TestHost.TestHost | A11yFocus.FocusTracker | Html.Host | TestClock.TestClock
  >
) => Effect.runPromise(eff.pipe(Effect.provide(playLayer)))
