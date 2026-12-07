import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import {
  composeVisualPreset,
  decodePresetCode,
  decodeProjectUiConfig,
  encodePresetCode,
  generateCustomPresetCss,
  generatePresetCss,
  handleMcpLine,
  handleMcpRequest,
  listVisualPresets,
  runCli,
  VISUAL_PRESETS
} from "../../src/registry/index.js"
import type { JsonRpcResponse } from "../../src/registry/index.js"
import {
  auditThemeContrast,
  themeContrastPairs
} from "../../src/theme/index.js"

const ROOT = resolve(import.meta.dir, "../..")
const CLI_ENTRY = join(ROOT, "src/cli/index.ts")
// Each removed command starts a Bun process; 5 s is too short on a loaded machine.
const SUBPROCESS_TEST_TIMEOUT_MS = 30_000

const SHADCN_EFFECT_LINE =
  "Components come from shadcn-effect: bunx shadcn@latest add @shadcn-effect/<name> (https://shadcn-effect.com)."

const McpContentSchema = Schema.Struct({
  content: Schema.Array(Schema.Struct({ text: Schema.String }))
})

const decodePartial = <S extends Schema.Decoder<unknown>>(
  schema: S,
  input: unknown
): S["Type"] =>
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- test assertions inspect selected fields from full MCP JSON-RPC responses
  Schema.decodeUnknownSync(schema)(input)

const readMcpText = (res: JsonRpcResponse | null): string => {
  const decoded = decodePartial(McpContentSchema, res?.result)
  const first = decoded.content[0]
  if (first === undefined) throw new Error("Expected MCP text content")
  return first.text
}

const callTool = (name: string, args: Record<string, unknown> = {}) =>
  handleMcpRequest({
    jsonrpc: "2.0",
    id: name,
    method: "tools/call",
    params: { name, arguments: args }
  })

