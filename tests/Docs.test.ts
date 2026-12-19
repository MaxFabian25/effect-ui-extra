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

test("describes the registry as the theme layer and names no removed component feature", () => {
  for (const file of [
    "README.md",
    "AGENTS.md",
    "llms.txt",
    "package.json",
    "scripts/gen-docs.ts"
  ]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
    const removed = [
      /blueprint/i,
      /REGISTRY_ITEMS/,
      /effect-ui add/,
      /icon-pack/
    ].filter((term) => term.test(text))
    expect({ file, removed }).toEqual({ file, removed: [] })
    expect({ file, namesShadcnEffect: text.includes("shadcn-effect") }).toEqual(
      { file, namesShadcnEffect: true }
    )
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

const CI_PLAYWRIGHT_INSTALL_STEP =
  "bunx --no-install playwright install --with-deps chromium webkit"

const hasStrayNoInstall = (file: string, line: string): boolean => {
  if (!/--no-install/.test(line)) return false
  if (file !== ".github/workflows/ci.yml") return true
  const match = /^\s*test-command:\s*"(.*)"\s*$/.exec(line)
  if (match === null) return true
  const segments = (match[1] ?? "").split("&&").map((seg) => seg.trim())
  let exempted = false
  return segments.some((seg) => {
    if (!exempted && seg === CI_PLAYWRIGHT_INSTALL_STEP) {
      exempted = true
      return false
    }
    return /--no-install/.test(seg)
  })
}

const findNameGuardViolations = (
  file: string,
  text: string
): ReadonlyArray<string> =>
  text.split("\n").flatMap((line, i) => {
    const oldName =
      /bunx (--no-install )?effect-ui |effect-ui-extra\/registry|\.\/registry\/shadcn/.test(
        line
      )
    return oldName || hasStrayNoInstall(file, line)
      ? [`${file}:${i + 1}: ${line.trim()}`]
      : []
  })

test("names only the effect-ui-extra bin and the presets subpath outside docs/adr/", () => {
  const files = trackedFiles()
  expect(files).toContain("README.md")
  expect(files).toContain("src/presets/prompt.ts")
  const hits = files.flatMap((file) =>
    findNameGuardViolations(file, readFileSync(join(ROOT, file), "utf8"))
  )
  expect(hits).toEqual([])
})

test("limits the --no-install exception to the exact CI Playwright install command", () => {
  expect(
    findNameGuardViolations(
      ".github/workflows/ci.yml",
      `      test-command: "bun run build && ${CI_PLAYWRIGHT_INSTALL_STEP} && bun run check:fluid-hover"`
    )
  ).toEqual([])
  expect(
    findNameGuardViolations(
      ".github/workflows/ci.yml",
      `      test-command: "bun run build && ${CI_PLAYWRIGHT_INSTALL_STEP} --dry-run && bun run check:fluid-hover"`
    )
  ).toEqual([
    `.github/workflows/ci.yml:1: test-command: "bun run build && ${CI_PLAYWRIGHT_INSTALL_STEP} --dry-run && bun run check:fluid-hover"`
  ])
  expect(
    findNameGuardViolations(
      ".github/workflows/ci.yml",
      `      test-command: "${CI_PLAYWRIGHT_INSTALL_STEP} && ${CI_PLAYWRIGHT_INSTALL_STEP}"`
    )
  ).toEqual([
    `.github/workflows/ci.yml:1: test-command: "${CI_PLAYWRIGHT_INSTALL_STEP} && ${CI_PLAYWRIGHT_INSTALL_STEP}"`
  ])
  expect(
    findNameGuardViolations("README.md", "bunx --no-install playwright test")
  ).toEqual(["README.md:1: bunx --no-install playwright test"])
  expect(
    findNameGuardViolations(
      ".github/workflows/ci.yml",
      `      run: ${CI_PLAYWRIGHT_INSTALL_STEP}`
    )
  ).toEqual([`.github/workflows/ci.yml:1: run: ${CI_PLAYWRIGHT_INSTALL_STEP}`])
  expect(
    findNameGuardViolations(
      ".github/workflows/ci.yml",
      `      test-command: "${CI_PLAYWRIGHT_INSTALL_STEP} && bunx effect-ui init"`
    )
  ).toEqual([
    `.github/workflows/ci.yml:1: test-command: "${CI_PLAYWRIGHT_INSTALL_STEP} && bunx effect-ui init"`
  ])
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
