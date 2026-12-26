import { describe, expect, it } from "vite-plus/test"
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
  AccentColorSchema,
  BaseColorSchema,
  composeVisualPreset,
  decodePresetCode,
  generateShadcnCss,
  PresetNameSchema,
  RadiusScaleSchema,
  decodeProjectUiConfig,
  encodePresetCode,
  generateCustomPresetCss,
  generatePresetCss,
  listVisualPresets,
  VISUAL_PRESETS
} from "../../src/presets/index.js"
import { runCli } from "../../src/presets/cli.js"
import { handleMcpLine, handleMcpRequest } from "../../src/presets/mcp.js"
import type { JsonRpcResponse } from "../../src/presets/mcp.js"
import {
  auditThemeContrast,
  themeContrastPairs
} from "../../src/theme/index.js"

const ROOT = resolve(import.meta.dirname, "../..")
const CLI_ENTRY = join(ROOT, "src/cli/index.ts")
// Each removed command starts a Bun process; 5 s is too short on a loaded machine.
const SUBPROCESS_TEST_TIMEOUT_MS = 30_000

const SHADCN_EFFECT_LINE = [
  "Components come from shadcn-effect (https://shadcn-effect.com). Run its init once, then add components:",
  "  bunx shadcn@latest init https://shadcn-effect.com/r/init.json",
  "  bunx shadcn@latest add @shadcn-effect/<name>"
].join("\n")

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

const ALL_CODES = PresetNameSchema.literals.flatMap((style) =>
  BaseColorSchema.literals.flatMap((base) =>
    AccentColorSchema.literals.flatMap((accent) =>
      RadiusScaleSchema.literals.map(
        (radius) => `v1-${style}-${base}-${accent}-${radius}`
      )
    )
  )
)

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

  it("keeps VISUAL_PRESETS and every style's theme CSS byte-identical", () => {
    // SHA-256 of each output. effect-visual imports VISUAL_PRESETS, so change
    // a hash only with a deliberate preset change.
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
      ),
      // One hash over every code's stylesheet, so a change to any accent,
      // base colour or radius shows up.
      "all 1,200 codes (eui)": sha256(
        ALL_CODES.map((code) => generateCustomPresetCss(code)).join("\n")
      ),
      "all 1,200 codes (shadcn)": sha256(
        ALL_CODES.map((code) => generateShadcnCss(code)).join("\n")
      )
    }
    expect(actual).toEqual({
      VISUAL_PRESETS:
        "b6e4a6c4b98591dc25367202f8cc674e98b6f9c897151be65c0a853cf56a9829",
      nova: "55259750df77bd98f0e7b57cb748ce610a32cebe6b19716adf575430435a9c01",
      vega: "a883a25c1c524c537bb1acbbc01cfeca79493d32b261440217dfacec8d5bb1b8",
      maia: "600bbbeec569c49f5ba380f83f65fe555631bcbac62a33867ea1044c9804f158",
      lyra: "d020f8415f84b12574efc0b7eda06b9a9479d38abecdda66f500e664cd8cf9b1",
      mira: "2a5b1bf65f7e0229d8453f18d8933a938ad202682649f5bc0c4c5894b10ef166",
      luma: "65bb27cb819aa47c87066555000ceda41494b020fc2f994c7365228a1e2709fd",
      rhea: "ed6e0b08e8259c9028d19f3ac55321fa982837a2765ca37b2c95c27f62604b5e",
      sera: "b78750b231acc73481a83b75db7d21b17311b8311abc1dff83d29513070cca13",
      "v1-rhea-stone-violet-lg":
        "797d45fabea33d28249f2cd4c1d3ec824caedcf784793b803556e454e9737fe5",
      "all 1,200 codes (eui)":
        "e438e63ebb2120480ff884551cfabbd3e2786f99ad98dcda0a431e6352fee8b0",
      "all 1,200 codes (shadcn)":
        "39f9da748984ad2a5449408a0b4baa5bcda2b9c612303fc97a1ea77bbe517394"
    })
    expect(ALL_CODES).toHaveLength(1200)
  })

  it("balances lines without the text-wrap shorthand, which would undo truncate and text-nowrap", () => {
    const stylesheet = readFileSync(join(ROOT, "styles/effect-ui.css"), "utf8")
    for (const css of [stylesheet, generatePresetCss("nova")]) {
      expect(css).toContain("text-wrap-style: balance;")
      expect(css).toContain("text-wrap-style: pretty;")
      expect(css).not.toContain("text-wrap:")
    }
  })
})

