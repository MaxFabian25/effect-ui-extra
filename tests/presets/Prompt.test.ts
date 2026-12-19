import { describe, expect, it } from "vite-plus/test"
import { Schema } from "effect"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { readProjectUiConfig, runCli } from "../../src/presets/cli.js"
import { generateShadcnCss } from "../../src/presets/index.js"

const ROOT = resolve(import.meta.dirname, "../..")
// Each printed command starts a Bun process; 5 s is too short on a loaded machine.
const SHELL_TEST_TIMEOUT_MS = 30_000
// zsh expands a leading `=word` to a command path, so it catches quoting that
// sh and bash accept. GitHub's ubuntu-latest image has no zsh.
const HAS_ZSH = Bun.which("zsh") !== null
const SHELLS = ["sh", "bash", ...(HAS_ZSH ? (["zsh"] as const) : [])] as const
const BIN = "effect-ui-extra"
const SANDBOX_HOME = "sandbox-home"
// Nothing here may download a package: a fetch would hit this closed port.
const NO_REGISTRY = "http://127.0.0.1:9/"

// oxlint-disable-next-line anti-slop/require-excess-property-error -- package.json carries many fields; the tests read only the version, the effect peer range and the bin
const pkg = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.String,
    peerDependencies: Schema.Struct({ effect: Schema.String }),
    bin: Schema.Struct({ [BIN]: Schema.String })
  })
)(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")))

const withTmp = <A>(f: (dir: string) => A): A => {
  const dir = mkdtempSync(join(tmpdir(), "effect-ui-prompt-"))
  try {
    return f(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Lays out an app the way `bun add effect-ui-extra` installs this package: its
 * files under node_modules, the bin target made executable and linked from
 * node_modules/.bin, and Effect beside it.
 */
const makeFreshApp = (dir: string): void => {
  const nm = join(dir, "node_modules")
  const pkgDir = join(nm, "effect-ui-extra")
  mkdirSync(join(nm, ".bin"), { recursive: true })
  cpSync(join(ROOT, "src"), join(pkgDir, "src"), { recursive: true })
  cpSync(join(ROOT, "styles"), join(pkgDir, "styles"), { recursive: true })
  cpSync(join(ROOT, "package.json"), join(pkgDir, "package.json"))
  chmodSync(join(pkgDir, pkg.bin[BIN]), 0o755)
  symlinkSync(
    join("..", "effect-ui-extra", pkg.bin[BIN]),
    join(nm, ".bin", BIN)
  )
  symlinkSync(join(ROOT, "node_modules", "effect"), join(nm, "effect"))
  writeFileSync(join(dir, "package.json"), '{"name":"fresh-app"}\n')
}

/** Every `bunx ...` command the text prints, as a line or inside backticks. */
const bunxCommands = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(/bunx [^`\n]*/g)].map((m) => m[0].trim())

const isEffectUiCommand = (command: string): boolean =>
  /\beffect-ui(?![\w.])/.test(command)

/** Runs each printed `bunx` line through `shell` exactly as printed, in a fresh app. */
const runPrintedCliLines = (
  prompt: string,
  cwd: string,
  shell: (typeof SHELLS)[number]
): ReadonlyArray<string> => {
  makeFreshApp(cwd)
  const lines = prompt
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("bunx "))
  // A planted quoting fault that expands $HOME must land in the sandbox.
  const home = join(cwd, SANDBOX_HOME)
  mkdirSync(home, { recursive: true })
  for (const line of lines) {
    const res = Bun.spawnSync([shell, "-c", line], {
      cwd,
      env: { ...process.env, HOME: home, BUN_CONFIG_REGISTRY: NO_REGISTRY }
    })
    expect({
      shell,
      line,
      exitCode: res.exitCode,
      stderr: res.stderr.toString()
    }).toMatchObject({ shell, line, exitCode: 0 })
  }
  return lines
}

const prompt = (args: ReadonlyArray<string>) =>
  runCli(["prompt", ...args], tmpdir())

describe("effect-ui-extra prompt", () => {
  it.each(SHELLS)(
    "prints setup commands that apply the chosen preset code when run in %s in a fresh app",
    (shell) => {
      withTmp((dir) => {
        const res = prompt(["V1-Sera-Slate-Emerald-LG"])
        expect(res.exitCode).toBe(0)
        expect(res.stderr).toBe("")
        expect(res.stdout).toContain(
          "with the preset v1-sera-slate-emerald-lg (style sera, base color slate, accent emerald, radius lg)."
        )
        expect(runPrintedCliLines(res.stdout, dir, shell)).toEqual([
          "bunx effect-ui-extra init --preset sera --dir src/ui",
          "bunx effect-ui-extra preset apply v1-sera-slate-emerald-lg",
          "bunx effect-ui-extra preset apply v1-sera-slate-emerald-lg --format shadcn"
        ])
        expect(readProjectUiConfig(dir)).toEqual({
          preset: "sera",
          dir: "src/ui",
          cssPath: "src/ui/theme.css",
          presetCode: "v1-sera-slate-emerald-lg",
          format: "shadcn"
        })
        expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toBe(
          generateShadcnCss("v1-sera-slate-emerald-lg")
        )
      })
    },
    SHELL_TEST_TIMEOUT_MS
  )

  it.each(
    SHELLS.flatMap((shell) =>
      [
        "my ui",
        "it's ui",
        "src/ui;touch pwned",
        "ui;true",
        "$HOME/ui",
        "=ui"
      ].map((uiDir) => [shell, uiDir])
    )
  )(
    "in %s, quotes --dir %j so the printed commands write into that directory",
    (shell, uiDir) => {
      if (shell !== "sh" && shell !== "bash" && shell !== "zsh") {
        throw new Error(shell)
      }
      withTmp((dir) => {
        const res = prompt(["v1-nova-slate-blue-md", "--dir", uiDir])
        expect(res.exitCode).toBe(0)
        expect(res.stdout).toContain(`Import \`${uiDir}/theme.css\``)
        runPrintedCliLines(res.stdout, dir, shell)
        expect(readProjectUiConfig(dir).dir).toBe(uiDir)
        expect(existsSync(join(dir, uiDir, "theme.css"))).toBe(true)
        expect(existsSync(join(dir, "pwned"))).toBe(false)
        expect(existsSync(join(dir, "ui"))).toBe(false)
        expect(existsSync(join(dir, SANDBOX_HOME, "ui"))).toBe(false)
      })
    },
    SHELL_TEST_TIMEOUT_MS
  )

  it.each([
    ["=ui", "'=ui'"],
    ["$HOME/ui", "'$HOME/ui'"],
    ["ui;true", "'ui;true'"],
    ["it's ui", "'it'\\''s ui'"],
    ["src/ui", "src/ui"]
  ])(
    "prints --dir %j as %s, so shells without zsh's = expansion still check the quoting",
    (uiDir, printed) => {
      expect(prompt(["--dir", uiDir]).stdout).toContain(
        `init --preset nova --dir ${printed}\n`
      )
    }
  )

  it("sends agents to shadcn-effect for components and prints no component, icon or cn step", () => {
    const res = prompt(["v1-nova-slate-blue-md", "--dir", "app/ui"])
    expect(res.exitCode).toBe(0)
    const text = res.stdout
    expect(text).toContain(
      "bunx shadcn@latest init https://shadcn-effect.com/r/init.json"
    )
    expect(text).toContain("bunx shadcn@latest add @shadcn-effect/<name>")
    expect(text).not.toContain("effect-ui add")
    expect(text).not.toContain("--icon-pack")
    expect(text).not.toMatch(/\bicons?\b/i)
    expect(text).not.toMatch(/\bcn\b/)
    const mcpStep = text.split("\n").find((line) => line.includes(" mcp`"))
    const lines = text.split("\n")
    const shadcnSetup = lines.findIndex((line) =>
      line.startsWith("5. Add components from shadcn-effect.")
    )
    expect(shadcnSetup).toBeGreaterThan(-1)
    expect(lines[shadcnSetup + 1]).toMatch(
      /^6\. Rewrite `app\/ui\/theme\.css` in shadcn's variable names/u
    )
    expect(lines[shadcnSetup + 2]).toBe(
      "   bunx effect-ui-extra preset apply v1-nova-slate-blue-md --format shadcn"
    )
    expect(mcpStep).toBe(
      `7. If you support MCP, register \`bunx effect-ui-extra@${pkg.version} mcp\` as a stdio server so you can list and compose presets and read the audit checklist as tools.`
    )
  })

  it("prints every CLI command as bunx effect-ui-extra, never the bare effect-ui name", () => {
    for (const args of [[], ["v1-nova-slate-blue-md", "--dir", "my ui"]]) {
      const commands = bunxCommands(prompt(args).stdout).filter(
        isEffectUiCommand
      )
      expect(commands.length).toBeGreaterThanOrEqual(5)
      for (const command of commands) {
        const valid =
          command.startsWith("bunx effect-ui-extra ") ||
          command.startsWith(`bunx effect-ui-extra@${pkg.version} `)
        expect({ command, valid }).toEqual({ command, valid: true })
      }
    }
  })

  it("installs the matching npm version and Effect peer range with no github: or git ls-remote", () => {
    const res = prompt([])
    expect(res.stdout).toContain(
      `   bun add effect-ui-extra@${pkg.version} effect@${pkg.peerDependencies.effect}\n`
    )
    expect(res.stdout).toContain(`bunx effect-ui-extra@${pkg.version} mcp`)
    expect(res.stdout).not.toContain("github:")
    expect(res.stdout).not.toContain("git ls-remote")
  })

  it("uses a plain style name with --dir before or after it, without a preset apply step", () => {
    for (const args of [
      ["--dir", "app/ui", "lyra"],
      ["lyra", "--dir", "app/ui"]
    ]) {
      const res = prompt(args)
      expect({ args, exitCode: res.exitCode }).toEqual({ args, exitCode: 0 })
      expect(res.stdout).toContain("with the lyra style.")
      expect(res.stdout).toContain(
        "bunx effect-ui-extra init --preset lyra --dir app/ui"
      )
      expect(res.stdout).not.toContain("preset apply v1-")
    }
  })

  it("defaults to the init defaults when no preset is given", () => {
    const res = prompt([])
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain(
      "bunx effect-ui-extra init --preset nova --dir src/ui"
    )
  })

  it.each([[["--help"]], [["-h"]], [["v1-nova-slate-blue-md", "--help"]]])(
    "prints help instead of a prompt for %j",
    (args) => {
      const res = prompt(args)
      expect(res.exitCode).toBe(0)
      expect(res.stdout).toMatch(/^Usage: effect-ui-extra prompt/u)
      expect(res.stdout).not.toContain("Set up effect-ui-extra")
    }
  )

  it.each([
    ["v1-nova-slate-purple-md", 'at ["accent"]'],
    ["v1-nova", "Expected format: v1-<style>-<baseColor>-<accent>-<radius>"],
    ["neon", '"vega" | "nova"']
  ])(
    "rejects the invalid preset %s with a message naming it",
    (preset, detail) => {
      const res = prompt([preset])
      expect(res.exitCode).toBe(1)
      expect(res.stdout).toBe("")
      expect(res.stderr).toContain(`Invalid preset "${preset}".`)
      expect(res.stderr).toContain("Pass a style (vega, nova")
      expect(res.stderr).toContain(detail)
    }
  )

  it.each([
    [["--icon-pack", "lucide"], 'Unknown option "--icon-pack"'],
    [["--icon-pack=lucide"], 'Unknown option "--icon-pack=lucide"'],
    [["--dir=app/ui"], 'Unknown option "--dir=app/ui"'],
    [["lyra", "--dir"], "Missing value for --dir"],
    [["--dir", "--preset", "vega"], "Missing value for --dir"],
    [["--dir", ""], 'Invalid --dir ""'],
    [["--dir", "a", "--dir", "b"], "--dir was given twice"],
    [["nova", "--preset", "vega"], 'Unknown option "--preset"'],
    [["nova", "sera"], 'Unexpected argument "sera"'],
    [["--style", "sera", "--base", "slate"], 'Unknown option "--style"'],
    [["sera", "--accent", "emerald"], 'Unknown option "--accent"']
  ])("rejects %j with a message naming the input", (args, message) => {
    const res = prompt(args)
    expect(res.exitCode).toBe(1)
    expect(res.stdout).toBe("")
    expect(res.stderr).toContain(message)
  })

  it("points preset encode flags at a preset code", () => {
    const res = prompt(["--style", "sera"])
    expect(res.stderr).toContain("effect-ui-extra preset encode --style")
  })
})
