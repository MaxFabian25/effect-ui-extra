import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { existsSync, readFileSync } from "node:fs"
import { basename, join, relative, resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../..")
const SELF = relative(ROOT, import.meta.path)

const FIX =
  "use bun or bunx instead; only the stage job in .github/workflows/release.yml runs npm on Node, because bun publish 1.4.5 cannot stage or add provenance"

const OTHER_TOOL = "npm|npx|pnpm|yarn|node"
const SHELL_COMMAND = new RegExp(
  `(?:^|[\\s;&|(\`"'])(${OTHER_TOOL})(?=$|[\\s;&|)\`"'])`
)
const SPAWN_ARRAY = new RegExp(`\\[\\s*["'\`](${OTHER_TOOL})["'\`]`)
const BUN_SHELL = new RegExp(`\\$\`\\s*(${OTHER_TOOL})\\b`)
const SHEBANG = /^#!.*\b(node|npx)\b/
const FOREIGN_LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml"
])
const RELEASE_WORKFLOW = ".github/workflows/release.yml"

const decodeRecord = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
  { onExcessProperty: "error" }
)

/** Every string leaf with the key that holds it, skipping the npm release job. */
const stringLeaves = (
  value: unknown,
  path: ReadonlyArray<string>
): ReadonlyArray<readonly [ReadonlyArray<string>, string]> => {
  if (typeof value === "string") return [[path, value]]
  if (typeof value !== "object" || value === null) return []
  return Object.entries(value).flatMap(([key, child]) =>
    stringLeaves(child, [...path, key])
  )
}

const shellHits = (where: string, text: string): ReadonlyArray<string> =>
  text.split("\n").flatMap((line) => {
    const tool = SHELL_COMMAND.exec(line)?.[1]
    return tool === undefined ? [] : [`${where}: runs ${tool}; ${FIX}`]
  })

const workflowHits = (file: string, text: string): ReadonlyArray<string> =>
  stringLeaves(decodeRecord(Bun.YAML.parse(text)), []).flatMap(
    ([path, value]) => {
      const where = `${file} (${path.join(".")})`
      if (
        file === RELEASE_WORKFLOW &&
        path[0] === "jobs" &&
        path[1] === "stage"
      )
        return []
      const key = path.at(-1)
      if (key === "uses" && value.startsWith("actions/setup-node@"))
        return [`${where}: sets up Node; ${FIX}`]
      return key === "run" || key === "test-command"
        ? shellHits(where, value)
        : []
    }
  )

const manifestHits = (file: string, text: string): ReadonlyArray<string> =>
  stringLeaves(decodeRecord(JSON.parse(text))["scripts"], []).flatMap(
    ([path, value]) => shellHits(`${file} (scripts.${path.join(".")})`, value)
  )

const scriptHits = (file: string, text: string): ReadonlyArray<string> => {
  const shebang = SHEBANG.exec(text.split("\n")[0] ?? "")?.[1]
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
  return [
    ...(shebang === undefined
      ? []
      : [`${file}:1: shebang runs ${shebang}; ${FIX}`]),
    ...code.split("\n").flatMap((line, i) => {
      const tool = (SPAWN_ARRAY.exec(line) ?? BUN_SHELL.exec(line))?.[1]
      return tool === undefined
        ? []
        : [`${file}:${i + 1}: runs ${tool}; ${FIX}`]
    })
  ]
}

/** Finds repository tooling that runs something other than Bun. */
const findNonBunTooling = (
  file: string,
  text: string
): ReadonlyArray<string> => {
  if (FOREIGN_LOCKFILES.has(basename(file)))
    return [`${file}: lockfile of another package manager; ${FIX}`]
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))
    return workflowHits(file, text)
  if (basename(file) === "package.json") return manifestHits(file, text)
  if (/\.(?:[cm]?[jt]s)$/.test(file) && !/^(?:playground\/)?src\//.test(file))
    return scriptHits(file, text)
  return []
}

const repositoryFiles = (): ReadonlyArray<string> =>
  Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: ROOT }
  )
    .stdout.toString()
    .split("\n")
    .filter(
      (file) => file.length > 0 && file !== SELF && existsSync(join(ROOT, file))
    )

describe("Bun-only tooling", () => {
  it("runs every script, workflow step and package manager on Bun outside the npm release job", () => {
    const files = repositoryFiles()
    expect(files).toContain(RELEASE_WORKFLOW)
    const hits = files.flatMap((file) =>
      findNonBunTooling(file, readFileSync(join(ROOT, file), "utf8"))
    )
    expect(hits).toEqual([])
  })

  it("flags npm in a script, a spawn, a workflow and a lockfile, and allows it only in the release stage job", () => {
    const flagged = (file: string, text: string) =>
      findNonBunTooling(file, text).length > 0
    expect(flagged("package.json", '{"scripts":{"pack":"npm pack"}}')).toBe(
      true
    )
    expect(flagged("scripts/pack.ts", 'run(["npm", "pack"], ROOT)')).toBe(true)
    expect(flagged("scripts/pack.ts", "// `npm pack` keeps exports")).toBe(
      false
    )
    expect(flagged("package-lock.json", "{}")).toBe(true)
    const release = (job: string) =>
      `jobs:\n  ${job}:\n    steps:\n      - run: npm stage publish x.tgz\n`
    expect(flagged(RELEASE_WORKFLOW, release("stage"))).toBe(false)
    expect(flagged(RELEASE_WORKFLOW, release("pack"))).toBe(true)
    expect(
      flagged(
        ".github/workflows/ci.yml",
        'jobs:\n  verify:\n    with:\n      test-command: "bun run build && npx tsc"\n'
      )
    ).toBe(true)
  })
})
