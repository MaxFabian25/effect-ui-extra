import { expect, test } from "vite-plus/test"
import { select } from "../../scripts/test-ci.js"

test("follows a widget's imports and adds the tests that read files", () => {
  const tests = select([["M", "src/widgets/asyncOptions.ts"]], "pull_request")
  for (const name of [
    "tests/Docs.test.ts",
    "tests/scripts/Toolchain.test.ts",
    "tests/widgets/WidgetsV2.test.ts",
    "tests/presets/Prompt.test.ts",
    "playground/tests/Playground.test.ts",
    "package",
    "smoke",
    "verify:faults"
  ])
    expect(tests).toContain(name)
  expect(tests).not.toContain("tests/motion/Carousel.test.ts")
  expect(tests).not.toContain("styles")
})

test("includes the browser and filesystem readers of styles and fixtures", () => {
  const styles = select([["M", "styles/effect-ui.css"]], "push")
  for (const name of [
    "tests/theme/Theme.test.ts",
    "tests/widgets/WidgetsV3.test.ts",
    "styles",
    "smoke"
  ])
    expect(styles).toContain(name)
  const always = [
    "tests/Docs.test.ts",
    "tests/scripts/Toolchain.test.ts",
    "docs"
  ]
  for (const fixture of ["shadcn-effect-init.json", "fibre-ui-theme.css"]) {
    expect(
      select([["M", `tests/presets/fixtures/${fixture}`]], "push")
    ).toEqual([...always, "tests/presets/Shadcn.test.ts", "styles"])
  }
  expect(select([["M", "README.md"]], "push")).toEqual(
    expect.arrayContaining(["tests/presets/Shadcn.test.ts", "styles"])
  )
  expect(select([["M", "tests/page/Overlays.test.ts"]], "push")).toEqual([
    ...always,
    "tests/page/Overlays.test.ts"
  ])
})

test("leaves the planted faults of a push to the daily run", () => {
  const tests = select([["M", "src/widgets/timeline.ts"]], "push")
  expect(tests).toContain("tests/widgets/WidgetsV5.test.ts")
  expect(tests).not.toContain("verify:faults")
})

test.each([
  ["M", "playground/vite.config.ts"],
  ["M", "bun.lock"],
  ["M", "src/cli/index.ts"],
  ["M", "other\ntests/Docs.test.ts"],
  ["D", "tests/page/Overlays.test.ts"],
  ["A", "src/widgets/new.ts"]
] as const)("runs everything for %s %j", (status, file) => {
  expect(
    select(
      [
        ["M", "src/widgets/timeline.ts"],
        [status, file]
      ],
      "push"
    )
  ).toEqual({ everything: `${file} changed (${status})` })
})
