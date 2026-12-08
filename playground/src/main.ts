import { Effect, Layer, Schema } from "effect"
import type { Renderer } from "effect/ui"
import { BrowserHost, HtmlHydrate } from "effect/ui/html"
import { App } from "./App.ts"
import { readSectionHash } from "./specimens.ts"
import { codeOf, DEFAULT_SPEC, readCode, readMode } from "./theme.ts"

const StateRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

const container = document.getElementById("app")
if (container === null) {
  throw new Error("Missing #app container")
}

const params = new URLSearchParams(location.search)
const { spec, notice } = readCode(params.get("preset"))
const mode = readMode(params.get("mode"))
const section = readSectionHash(location.hash)
const props = { spec, mode, notice, section }

const stateEl = document.getElementById("__eui_state__")
const matchesPrerender =
  stateEl !== null &&
  codeOf(spec) === codeOf(DEFAULT_SPEC) &&
  mode === "light" &&
  notice === null &&
  section === "basics"

if (matchesPrerender && stateEl.textContent !== null) {
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- Effect UI serialized hydration state carries dynamic per-component keys
  const state: Renderer.State = Schema.decodeUnknownSync(StateRecordSchema)(
    JSON.parse(stateEl.textContent)
  )
  Effect.runFork(
    Layer.launch(HtmlHydrate.hydrate(App, props, container, state))
  )
} else {
  container.replaceChildren()
  Effect.runFork(Layer.launch(BrowserHost.mount(App, props, container)))
}