describe("effect-ui-extra theme CLI", () => {
  it("init in an empty folder writes exactly the theme CSS and effect-ui.json", () => {
    withTmp((dir) => {
      const res = runCli(["init", "--preset", "mira", "--dir", "app/ui"], dir)
      expect(res).toEqual({
        exitCode: 0,
        stdout:
          "Initialized effect-ui-extra (mira) -> app/ui/theme.css, effect-ui.json\n",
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
    })
  })

  it.each([
    [["init", "vega"], 'Unexpected argument "vega"'],
    [["init", "--preset"], "Missing value for --preset"],
    [["init", "--preset="], "Missing value for --preset"],
    [["init", "--presett", "vega"], 'Unknown option "--presett"'],
    [["init", "--preset", "vega", "--preset", "mira"], "Duplicate --preset"],
    [["init", "--dir", "--format", "shadcn"], "Missing value for --dir"],
    [["init", "--dir", ""], "Missing value for --dir"],
    [["init", "--style", "vega"], 'Unknown option "--style"'],
    [["info", "nova"], 'Unexpected argument "nova"'],
    [["preset", "list", "nova"], 'Unexpected argument "nova"'],
    [["preset", "apply", "neon"], 'Expected "vega" | "nova"'],
    [["preset", "apply", "v1-nova-slate-purple-md"], 'at ["accent"]'],
    [["preset", "apply", "nova", "extra"], 'Unexpected argument "extra"'],
    [
      ["preset", "apply", "--format", "shadcn"],
      "Usage: effect-ui-extra preset"
    ],
    [["preset", "encode", "vega"], 'Unexpected argument "vega"'],
    [["preset", "encode", "--style"], "Missing value for --style"],
    [["preset", "encode", "--preset", "vega"], 'Unknown option "--preset"'],
    [
      ["preset", "decode", "v1-nova-slate-blue-md", "extra"],
      'Unexpected argument "extra"'
    ]
  ])("rejects %j and leaves the folder empty", (argv, message) => {
    withTmp((dir) => {
      const res = runCli(argv, dir)
      expect({ exitCode: res.exitCode, stdout: res.stdout }).toEqual({
        exitCode: 1,
        stdout: ""
      })
      expect(res.stderr).toContain(message)
      expect(readdirSync(dir)).toEqual([])
    })
  })

  it.each([
    [["init", "--preset=vega", "--dir=app/ui"], "(vega) -> app/ui/theme.css"],
    [["preset", "apply", "--format", "shadcn", "nova"], '"nova" in shadcn'],
    [["preset", "apply", "V1-NOVA-slate-blue-md"], '"v1-nova-slate-blue-md"'],
    [["preset", "apply", " v1-nova-slate-blue-md "], '"v1-nova-slate-blue-md"'],
    [
      ["preset", "encode", "--style=vega", "--base", "slate", "--radius=lg"],
      "v1-vega-slate-default-lg\n"
    ]
  ])("accepts %j", (argv, printed) => {
    withTmp((dir) => {
      const res = runCli(argv, dir)
      expect({ exitCode: res.exitCode, stderr: res.stderr }).toEqual({
        exitCode: 0,
        stderr: ""
      })
      expect(res.stdout).toContain(printed)
    })
  })

  it("prints help that sends readers to shadcn-effect and lists only the kept commands", () => {
    const res = runCli(["--help"], tmpdir())
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toMatch(
      /^effect-ui-extra — audited theme presets, agent setup prompt and MCP server for effect\/ui\n/u
    )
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
    "the removed command %j exits 1, prints the usage and writes nothing",
    (argv) => {
      withTmp((dir) => {
        writeFileSync(join(dir, "registry.json"), '{"name":"acme","items":[]}')
        const proc = Bun.spawnSync(["bun", CLI_ENTRY, ...argv], { cwd: dir })
        expect(proc.exitCode).toBe(1)
        expect(proc.stdout.toString()).toBe("")
        const stderr = proc.stderr.toString()
        expect(stderr).toSatisfy((text: string) =>
          text.startsWith(`Unknown command: ${argv[0]}\n`)
        )
        expect(stderr).toContain(`\n${SHADCN_EFFECT_LINE}\n`)
        expect(stderr).toContain("\nCommands:\n")
        expect(listFiles(dir)).toEqual(["registry.json"])
      })
    },
    SUBPROCESS_TEST_TIMEOUT_MS
  )

  it.each(
    [
      ["init"],
      ["init", "--preset", "lyra"],
      ["info"],
      ["prompt"],
      ["preset"],
      ["preset", "apply"],
      ["preset", "apply", "nova"],
      ["preset", "encode"],
      ["preset", "decode"],
      ["mcp"]
    ].flatMap((argv) => [[[...argv, "--help"]], [[...argv, "-h"]]])
  )(
    "%j prints its usage, exits 0 and changes no file in an initialized app",
    (argv) => {
      withTmp((dir) => {
        expect(
          runCli(["preset", "apply", "v1-sera-slate-emerald-lg"], dir).exitCode
        ).toBe(0)
        const snapshot = () =>
          listFiles(dir).map((file) => [
            file,
            readFileSync(join(dir, file), "utf8")
          ])
        const before = snapshot()
        const proc = Bun.spawnSync(["bun", CLI_ENTRY, ...argv], {
          cwd: dir,
          stdin: "ignore"
        })
        expect({
          exitCode: proc.exitCode,
          stderr: proc.stderr.toString()
        }).toEqual({ exitCode: 0, stderr: "" })
        expect(proc.stdout.toString()).toSatisfy((text: string) =>
          text.startsWith(`Usage: effect-ui-extra ${argv[0]}`)
        )
        expect(snapshot()).toEqual(before)
      })
    },
    SUBPROCESS_TEST_TIMEOUT_MS
  )

  it("rejects unknown keys in effect-ui.json", () => {
    const base = {
      preset: "nova",
      dir: "src/ui",
      cssPath: "src/ui/theme.css"
    } as const
    expect(decodeProjectUiConfig(base)).toEqual(base)
    expect(() =>
      decodeProjectUiConfig({ ...base, unexpectedKey: true })
    ).toThrow()
    withTmp((dir) => {
      mkdirSync(join(dir, "src/ui"), { recursive: true })
      writeFileSync(
        join(dir, "effect-ui.json"),
        JSON.stringify({ ...base, unexpectedKey: true })
      )
      const res = runCli(["preset", "apply", "lyra"], dir)
      expect(res.exitCode).toBe(1)
      expect(res.stderr).toContain("unexpectedKey")
      expect(existsSync(join(dir, "src/ui/theme.css"))).toBe(false)
    })
  })

  it("reads an effect-ui.json written by the blueprint-era init, keeps its theme and drops the old keys on the next write", () => {
    withTmp((dir) => {
      // The shape the 0.5.x init wrote before #23 removed the blueprints.
      const old = {
        preset: "maia",
        presetCode: "v1-maia-stone-amber-lg",
        dir: "app/ui",
        cssPath: "app/ui/theme.css",
        iconPack: "lucide",
        installed: ["cn", "button"],
        registries: { "@acme": "./registry.json" }
      }
      writeFileSync(join(dir, "effect-ui.json"), JSON.stringify(old))
      expect(runCli(["info"], dir)).toEqual({
        exitCode: 0,
        stdout:
          "Preset: maia (v1-maia-stone-amber-lg)\nDirectory: app/ui (CSS: app/ui/theme.css)\n",
        stderr: ""
      })
      expect(
        runCli(["preset", "apply", "v1-maia-stone-amber-lg"], dir)
      ).toEqual({
        exitCode: 0,
        stdout: 'Applied preset "v1-maia-stone-amber-lg" -> app/ui/theme.css\n',
        stderr: ""
      })
      expect(readJson(join(dir, "effect-ui.json"))).toEqual({
        preset: "maia",
        presetCode: "v1-maia-stone-amber-lg",
        dir: "app/ui",
        cssPath: "app/ui/theme.css"
      })
    })
  })
})

describe("effect-ui-extra MCP server", () => {
  it("lists exactly the preset and audit tools with pinned schemas", () => {
    const res = handleMcpRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list"
    })
    expect(res).toEqual({
      jsonrpc: "2.0",
      id: 3,
      result: {
        tools: [
          {
            name: "list_presets",
            description:
              "List all 8 WCAG-audited OKLCH visual presets (vega, nova, maia, lyra, mira, luma, rhea, sera).",
            inputSchema: {
              type: "object",
              properties: {}
            }
          },
          {
            name: "compose_preset",
            description:
              "Compose a shareable v1 preset code combining style, baseColor, accent, and radius.",
            inputSchema: {
              type: "object",
              properties: {
                style: {
                  type: "string",
                  enum: [
                    "vega",
                    "nova",
                    "maia",
                    "lyra",
                    "mira",
                    "luma",
                    "rhea",
                    "sera"
                  ]
                },
                baseColor: {
                  type: "string",
                  enum: ["neutral", "slate", "zinc", "stone", "gray"]
                },
                accent: {
                  type: "string",
                  enum: [
                    "default",
                    "blue",
                    "emerald",
                    "amber",
                    "rose",
                    "violet"
                  ]
                },
                radius: {
                  type: "string",
                  enum: ["none", "sm", "md", "lg", "full"]
                }
              },
              required: ["style"]
            }
          },
          {
            name: "get_audit_checklist",
            description:
              "Return the accessibility, rendered markup, SSR purity, and WCAG contrast audit checklist for Effect UI.",
            inputSchema: {
              type: "object",
              properties: {}
            }
          }
        ]
      }
    })
  })

  it("returns whole, pinned responses for each tool", () => {
    const text = (payload: unknown) => ({
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }]
    })
    expect(callTool("list_presets")?.result).toEqual(
      text({
        presets: [
          ["nova", "comfortable", "0.5rem"],
          ["vega", "comfortable", "0.5rem"],
          ["maia", "spacious", "0.75rem"],
          ["lyra", "comfortable", "0.25rem"],
          ["mira", "compact", "0.375rem"],
          ["luma", "spacious", "0.75rem"],
          ["rhea", "comfortable", "0.625rem"],
          ["sera", "compact", "0.375rem"]
        ].map(([name, density, radiusMd]) => ({
          name,
          density,
          radiusMd,
          description:
            VISUAL_PRESETS[
              decodePresetCode(`v1-${name}-neutral-default-md`).style
            ].description
        }))
      })
    )
    expect(callTool("compose_preset")?.result).toEqual(
      text({
        code: "v1-nova-neutral-default-md",
        spec: {
          style: "nova",
          baseColor: "neutral",
          accent: "default",
          radius: "md"
        },
        applyCommand:
          "bunx effect-ui-extra preset apply v1-nova-neutral-default-md"
      })
    )
    expect(callTool("get_audit_checklist")?.result).toEqual(
      text({
        gates: [
          {
            id: "apg-pattern",
            module: "effect-ui-extra/a11y",
            check: "checkPattern(play, pattern) and checkDirection(...)"
          },
          {
            id: "accessible-names",
            module: "effect-ui-extra/a11y",
            check: "checkAccessibleNames(play)"
          },
          {
            id: "markup-integrity",
            module: "effect-ui-extra/a11y",
            check: "checkMarkup(html)"
          },
          {
            id: "ssr-purity",
            module: "effect-ui-extra/page",
            check: "checkServer(Component, props)"
          },
          {
            id: "wcag-contrast",
            module: "effect-ui-extra/theme",
            check: "auditThemeContrast(themeContrastPairs(tokens))"
          }
        ]
      })
    )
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
      applyCommand: "bunx effect-ui-extra preset apply v1-rhea-stone-violet-lg"
    })
    for (const [args, named] of [
      [{ style: "neon" }, "style"],
      [{ style: 5 }, "style"],
      [{ style: "vega", base: "slate" }, "base"]
    ] as const) {
      const res = callTool("compose_preset", args)
      expect(res?.result).toMatchObject({ isError: true })
      expect(readMcpText(res)).toContain(`at [\\"${named}\\"]`)
    }
    expect(
      handleMcpRequest({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "compose_preset", arguments: "vega" }
      })?.error?.code
    ).toBe(-32602)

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
      name: "effect-ui-extra",
      version: pkg.version
    })
    for (const method of [
      "notifications/initialized",
      "notifications/cancelled",
      "ping"
    ]) {
      expect(handleMcpRequest({ jsonrpc: "2.0", method })).toBeNull()
    }
    expect(
      handleMcpRequest({ jsonrpc: "2.0", id: null, method: "ping" })
    ).toEqual({
      jsonrpc: "2.0",
      id: null,
      result: {}
    })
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
    let compiledDir: string | undefined
    try {
      const repoDistCli = resolve(ROOT, "dist/cli/index.js")
      // Without dist/, compile inside the repo so the output resolves `effect`
      // from the repo's node_modules.
      if (!existsSync(repoDistCli)) {
        compiledDir = mkdtempSync(
          join(ROOT, "node_modules", ".effect-ui-compiled-")
        )
      }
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
        expect(parsed.result.serverInfo.name).toBe("effect-ui-extra")
        expect(parsed.result.serverInfo.version).toBe(pkg.version)
        expect(parsed.result.serverInfo.version).not.toBe("9.8.7")
      }
    } finally {
      try {
        rmSync(tmp, { recursive: true, force: true })
      } finally {
        if (compiledDir !== undefined) {
          rmSync(compiledDir, { recursive: true, force: true })
        }
      }
    }
    // Without dist/, the fallback compile alone takes about 6 s.
  }, 60_000)
})
