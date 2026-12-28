// Prints the names in `.effect-tests.json` that the changes since $BASE_SHA can
// affect. After a push to main, the planted faults wait for the daily run,
// unless everything has to run.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Config, Console, Effect } from "effect"

const FAULTS = "verify:faults"
const list = (pattern: string) =>
  [...new Bun.Glob(pattern).scanSync(".")].sort()
const TESTS = list("tests/**/*.test.ts")
const PLAYGROUND = list("playground/tests/*.test.{ts,js}")

// These read every file of the repository, or most of them.
const ALWAYS = ["tests/Docs.test.ts", "tests/scripts/Toolchain.test.ts", "docs"]
// These copy src/ or start its command, so their imports don't show what they read.
const COPIES = [
  "tests/presets/Presets.test.ts",
  "tests/presets/Prompt.test.ts",
  "tests/presets/Shadcn.test.ts"
]

const transpiler = new Bun.Transpiler({ loader: "ts" })
const SOURCES = new Set([...list("src/**/*.ts"), ...list("tests/**/*.ts")])
const importsOf = (file: string) =>
  transpiler
    .scanImports(readFileSync(file, "utf8").replace(/^#!.*/u, ""))
    .filter(({ path }) => path.startsWith("."))
    .map(({ path }) => join(file, "..", path).replace(/\.js$/u, ".ts"))
    .filter((path) => SOURCES.has(path))

/** The tests that import a file, also through other files. */
const importersOf = (file: string) => {
  const imports = [...SOURCES].map((path) => [path, importsOf(path)] as const)
  const found = new Set([file])
  // A loop over a set also visits what is added on the way.
  for (const target of found) {
    for (const [path, targets] of imports) {
      if (targets.includes(target)) found.add(path)
    }
  }
  return TESTS.filter((test) => found.has(test))
}

type Tests = ReadonlyArray<string> | ((file: string) => ReadonlyArray<string>)
type Rows = ReadonlyArray<readonly [RegExp, Tests]>

/** The first row that fits a file names its tests. A file without a row runs everything. */
const DOCUMENTS: Rows = [
  // Only the tests that always run read these. New and deleted ones count too.
  [/^CHANGELOG\.md$|^docs\/|^\.vscode\/|^\.github\/dependabot\.yml$/u, []]
]
const CODE: Rows = [
  [
    /^src\/(?:a11y|direct|motion|page|widgets)\/\w+\.ts$/u,
    (file) => [
      ...importersOf(file),
      ...COPIES,
      ...PLAYGROUND,
      "package",
      "playground",
      "smoke",
      FAULTS
    ]
  ],
  [
    /^styles\/effect-ui\.css$/u,
    [
      "tests/theme/Theme.test.ts",
      "tests/widgets/WidgetsV3.test.ts",
      ...COPIES,
      ...PLAYGROUND,
      "package",
      "playground",
      "styles",
      "smoke"
    ]
  ],
  [
    /^playground\/(?:(?:src|tests|scripts)\/[\w./-]+\.(?:ts|css)|index\.html)$/u,
    [...PLAYGROUND, "playground", "smoke"]
  ],
  // The package holds these. The README's CSS for Fibre UI is tested in a browser too.
  [
    /^README\.md$/u,
    [
      "playground/tests/Deploy.test.ts",
      "tests/presets/Shadcn.test.ts",
      "package",
      "playground",
      "styles"
    ]
  ],
  [
    /^(?:AGENTS\.md|llms\.txt|LICENSE)$/u,
    ["playground/tests/Deploy.test.ts", "package", "playground"]
  ],
  [
    /^tests\/presets\/fixtures\/(?:shadcn-effect-init\.json|fibre-ui-theme\.css)$/u,
    ["tests/presets/Shadcn.test.ts", "styles"]
  ],
  [/^scripts\/verify-faults\.ts$/u, [FAULTS]]
]
const ownTest = (file: string) => (TESTS.includes(file) ? [file] : undefined)

const namesOf = (rows: Rows, file: string) => {
  const tests = rows.find(([files]) => files.test(file))?.[1]
  return typeof tests === "function" ? tests(file) : tests
}

const testsOf = (status: string, file: string) => {
  const documents = namesOf(DOCUMENTS, file)
  if (documents !== undefined) return documents
  // Git still names a deleted file, and a new one can change what a test finds.
  if (status !== "M") return undefined
  return namesOf(CODE, file) ?? ownTest(file)
}

type Selection = ReadonlyArray<string> | { readonly everything: string }

/** Each change is Git's letter for it and the file. */
export const select = (
  changes: ReadonlyArray<readonly [status: string, file: string]>,
  event: string
): Selection => {
  const names = new Set<string>(ALWAYS)
  for (const [status, file] of changes) {
    const tests = testsOf(status, file)
    if (tests === undefined) {
      return { everything: `${file} changed (${status})` }
    }
    for (const test of tests) names.add(test)
  }
  if (event === "push") names.delete(FAULTS)
  return [...names]
}

const main = Effect.gen(function* () {
  const base = yield* Config.String("BASE_SHA")
  const event = yield* Config.String("GITHUB_EVENT_NAME").pipe(
    Config.withDefault("pull_request")
  )
  const diff = execFileSync(
    "git",
    ["diff", "--name-status", "--no-renames", "--no-ext-diff", "-z", base],
    { encoding: "utf8" }
  ).split("\0")
  const changes: Array<readonly [string, string]> = []
  for (let i = 0; i < diff.length - 1; i += 2) {
    changes.push([diff[i] ?? "", diff[i + 1] ?? ""])
  }
  yield* Console.log(JSON.stringify(select(changes, event)))
})

if (import.meta.main) await Effect.runPromise(main)
