import { expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"

const llms = readFileSync(new URL("../llms.txt", import.meta.url), "utf8")
const a11ySection =
  llms.split("### `effect-ui-extra/a11y`\n")[1]?.split("\n### ")[0] ?? ""

test("lists the A11yFocus namespace as a value export", () => {
  expect(a11ySection).toMatch(/^- \*\*Values \(\d+\):\*\* .*`A11yFocus`/m)
})

test("links to the subpath's runnable repository source tests in path order", () => {
  expect(a11ySection).toContain("- **Tests (repository source):** ")
  const expectedPaths = readdirSync(new URL("./a11y/", import.meta.url), {
    withFileTypes: true
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts"))
    .map((entry) => `tests/a11y/${entry.name}`)
    .sort()
  const paths = [...a11ySection.matchAll(/\]\((tests\/[^)]+)\)/g)].map(
    ([, path]) => path
  )
  expect(paths).toEqual(expectedPaths)
})

test("includes registry subpath in rule 1 and rendered markup check in AGENTS.md", () => {
  const agents = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8")
  expect(agents).toMatch(/^1\. .*`effect-ui-extra\/registry`/m)
  expect(agents).toContain("`checkMarkup(html)` from `effect-ui-extra/a11y`")
})
