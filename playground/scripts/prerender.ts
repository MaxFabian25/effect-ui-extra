import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { App } from "../src/App.ts"
import { DEFAULT_SPEC } from "../src/theme.ts"

const ROOT = resolve(import.meta.dirname, "..")
const DIST_HTML = resolve(ROOT, "dist/index.html")

const rendered = await Effect.runPromise(
  HtmlServer.renderToHtml(
    App,
    { spec: DEFAULT_SPEC, mode: "light", notice: null },
    { static: true }
  )
)

if (rendered.failures.length > 0) {
  throw new Error(
    `Prerender reported ${rendered.failures.length} failure(s): ${JSON.stringify(rendered.failures)}`
  )
}

const template = readFileSync(DIST_HTML, "utf8")
const outlet = "<!--ssr-outlet-->"
if (!template.includes(outlet)) {
  throw new Error(`Expected ${outlet} placeholder in ${DIST_HTML}`)
}

const stateTag = `<script type="application/json" id="__eui_state__">${HtmlServer.serializeState(rendered.state)}</script>`
// Functions, because `$&` or `$'` in a replacement string is a pattern.
const withApp = template.replace(outlet, () => rendered.html)
const withState = withApp.replace("</body>", () => `    ${stateTag}\n  </body>`)
const finalHtml =
  rendered.head.length > 0
    ? withState.replace("</head>", () => `    ${rendered.head}\n  </head>`)
    : withState

writeFileSync(DIST_HTML, finalHtml, "utf8")
console.log(
  `Prerendered ${DIST_HTML} (${Buffer.byteLength(finalHtml, "utf8")} bytes, ${Buffer.byteLength(rendered.html, "utf8")} bytes app HTML)`
)
