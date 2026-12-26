import { describe, expect, it } from "vite-plus/test"
import { Schema } from "effect"
import { readFileSync, statSync } from "node:fs"
import { basename, join, relative, resolve } from "node:path"
import { runInNewContext } from "node:vm"
import { createScanner, SyntaxKind } from "typescript/ast"

const ROOT = resolve(import.meta.dirname, "../..")
const SELF = relative(ROOT, import.meta.filename)

const FIX =
  "use bun or bunx instead; only release.yml's stage job may set up Node, pin npm and stage a tarball because bun publish 1.4.5 lacks staging and provenance"

const OTHER_TOOL = "npm|npx|pnpm|yarn|node|tsx"
const SHELL_COMMAND = new RegExp(
  [
    String.raw`(?:^|[;&|(\x60]|\s-[a-z]*c\s)\s*`,
    String.raw`(?:(?:env|command|exec|sudo|time|xargs|if|then|else|do|while|until|!|\w+=(?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s"';&|()]*)|-u\s+\w+|-i|--unset=\w+|--)\s+)*`,
    String.raw`["']?(?:[\w./-]+/)?(${OTHER_TOOL})["']?(?=$|[\s;&|)\x60])`,
    String.raw`|\s#.*$|'[^']*'|"(?:\\.|[^"\\$\x60]|\$(?!\())*"`
  ].join(""),
  "g"
)
const CONTROL_KEYWORDS = new Set([
  SyntaxKind.IfKeyword,
  SyntaxKind.ForKeyword,
  SyntaxKind.WhileKeyword,
  SyntaxKind.WithKeyword
])
const EXPRESSION_END = new Set([
  SyntaxKind.Identifier,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken
])

