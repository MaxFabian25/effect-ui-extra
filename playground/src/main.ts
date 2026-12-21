import { Effect, Layer, Schema } from "effect"
import type { Renderer } from "effect/ui"
import { BrowserHost, HtmlHydrate } from "effect/ui/html"
import { App, readUrlState } from "./App.ts"
import { codeOf, DEFAULT_SPEC } from "./theme.ts"

const StateRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

const container = document.getElementById("app")
if (container === null) {
  throw new Error("Missing #app container")
}

const props = readUrlState(location.search, location.hash)
const { spec, mode, notice, section } = props

const stateEl = document.getElementById("__eui_state__")
const matchesPrerender =
  stateEl !== null &&
  codeOf(spec) === codeOf(DEFAULT_SPEC) &&
  mode === "light" &&
  notice === null &&
  section === "basics"

if (matchesPrerender && stateEl.textContent !== null) {
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- Effect UI serialized hydration state carries dynamic per-component keys
  const state: Renderer.State = Schema.decodeSync(
    Schema.fromJsonString(StateRecordSchema)
  )(stateEl.textContent)
  Effect.runFork(
    Layer.launch(HtmlHydrate.hydrate(App, props, container, state))
  )
} else {
  container.replaceChildren()
  Effect.runFork(Layer.launch(BrowserHost.mount(App, props, container)))
}
