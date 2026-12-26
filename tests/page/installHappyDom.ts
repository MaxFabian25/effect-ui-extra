import * as Effect from "effect/Effect"
import { GlobalWindow } from "happy-dom"

/** Fails the test when the document has no element with this id. */
export const elementById = (id: string) =>
  Effect.fromNullishOr(document.getElementById(id))

/** Puts the named globals of a new happy-dom window on `globalThis` until the scope closes. */
export const installHappyDom = Effect.fnUntraced(function* (
  ...names: ReadonlyArray<string>
) {
  const win = yield* Effect.acquireRelease(
    Effect.sync(() => new GlobalWindow({ url: "http://localhost/" })),
    (opened) => Effect.promise(() => opened.happyDOM.close())
  )
  for (const name of names) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const original = Object.getOwnPropertyDescriptor(globalThis, name)
        Object.defineProperty(globalThis, name, {
          configurable: true,
          writable: true,
          value: Reflect.get(win, name)
        })
        return original
      }),
      (original) =>
        Effect.sync(() => {
          if (original === undefined) Reflect.deleteProperty(globalThis, name)
          else Object.defineProperty(globalThis, name, original)
        })
    )
  }
  return win
})