const withTmp = <A>(f: (dir: string) => A): A => {
  const dir = mkdtempSync(join(tmpdir(), "effect-ui-cli-"))
  try {
    return f(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const listFiles = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort()

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"))

describe("Visual presets WCAG 2.1 AA audit", () => {
  it("audits all 8 visual presets and composed accent/baseColor presets with zero contrast failures", () => {
    const presets = listVisualPresets()
    expect(presets.length).toBe(8)

    for (const preset of presets) {
      const lightFailures = auditThemeContrast(themeContrastPairs(preset.light))
      const darkFailures = auditThemeContrast(themeContrastPairs(preset.dark))
      expect({ preset: preset.name, lightFailures, darkFailures }).toEqual({
        preset: preset.name,
        lightFailures: [],
        darkFailures: []
      })

      const css = generatePresetCss(preset.name)
      expect(css).toContain("@layer effect-ui")
      expect(css).toContain("@theme inline")
      expect(css).toContain("--color-chart-1: var(--eui-chart-1);")
    }

    // Composable preset code round-trip and contrast audit across accents
    for (const accent of [
      "blue",
      "emerald",
      "amber",
      "rose",
      "violet"
    ] as const) {
      const spec = {
        style: "luma" as const,
        baseColor: "slate" as const,
        accent,
        radius: "lg" as const
      }
      const code = encodePresetCode(spec)
      expect(decodePresetCode(code)).toEqual(spec)
      const composed = composeVisualPreset(spec)
      expect(auditThemeContrast(themeContrastPairs(composed.light))).toEqual([])
      expect(auditThemeContrast(themeContrastPairs(composed.dark))).toEqual([])
      expect(generateCustomPresetCss(code)).toContain(code)
    }
  })

  it("keeps VISUAL_PRESETS and every style's theme CSS byte-identical to 0.5.1", () => {
    // SHA-256 of each output at b80a1a7 (0.5.1). effect-visual imports
    // VISUAL_PRESETS, so change a hash only with a deliberate preset change.
    const sha256 = (text: string) =>
      new Bun.CryptoHasher("sha256").update(text).digest("hex")
    const actual: Record<string, string> = {
      VISUAL_PRESETS: sha256(JSON.stringify(VISUAL_PRESETS)),
      ...Object.fromEntries(
        listVisualPresets().map((p) => [
          p.name,
          sha256(generatePresetCss(p.name))
        ])
      ),
      "v1-rhea-stone-violet-lg": sha256(
        generateCustomPresetCss(decodePresetCode("v1-rhea-stone-violet-lg"))
      )
    }
    expect(actual).toEqual({
      VISUAL_PRESETS:
        "b6e4a6c4b98591dc25367202f8cc674e98b6f9c897151be65c0a853cf56a9829",
      nova: "2eea230a933eda4c4a4b9e78ae426cde6ec4d3de3102117bad4088525301d291",
      vega: "e563d99c99e9658d191f9acab552f51e11ca785d7787af591ff4f25cd1e61486",
      maia: "b2994d0b8d100eced573bdae7b53f8be14d7bf768348d4e121c882230f6a1287",
      lyra: "58c0c77a3d0b35fe96f7900e9245a70974fae0035bb0d7f8f8dc47315efe7bb5",
      mira: "e5cb9639b7184b7ba0803e91e76f9b240bba56fa24b97b1ed41aae740dd321fe",
      luma: "4a985209020f98081c45ef25dd82aba962acf40299ba58aedfb756ca1041c7ad",
      rhea: "3c847379d918c1ff92be945fd4913be34933b46ba95dd082320e830132b4464d",
      sera: "486521daa001f7ecf1dee266adc917b4a332ebf12605908e651b6fd9a3b02869",
      "v1-rhea-stone-violet-lg":
        "cd54b9136dc4da104442c4688ed5df1a4b44806af195a4d014b994e81679e04f"
    })
  })
})

describe("effect-ui theme CLI", () => {
  it("init in an empty folder writes exactly the theme CSS and effect-ui.json", () => {
    withTmp((dir) => {
      const res = runCli(["init", "--preset", "mira", "--dir", "app/ui"], dir)
      expect(res).toEqual({
        exitCode: 0,
        stdout:
          "Initialized effect-ui (mira) -> app/ui/theme.css, effect-ui.json\n",
        stderr: ""
      })
      expect(listFiles(dir)).toEqual(["app/ui/theme.css", "effect-ui.json"])
      expect(readFileSync(join(dir, "app/ui/theme.css"), "utf8")).toBe(
        generatePresetCss("mira")
      )
      expect(readJson(join(dir, "effect-ui.json"))).toEqual({
        preset: "mira",
        dir: "app/ui",
        cssPath: "app/ui/theme.css"
      })
    })
  })

  it("applies styles and preset codes, and info reports them", () => {
    withTmp((dir) => {
      expect(runCli(["init"], dir).exitCode).toBe(0)
      expect(runCli(["info"], dir).stdout).toBe(
        "Preset: nova\nDirectory: src/ui (CSS: src/ui/theme.css)\n"
      )

      expect(runCli(["preset", "apply", "lyra"], dir)).toEqual({
        exitCode: 0,
        stdout: 'Applied preset "lyra" -> src/ui/theme.css\n',
        stderr: ""
      })
      expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toBe(
        generatePresetCss("lyra")
      )

      const encoded = runCli(
        [
          "preset",
          "encode",
          "--style",
          "sera",
          "--base",
          "slate",
          "--accent",
          "emerald",
          "--radius",
          "lg"
        ],
        dir
      )
      expect(encoded.stdout).toBe("v1-sera-slate-emerald-lg\n")
      expect(
        runCli(["preset", "decode", "v1-sera-slate-emerald-lg"], dir).stdout
      ).toBe(
        '{"style":"sera","baseColor":"slate","accent":"emerald","radius":"lg"}\n'
      )

      expect(
        runCli(["preset", "apply", "v1-sera-slate-emerald-lg"], dir).exitCode
      ).toBe(0)
      expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toBe(
        generateCustomPresetCss(decodePresetCode("v1-sera-slate-emerald-lg"))
      )
      expect(readJson(join(dir, "effect-ui.json"))).toEqual({
        preset: "sera",
        dir: "src/ui",
        cssPath: "src/ui/theme.css",
        presetCode: "v1-sera-slate-emerald-lg"
      })
      expect(runCli(["info"], dir).stdout).toBe(
        "Preset: sera (v1-sera-slate-emerald-lg)\nDirectory: src/ui (CSS: src/ui/theme.css)\n"
      )

      // A plain style drops the stored code again.
      expect(runCli(["preset", "apply", "nova"], dir).exitCode).toBe(0)
      expect(readJson(join(dir, "effect-ui.json"))).toEqual({
        preset: "nova",
        dir: "src/ui",
        cssPath: "src/ui/theme.css"
      })

      const list = runCli(["preset", "list"], dir)
      expect(list.stdout.trimEnd().split("\n")).toHaveLength(8)
      expect(runCli(["preset", "apply", "neon"], dir).exitCode).toBe(1)
    })
  })

  it("prints help that sends readers to shadcn-effect and lists only the kept commands", () => {
    const res = runCli(["--help"], tmpdir())
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain(`\n${SHADCN_EFFECT_LINE}\n`)
    const commands = res.stdout
      .split("Commands:\n")[1]
      ?.trimEnd()
      .split("\n")
      .map((line) => line.trim().split(" ")[0])
    expect(commands).toEqual(["init", "info", "prompt", "preset", "mcp"])
  })

  it.each([
    [["add", "button"]],
    [["add", "@acme/banner"]],
    [["list"]],
    [["search", "button"]],
    [["view", "button"]],
    [["docs", "button"]],
    [["apply"]],
    [["diff"]],
    [["icon-pack", "lucide"]],
    [["registry", "build"]]
  ])(
    "the removed command %p exits 1, prints the usage and writes nothing",
    (argv) => {
      withTmp((dir) => {
        writeFileSync(join(dir, "registry.json"), '{"name":"acme","items":[]}')
        const proc = Bun.spawnSync(["bun", CLI_ENTRY, ...argv], { cwd: dir })
        expect(proc.exitCode).toBe(1)
        expect(proc.stdout.toString()).toBe("")
        const stderr = proc.stderr.toString()
        expect(stderr).toStartWith(`Unknown command: ${argv[0]}\n`)
        expect(stderr).toContain(`\n${SHADCN_EFFECT_LINE}\n`)
        expect(stderr).toContain("\nCommands:\n")
        expect(listFiles(dir)).toEqual(["registry.json"])
      })
    },
    SUBPROCESS_TEST_TIMEOUT_MS
  )

  it("rejects excess and removed keys in effect-ui.json", () => {
    const base = {
      preset: "nova",
      dir: "src/ui",
      cssPath: "src/ui/theme.css"
    } as const
    expect(decodeProjectUiConfig(base)).toEqual(base)
    for (const extra of [
      { unexpectedKey: true },
      { iconPack: "inline-svg" },
      { installed: ["cn"] },
      { registries: { "@acme": "./reg" } }
    ]) {
      expect(() => decodeProjectUiConfig({ ...base, ...extra })).toThrow()
    }
    withTmp((dir) => {
      mkdirSync(join(dir, "src/ui"), { recursive: true })
      writeFileSync(
        join(dir, "effect-ui.json"),
        JSON.stringify({ ...base, iconPack: "lucide", installed: ["cn"] })
      )
      const res = runCli(["preset", "apply", "lyra"], dir)
      expect(res.exitCode).toBe(1)
      expect(res.stderr).toContain("iconPack")
      expect(existsSync(join(dir, "src/ui/theme.css"))).toBe(false)
    })
  })
})

describe("effect-ui MCP server", () => {
  it("lists exactly the preset and audit tools", () => {
    const tools = decodePartial(
      Schema.Struct({
        tools: Schema.Array(Schema.Struct({ name: Schema.String }))
      }),
      handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/list" })?.result
    )
    expect(tools.tools.map((t) => t.name)).toEqual([
      "list_presets",
      "compose_preset",
      "get_audit_checklist"
    ])
  })

  it("serves the preset and audit tools and refuses the removed item tools", () => {
    const presets = decodePartial(
      Schema.Struct({
        presets: Schema.Array(Schema.Struct({ name: Schema.String }))
      }),
      JSON.parse(readMcpText(callTool("list_presets")))
    )
    expect(presets.presets.map((p) => p.name)).toEqual(
      listVisualPresets().map((p) => p.name)
    )

    expect(
      JSON.parse(
        readMcpText(
          callTool("compose_preset", {
            style: "rhea",
            baseColor: "stone",
            accent: "violet",
            radius: "lg"
          })
        )
      )
    ).toEqual({
      code: "v1-rhea-stone-violet-lg",
      spec: {
        style: "rhea",
        baseColor: "stone",
        accent: "violet",
        radius: "lg"
      },
      applyCommand:
        "bunx --no-install effect-ui preset apply v1-rhea-stone-violet-lg"
    })
    const badCompose = callTool("compose_preset", { style: "neon" })
    expect(badCompose?.result).toMatchObject({ isError: true })

    const audit = decodePartial(
      Schema.Struct({ gates: Schema.Array(Schema.Unknown) }),
      JSON.parse(readMcpText(callTool("get_audit_checklist")))
    )
    expect(audit.gates).toContainEqual({
      id: "markup-integrity",
      module: "effect-ui-extra/a11y",
      check: "checkMarkup(html)"
    })
    expect(audit.gates).toHaveLength(5)

    for (const removed of [
      "list_items",
      "search_items",
      "view_items",
      "get_item_docs",
      "get_add_command"
    ]) {
      const res = callTool(removed, { names: ["button"], name: "button" })
      expect(res?.result).toMatchObject({ isError: true })
      expect(readMcpText(res)).toContain(`Unknown tool: ${removed}`)
    }
  })

  it("answers initialize, ping, notifications, parse errors and unknown methods", () => {
    const init = decodePartial(
      Schema.Struct({
        serverInfo: Schema.Struct({
          name: Schema.String,
          version: Schema.String
        })
      }),
      handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" })?.result
    )
    const pkg = decodePartial(
      Schema.Struct({ version: Schema.String }),
      readJson(resolve(ROOT, "package.json"))
    )
    expect(init.serverInfo).toEqual({
      name: "effect-ui-registry",
      version: pkg.version
    })
    expect(
      handleMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" })
    ).toBeNull()
    expect(
      handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "ping" })?.result
    ).toEqual({})
    const badLine = handleMcpLine("{not-json")
    if (badLine === null) {
      throw new Error("Expected JSON-RPC parse error response")
    }
    expect(
      decodePartial(
        Schema.Struct({ error: Schema.Struct({ code: Schema.Finite }) }),
        JSON.parse(badLine)
      ).error.code
    ).toBe(-32700)
    expect(
      handleMcpRequest({ jsonrpc: "2.0", id: 10, method: "nope" })?.error?.code
    ).toBe(-32601)
  })

  it("keeps effect-ui-extra's own version when either CLI entry point is bundled inside a consumer app", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "effect-ui-mcp-bundle-"))
    try {
      const repoDistCli = resolve(ROOT, "dist/cli/index.js")
      // Without dist/, compile inside the repo so the output resolves `effect`
      // from the repo's node_modules.
      const compiledDir = existsSync(repoDistCli)
        ? undefined
        : mkdtempSync(join(ROOT, "node_modules", ".effect-ui-compiled-"))
      try {
        writeFileSync(
          join(tmp, "package.json"),
          JSON.stringify({ name: "consumer-app", version: "9.8.7" }),
          "utf8"
        )
        const pkg = decodePartial(
          Schema.Struct({ version: Schema.String }),
          readJson(resolve(ROOT, "package.json"))
        )
        let distCli = repoDistCli
        if (compiledDir !== undefined) {
          const tscProc = Bun.spawnSync(
            [
              resolve(ROOT, "node_modules/.bin/tsc"),
              "-p",
              resolve(ROOT, "tsconfig.build.json"),
              "--outDir",
              compiledDir
            ],
            { cwd: ROOT }
          )
          expect(tscProc.exitCode).toBe(0)
          distCli = join(compiledDir, "cli/index.js")
        }

        const initPayload = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`
        const entrypoints: ReadonlyArray<{
          readonly entry: string
          readonly outName: string
        }> = [
          { entry: CLI_ENTRY, outName: "effect-ui-src.js" },
          { entry: distCli, outName: "effect-ui-dist.js" }
        ]

        const outDir = join(tmp, "dist", "server")
        mkdirSync(outDir, { recursive: true })
        for (const { entry, outName } of entrypoints) {
          const built = await Bun.build({
            entrypoints: [entry],
            outdir: outDir,
            target: "bun",
            format: "esm",
            naming: outName
          })
          expect(built.success).toBe(true)
          const proc = Bun.spawnSync(["bun", join(outDir, outName), "mcp"], {
            cwd: tmp,
            stdin: new TextEncoder().encode(initPayload)
          })
          expect(proc.exitCode).toBe(0)
          const line = proc.stdout.toString().trim().split("\n")[0] ?? ""
          const parsed = decodePartial(
            Schema.Struct({
              result: Schema.Struct({
                protocolVersion: Schema.String,
                serverInfo: Schema.Struct({
                  name: Schema.String,
                  version: Schema.String
                })
              })
            }),
            JSON.parse(line)
          )
          expect(parsed.result.protocolVersion).toBe("2024-11-05")
          expect(parsed.result.serverInfo.name).toBe("effect-ui-registry")
          expect(parsed.result.serverInfo.version).toBe(pkg.version)
          expect(parsed.result.serverInfo.version).not.toBe("9.8.7")
        }
      } finally {
        if (compiledDir !== undefined) {
          rmSync(compiledDir, { recursive: true, force: true })
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    // Without dist/, the fallback compile alone takes about 6 s.
  }, 60_000)
})
