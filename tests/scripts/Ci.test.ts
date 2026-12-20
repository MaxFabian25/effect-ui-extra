import { expect, test } from "vite-plus/test"
import { affectedTests, changedFiles } from "../../scripts/test-ci.js"

test("follows widget imports and still checks files read outside the module graph", () => {
  const change = [
    "src/widgets/asyncOptions.ts",
    "tests/widgets/WidgetsV2.test.ts"
  ]
  const tests = affectedTests(change)
  expect(tests?.related).toEqual([
    "tests/Docs.test.ts",
    "tests/scripts/Toolchain.test.ts",
    ...change
  ])
  expect(tests?.checks).toEqual(new Set(["smoke"]))
})

test("includes the browser and filesystem readers of styles and fixtures", () => {
  const tests = affectedTests([
    "styles/effect-ui.css",
    "tests/presets/fixtures/shadcn-effect-init.json"
  ])
  expect(tests?.related).toContain("tests/theme/Theme.test.ts")
  expect(tests?.related).toContain("tests/presets/Shadcn.test.ts")
  expect(tests?.checks).toEqual(new Set(["hover", "shadcn", "smoke"]))
  expect(affectedTests(["README.md"])?.checks).toEqual(new Set(["playground"]))
  expect(affectedTests(["tests/page/Overlays.test.ts"])?.checks.size).toBe(0)
})

test("runs everything without usable history or when any input is unknown", () => {
  expect(affectedTests(changedFiles(undefined))).toBeUndefined()
  expect(affectedTests(changedFiles("0".repeat(40)))).toBeUndefined()
  expect(affectedTests([])).toBeUndefined()
  for (const file of [
    "playground/vite.config.ts",
    "bun.lock",
    "src/cli/index.ts",
    "other\ntests/Docs.test.ts"
  ]) {
    expect(affectedTests(["src/widgets/timeline.ts", file])).toBeUndefined()
  }
})
