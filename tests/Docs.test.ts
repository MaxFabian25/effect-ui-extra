import { expect, test } from "vite-plus/test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { runCli } from "../src/presets/cli.js"
import { MCP_TOOL_DEFINITIONS } from "../src/presets/mcp.js"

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

test("names shadcn-effect in every document that describes the package", () => {
  for (const file of [
    "README.md",
    "AGENTS.md",
    "llms.txt",
    "package.json",
    "scripts/gen-docs.ts"
  ]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
    expect({ file, namesShadcnEffect: text.includes("shadcn-effect") }).toEqual(
      { file, namesShadcnEffect: true }
    )
  }
})

test("names Fibre UI as the second source and points to its setup, in every document for agents", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
  expect(readme).toContain("\n## Presets with Fibre UI\n")
  for (const file of ["AGENTS.md", "llms.txt"]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
    expect(text).toContain("github.com/tonycastanheira/fibre-ui")
    expect(text).toContain('"Presets with Fibre UI"')
  }
})

test("includes presets subpath in rule 1 and rendered markup check in AGENTS.md", () => {
  const agents = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8")
  expect(agents).toMatch(/^1\. .*`effect-ui-extra\/presets`/m)
  expect(agents).toContain("`checkMarkup(html)` from `effect-ui-extra/a11y`")
})

const ROOT = new URL("../", import.meta.url).pathname
const trackedFiles = (): ReadonlyArray<string> =>
  Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
    {
      cwd: ROOT
    }
  )
    .stdout.toString()
    .split("\n")
    .filter(
      (file) =>
        file.length > 0 &&
        !file.startsWith("docs/adr/") &&
        file !== "bun.lock" &&
        file !== "tests/Docs.test.ts" &&
        existsSync(join(ROOT, file))
    )

const findNameGuardViolations = (
  file: string,
  text: string
): ReadonlyArray<string> =>
  text
    .split("\n")
    .flatMap((line, i) =>
      /bunx effect-ui |effect-ui add|--no-install|effect-ui-extra\/registry|\.\/registry\/shadcn/.test(
        line
      )
        ? [`${file}:${i + 1}: ${line.trim()}`]
        : []
    )

test("names only the effect-ui-extra bin and the presets subpath outside docs/adr/", () => {
  const files = trackedFiles()
  expect(files).toContain("README.md")
  expect(files).toContain("src/presets/prompt.ts")
  const hits = files.flatMap((file) =>
    findNameGuardViolations(file, readFileSync(join(ROOT, file), "utf8"))
  )
  expect(hits).toEqual([])
})

test("reports the old bin, the old subpaths and --no-install with file and line", () => {
  const lines = [
    "bunx effect-ui init",
    "Run `effect-ui add button`",
    "bunx --no-install playwright test",
    'import "effect-ui-extra/registry"',
    'import "./registry/shadcn"'
  ]
  expect(
    findNameGuardViolations(
      "README.md",
      ["bunx effect-ui-extra init", ...lines].join("\n")
    )
  ).toEqual(lines.map((line, i) => `README.md:${i + 2}: ${line}`))
})

const DOCS = ["README.md", "AGENTS.md", "llms.txt"] as const
const readDoc = (file: string) => readFileSync(join(ROOT, file), "utf8")
const HELP = runCli(["--help"], ROOT).stdout
const HELP_COMMANDS = [
  ...(HELP.split("Commands:\n")[1] ?? "").matchAll(/^ {2}(\w+)/gm)
].map((m) => m[1] ?? "")

test("prints only commands the CLI has in every bunx effect-ui-extra line of the docs", () => {
  expect(HELP_COMMANDS).toEqual(["init", "info", "prompt", "preset", "mcp"])
  for (const file of DOCS) {
    for (const [command] of readDoc(file).matchAll(
      /bunx effect-ui-extra [^`\n)]*/g
    )) {
      const first = command.split(" ")[2] ?? ""
      const listed = first.split("|")
      expect({
        file,
        command,
        known: listed.every((c) => HELP_COMMANDS.includes(c))
      }).toEqual({
        file,
        command,
        known: true
      })
    }
  }
  for (const file of DOCS) {
    expect({
      file,
      lists:
        readDoc(file).includes(`init|info|prompt|preset|mcp`) ||
        readDoc(file).includes("(init, info, prompt, preset, mcp)")
    }).toEqual({ file, lists: true })
  }
})

test("states the MCP tool count and names the tools the server defines", () => {
  const names = MCP_TOOL_DEFINITIONS.map((tool) => tool.name)
  for (const file of DOCS) {
    const text = readDoc(file)
    const counts = [...text.matchAll(/(\d+)-tool/g)].map((m) => Number(m[1]))
    expect({ file, counts }).toEqual({ file, counts: [names.length] })
    for (const name of names) {
      expect({ file, name, named: text.includes(name) }).toEqual({
        file,
        name,
        named: true
      })
    }
  }
})

test("names shadcn-effect's init before every add @shadcn-effect command", () => {
  const printed = {
    "effect-ui-extra --help": HELP,
    "effect-ui-extra prompt": runCli(["prompt"], ROOT).stdout
  }
  const texts: ReadonlyArray<readonly [string, string]> = [
    ...DOCS.map((file) => [file, readDoc(file)] as const),
    ...Object.entries(printed)
  ]
  for (const [file, text] of texts) {
    const add = text.indexOf("add @shadcn-effect/")
    const init = text.indexOf(
      "shadcn@latest init https://shadcn-effect.com/r/init.json"
    )
    expect({ file, add: add >= 0, initFirst: init >= 0 && init < add }).toEqual(
      {
        file,
        add: true,
        initFirst: true
      }
    )
  }
})