function* scriptLiterals(text: string) {
  const scanner = createScanner(true, undefined, text)
  const templates: Array<{ depth: number; start: number }> = []
  const controlParens: boolean[] = []
  let prefix = ""
  let depth = 0
  let afterDot = false
  let expectControlParen = false
  let canStartRegex = true
  while (true) {
    let kind = scanner.scan()
    if (kind === SyntaxKind.EndOfFile) return
    let start = scanner.getTokenStart()
    // TypeScript 7 can return a zero-width private identifier for a bare #.
    if (scanner.getTokenEnd() === start) {
      scanner.resetTokenState(start + 1)
      continue
    }
    if (
      canStartRegex &&
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken)
    )
      kind = scanner.reScanSlashToken()
    if (kind === SyntaxKind.OpenBraceToken) depth++
    if (kind === SyntaxKind.TemplateHead) templates.push({ depth, start })
    if (kind === SyntaxKind.CloseBraceToken) {
      const template = templates.at(-1)
      if (template?.depth === depth) {
        kind = scanner.reScanTemplateToken(true)
        if (kind === SyntaxKind.TemplateTail) {
          templates.pop()
          start = template.start
        }
      } else depth--
    }
    // A control header opens a statement; a call or grouping ends an expression.
    if (kind === SyntaxKind.OpenParenToken)
      controlParens.push(expectControlParen)
    canStartRegex =
      kind === SyntaxKind.CloseParenToken
        ? controlParens.pop() === true
        : !EXPRESSION_END.has(kind)
    expectControlParen =
      (!afterDot && CONTROL_KEYWORDS.has(kind)) ||
      (expectControlParen && kind === SyntaxKind.AwaitKeyword)
    afterDot =
      kind === SyntaxKind.DotToken || kind === SyntaxKind.QuestionDotToken
    if (templates.length > 0) continue
    if (
      kind === SyntaxKind.StringLiteral ||
      kind === SyntaxKind.NoSubstitutionTemplateLiteral ||
      kind === SyntaxKind.TemplateTail
    ) {
      yield { start, end: scanner.getTokenEnd(), prefix }
      prefix = ""
    } else {
      if (scanner.getTokenFullStart() < start) prefix += " "
      prefix += scanner.getTokenText()
    }
  }
}
const PROCESS_ARGUMENT =
  /(?<![\w$.])(?:(?:Bun|child_process|childProcess|cp)\.)?(?:exec(?:File)?|spawn)(?:Sync)?\s*\(\s*(?:\{\s*cmd\s*:\s*)?(?:\[\s*)?$/
const RUN_ARGUMENT = /\brun(?:Cmd)?\s*\(\s*\[\s*$/
const SHEBANG = new RegExp(`^#!.*\\b(${OTHER_TOOL})\\b`)
const FOREIGN_LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml"
])
const RELEASE_WORKFLOW = ".github/workflows/release.yml"
const NPM_PIN = /^npm install --global npm@\d+\.\d+\.\d+$/
const STAGE_PUBLISH =
  /^npm stage publish (?:"\.\/\$TARBALL"|[a-zA-Z0-9._-]+\.tgz)(?: --access public)?$/

const decodeRecord = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
  { onExcessProperty: "error" }
)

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

const shellHits = (
  where: string,
  text: string,
  staging = false
): ReadonlyArray<string> =>
  text.split("\n").flatMap((line) => {
    const command = line.trim()
    if (command.startsWith("#")) return []
    if (staging && (NPM_PIN.test(command) || STAGE_PUBLISH.test(command)))
      return []
    for (const [, tool] of line.matchAll(SHELL_COMMAND)) {
      if (tool !== undefined) return [`${where}: runs ${tool}; ${FIX}`]
    }
    return []
  })

const workflowHits = (file: string, text: string): ReadonlyArray<string> =>
  stringLeaves(decodeRecord(Bun.YAML.parse(text)), []).flatMap(
    ([path, value]) => {
      const where = `${file} (${path.join(".")})`
      const staging =
        file === RELEASE_WORKFLOW &&
        path[0] === "jobs" &&
        path[1] === "stage" &&
        path[2] === "steps" &&
        path.length === 5
      const key = path.at(-1)
      if (key === "uses" && /^pnpm\/action-setup@/i.test(value))
        return [`${where}: sets up pnpm; ${FIX}`]
      if (key === "uses" && !staging && /^actions\/setup-node@/i.test(value))
        return [`${where}: sets up Node; ${FIX}`]
      return key === "run" || key === "test-command"
        ? shellHits(where, value, staging && key === "run")
        : []
    }
  )

const manifestHits = (file: string, text: string): ReadonlyArray<string> =>
  stringLeaves(decodeRecord(JSON.parse(text))["scripts"], []).flatMap(
    ([path, value]) => shellHits(`${file} (scripts.${path.join(".")})`, value)
  )

const scriptHits = (file: string, text: string): ReadonlyArray<string> => {
  const shebang = SHEBANG.exec(text.split("\n")[0] ?? "")?.[1]
  const hits =
    shebang === undefined ? [] : [`${file}:1: shebang runs ${shebang}; ${FIX}`]
  if (file.endsWith(".sh")) return [...hits, ...shellHits(file, text)]
  for (const { start: index, end, prefix } of scriptLiterals(text)) {
    const bunShell = text[index] === "`" && prefix.endsWith("$")
    if (
      !bunShell &&
      !PROCESS_ARGUMENT.test(prefix) &&
      !RUN_ARGUMENT.test(prefix)
    )
      continue
    const start = text.slice(0, index).split("\n").length
    const literal = text.slice(index + 1, end - 1)
    const command = literal.replace(/\\(["'`])/g, "$1")
    for (const [offset, line] of command.split("\n").entries())
      hits.push(...shellHits(`${file}:${start + offset}`, line))
  }
  return hits
}

/** Finds repository tooling that runs something other than Bun. */
const findNonBunTooling = (
  file: string,
  text: string
): ReadonlyArray<string> => {
  if (FOREIGN_LOCKFILES.has(basename(file)))
    return [`${file}: lockfile of another package manager; ${FIX}`]
  if (
    /^\.github\/(?:workflows\/[^/]+|actions\/(?:.*\/)?action)\.ya?ml$/.test(
      file
    )
  )
    return workflowHits(file, text)
  if (file.endsWith(".sh")) return scriptHits(file, text)
  if (basename(file) === "package.json") return manifestHits(file, text)
  if (/\.(?:[cm]?[jt]s)$/.test(file) && !/^(?:playground\/)?src\//.test(file))
    return scriptHits(file, text)
  return []
}

const repositoryFiles = (): ReadonlyArray<string> => {
  const files = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: ROOT }
  )
  if (files.exitCode !== 0)
    throw new Error(`git ls-files: ${files.stderr.toString()}`)
  return files.stdout
    .toString()
    .split("\0")
    .filter(
      (file) =>
        file.length > 0 &&
        file !== SELF &&
        statSync(join(ROOT, file), { throwIfNoEntry: false })?.isFile()
    )
}

describe("Bun-only tooling", () => {
  it.each([
    ["scripts/pack.ts", 'execSync("npm pack")'],
    ["scripts/pack.ts", 'spawnSync("npm", ["pack"])'],
    ["scripts/pack.ts", 'Bun.spawnSync([\n  "npm", "pack"\n])'],
    ["scripts/pack.ts", 'execFile(\n  "npm", ["pack"])'],
    ["scripts/verify-faults.ts", 'runCmd(["npm", "pack"], dir)'],
    ["scripts/pack.ts", "$`cd artifacts && npm pack`"],
    ["scripts/pack.ts", "Bun.$`npx tsc`"],
    ["scripts/build.js", "#!/usr/bin/env node"],
    ["scripts/build.sh", "#!/usr/bin/env node"],
    ["scripts/release.sh", "#!/bin/sh\ncd artifacts && npm pack"],
    ["package.json", '{"scripts":{"gen:docs":"tsx scripts/gen-docs.ts"}}'],
    [".github/workflows/ci.yml", "steps:\n  - uses: actions/setup-node@v6"],
    [".github/workflows/ci.yml", "steps:\n  - uses: pnpm/action-setup@v4"],
    [".github/actions/setup/action.yml", "runs:\n  steps:\n    - run: npm ci"]
  ])("rejects foreign tooling in %s: %s", (file, source) => {
    const hits = findNonBunTooling(file, source)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain("use bun or bunx")
  })

  it.each([
    'Bun.spawnSync(["npm", "pack"])',
    "$`cd artifacts && npm pack`",
    'execSync("npm pack")',
    'spawnSync("npm", ["pack"])'
  ])(
    "recognizes %s after a regular expression containing a backtick",
    (command) => {
      const file = "tests/presets/Prompt.test.ts"
      const script = [
        "const commands = [...text.matchAll(/bunx [^`\\n]*/g)]",
        "/** Runs each printed `bunx` line. */",
        command,
        "const message = `Import ${uiDir}/theme.css`",
        "// execSync(",
        '"npm pack"'
      ].join("\n")
      expect(findNonBunTooling(file, script)).toEqual([
        `${file}:3: runs npm; ${FIX}`
      ])
    }
  )

  it("finishes scanning heading patterns and continues past an incomplete private name", () => {
    const file = "scripts/headings.ts"
    // Bun's test timeout cannot interrupt a synchronous loop. Only the fixed
    // callback invocation runs in the VM; the fixture stays text.
    const scan = (text: string): unknown =>
      runInNewContext(
        "check()",
        { check: () => findNonBunTooling(file, text) },
        { timeout: 1000 }
      )
    expect(
      scan("if (line) /^# (.+)$/.exec(line)?.forEach(console.log)")
    ).toEqual([])
    expect(scan("for (const line of lines) /^# (.+)$/.test(line)")).toEqual([])
    expect(scan('#\nexecSync("npm pack")')).toEqual([
      `${file}:2: runs npm; ${FIX}`
    ])
  })

  it.each([
    "if (line) /bunx [^`\\n]*/g.exec(line)?.forEach(console.log)",
    "if (line) { /bunx [^`\\n]*/g.exec(line)?.forEach(console.log) }",
    "for (const line of lines.filter(Boolean)) /[^`]+/.exec(line)",
    "for await (const line of lines) /[^`]+/.exec(line)",
    "while (next(line)) /[^`]+/.exec(line)"
  ])("recognizes commands after a control statement: %s", (statement) => {
    const file = "scripts/headings.ts"
    const script = [
      'import { execSync } from "node:child_process"',
      "const line = Bun.argv[2]",
      statement,
      'execSync("npm pack")'
    ].join("\n")
    expect(findNonBunTooling(file, script)).toEqual([
      `${file}:4: runs npm; ${FIX}`
    ])
  })

  it.each(["count()", "(total + 1)", "counts.for(line)", "counts?.if(line)"])(
    "keeps division after %s",
    (value) => {
      const file = "scripts/pack.ts"
      const script = `const ratio = ${value} / execSync("npm pack").length`
      expect(findNonBunTooling(file, script)).toEqual([
        `${file}:1: runs npm; ${FIX}`
      ])
    }
  )

  it("reports the original line after comments without treating examples as commands", () => {
    const script = [
      "/* release example:",
      "execSync('npm pack') */",
      'run(["npm", "pack"], ROOT)'
    ].join("\n")
    expect(findNonBunTooling("scripts/pack.ts", script)).toEqual([
      `scripts/pack.ts:3: runs npm; ${FIX}`
    ])
    expect(
      findNonBunTooling("scripts/pack.sh", "# npm pack\nbun run pack")
    ).toEqual([])
    expect(
      findNonBunTooling("scripts/pack.ts", 'execSync("bun run pack")')
    ).toEqual([])
  })

  it("distinguishes shell commands from messages, package names and build targets", () => {
    const file = "scripts/build.sh"
    const lines = [
      'echo "do not run npm pack"',
      'echo "Bun && npm behave differently"',
      "bun build index.ts --target node",
      "bun add --dev tsx",
      "bun run check # npm pack"
    ]
    expect(findNonBunTooling(file, lines.join("\n"))).toEqual([])
    for (const command of [
      "CI=true npm pack",
      "env -u NODE_ENV npm pack",
      'echo "checking" && npx tsc',
      "exec /usr/bin/node index.js",
      "sh -c 'pnpm test'",
      'version="$(yarn --version)"'
    ])
      expect(findNonBunTooling(file, command)).toHaveLength(1)
  })

  it.each([
    [
      "scripts/build.ts",
      'for (const loader of ["tsx", "ts"] as const) new Bun.Transpiler({ loader })'
    ],
    ["scripts/build.ts", 'const tool = pkg.devDependencies["tsx"]'],
    ["scripts/build.ts", 'const match = /^(tsx|jsx)$/.exec("tsx")'],
    ["scripts/build.sh", 'echo "Bun && npm behave differently: $1"'],
    ["scripts/build.sh", 'echo "Bun $BUN_VERSION; npm is not needed"']
  ])("allows tool names used as data in %s: %s", (file, source) => {
    expect(findNonBunTooling(file, source)).toEqual([])
  })

  it.each([
    ["scripts/build.ts", 'child_process.exec("tsx build.ts")'],
    ["scripts/build.ts", 'Bun.spawn({ cmd: ["tsx", "build.ts"] })'],
    ["scripts/build.ts", 'execSync("cd \\"artifacts\\" && npm pack")'],
    ["scripts/build.sh", 'echo "$1 $(npm --version)"'],
    ["scripts/build.sh", "NODE_OPTIONS= npm pack"],
    ["scripts/build.sh", 'NODE_OPTIONS="--conditions development" npm pack'],
    ["scripts/build.sh", "command -- npm pack"]
  ])("rejects tool names used as commands in %s: %s", (file, source) => {
    expect(findNonBunTooling(file, source)).toHaveLength(1)
  })

  it("limits the staging exception to Node setup, the npm pin and stage publishing", () => {
    const stage = (step: string) =>
      findNonBunTooling(
        RELEASE_WORKFLOW,
        `jobs:\n  stage:\n    steps:\n      - ${step}`
      )
    for (const step of [
      "uses: actions/setup-node@v6",
      "run: npm install --global npm@11.15.0",
      'run: npm stage publish "./$TARBALL" --access public'
    ])
      expect(stage(step)).toEqual([])
    for (const step of [
      "uses: pnpm/action-setup@v4",
      "run: npm pack",
      "run: npm stage publish x.tgz && npm pack",
      "run: |\n          npm stage publish x.tgz\n          npm pack",
      "run: npm install --global npm@11.15.0 && node release.js"
    ])
      expect(stage(step)).toHaveLength(1)
  })

  it("keeps repository tooling on Bun except for the npm staging steps", () => {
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
