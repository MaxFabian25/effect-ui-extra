import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import * as Schema from "effect/Schema"
import {
  decodePresetCode,
  encodePresetCode,
  generateCustomPresetCss,
  generatePresetCss,
  isPresetCode,
  listVisualPresets
} from "./presets.js"
import { formatAgentPrompt, parsePromptArgs, PROMPT_HELP } from "./prompt.js"
import {
  AccentColorSchema,
  BaseColorSchema,
  decodePresetName,
  decodePresetSpec,
  decodeProjectUiConfig,
  DEFAULT_UI_CONFIG,
  encodeProjectUiConfig,
  PresetNameSchema,
  RadiusScaleSchema,
  ThemeFormatSchema
} from "./schema.js"
import type { PresetName, ProjectUiConfig, ThemeFormat } from "./schema.js"
import { generateShadcnCss } from "./shadcn.js"

export const CONFIG_FILENAME = "effect-ui.json"

/**
 * Keys the blueprint-era `init` wrote (before #23). They configured removed
 * features, so reading skips them and the next write drops them.
 */
const LEGACY_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "iconPack",
  "installed",
  "registries"
])

const decodeJsonUnknown = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
  { onExcessProperty: "error" }
)

export const readProjectUiConfig = (cwd: string): ProjectUiConfig => {
  const configPath = resolve(cwd, CONFIG_FILENAME)
  if (!existsSync(configPath)) return DEFAULT_UI_CONFIG
  const raw: unknown = decodeJsonUnknown(readFileSync(configPath, "utf8"))
  return decodeProjectUiConfig(
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? Object.fromEntries(
          Object.entries(raw).filter(([key]) => !LEGACY_CONFIG_KEYS.has(key))
        )
      : raw
  )
}

export const writeProjectUiConfig = (
  cwd: string,
  config: ProjectUiConfig
): void => {
  const configPath = resolve(cwd, CONFIG_FILENAME)
  writeFileSync(
    configPath,
    `${JSON.stringify(encodeProjectUiConfig(config), null, 2)}\n`,
    "utf8"
  )
}

export interface InitResult {
  readonly configPath: string
  readonly cssPath: string
  readonly preset: PresetName
  readonly writtenFiles: ReadonlyArray<string>
}

/** Only `shadcn` is recorded, so a default config file stays as it was. */
const formatField = (format: ThemeFormat): { readonly format?: ThemeFormat } =>
  format === "shadcn" ? { format } : {}

/** Writes the preset's theme CSS and `effect-ui.json`, and nothing else. */
export const runInit = (
  cwd: string,
  options?: {
    readonly preset?: PresetName | undefined
    readonly dir?: string | undefined
    readonly cssPath?: string | undefined
    readonly format?: ThemeFormat | undefined
  }
): InitResult => {
  const preset = options?.preset ?? DEFAULT_UI_CONFIG.preset
  const dir = options?.dir ?? DEFAULT_UI_CONFIG.dir
  const cssPath = options?.cssPath ?? `${dir}/theme.css`
  const format = options?.format ?? "eui"

  const absCss = resolve(cwd, cssPath)
  mkdirSync(dirname(absCss), { recursive: true })
  writeFileSync(
    absCss,
    format === "shadcn" ? generateShadcnCss(preset) : generatePresetCss(preset),
    "utf8"
  )
  writeProjectUiConfig(cwd, { preset, dir, cssPath, ...formatField(format) })

  return {
    configPath: CONFIG_FILENAME,
    cssPath,
    preset,
    writtenFiles: [cssPath, CONFIG_FILENAME]
  }
}

export interface ProjectInfoSummary {
  readonly preset: PresetName
  readonly presetCode?: string | undefined
  readonly dir: string
  readonly cssPath: string
}

export const runInfo = (cwd: string): ProjectInfoSummary => {
  const config = readProjectUiConfig(cwd)
  return {
    preset: config.preset,
    ...(config.presetCode !== undefined
      ? { presetCode: config.presetCode }
      : {}),
    dir: config.dir,
    cssPath: config.cssPath
  }
}

/**
 * Rewrites the theme CSS for a style or `v1-...` code. The format defaults to
 * the one `effect-ui.json` records, so a shadcn app stays in shadcn's names.
 */
export const runPreset = (
  cwd: string,
  presetNameOrCode: string,
  options?: { readonly format?: ThemeFormat | undefined }
): {
  readonly preset: PresetName
  readonly cssPath: string
  readonly presetCode?: string | undefined
  readonly format: ThemeFormat
} => {
  const {
    presetCode: _dropCode,
    format: configFormat,
    ...config
  } = readProjectUiConfig(cwd)
  const format = options?.format ?? configFormat ?? "eui"
  const spec = isPresetCode(presetNameOrCode)
    ? decodePresetCode(presetNameOrCode)
    : undefined
  const preset = spec?.style ?? decodePresetName(presetNameOrCode)
  const presetCode = spec && encodePresetCode(spec)
  const css =
    format === "shadcn"
      ? generateShadcnCss(presetCode ?? preset)
      : spec === undefined
        ? generatePresetCss(preset)
        : generateCustomPresetCss(spec)

  const absCss = resolve(cwd, config.cssPath)
  mkdirSync(dirname(absCss), { recursive: true })
  writeFileSync(absCss, css, "utf8")
  writeProjectUiConfig(cwd, {
    ...config,
    preset,
    ...(presetCode === undefined ? {} : { presetCode }),
    ...formatField(format)
  })
  return { preset, presetCode, cssPath: config.cssPath, format }
}

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const oneOf = (names: ReadonlyArray<string>): string =>
  names.map((name) => `"${name}"`).join(" | ")

/** What each flag's value may be, for the error messages. */
const FLAG_VALUES = {
  "--preset": oneOf(PresetNameSchema.literals),
  "--dir": "a folder such as src/ui",
  "--format": oneOf(ThemeFormatSchema.literals),
  "--style": oneOf(PresetNameSchema.literals),
  "--base": oneOf(BaseColorSchema.literals),
  "--accent": oneOf(AccentColorSchema.literals),
  "--radius": oneOf(RadiusScaleSchema.literals)
} as const

/**
 * Reads the listed flags, as `--flag value` or `--flag=value`, and up to
 * `maxPositionals` other arguments. Anything else throws a message naming it.
 */
const parseArgs = <F extends keyof typeof FLAG_VALUES>(
  command: keyof typeof COMMAND_USAGE,
  args: ReadonlyArray<string>,
  flags: ReadonlyArray<F>,
  maxPositionals = 0
): {
  readonly positionals: ReadonlyArray<string>
  readonly values: ReadonlyMap<F, string>
} => {
  const usage = `Usage: effect-ui-extra ${COMMAND_USAGE[command]}`
  const positionals: Array<string> = []
  const values = new Map<F, string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ""
    if (!arg.startsWith("-")) {
      if (positionals.length === maxPositionals) {
        throw new Error(`Unexpected argument "${arg}". ${usage}`)
      }
      positionals.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    const name = eq === -1 ? arg : arg.slice(0, eq)
    const flag = flags.find((f) => f === name)
    if (flag === undefined) {
      throw new Error(`Unknown option "${name}". ${usage}`)
    }
    if (values.has(flag)) {
      throw new Error(
        `Duplicate ${flag} flag. Expected one ${flag} value: ${FLAG_VALUES[flag]}.`
      )
    }
    const value = eq === -1 ? args[++i] : arg.slice(eq + 1)
    if (
      value === undefined ||
      value.trim() === "" ||
      (eq === -1 && value.startsWith("--"))
    ) {
      throw new Error(
        `Missing value for ${flag}. Expected ${FLAG_VALUES[flag]}.`
      )
    }
    values.set(flag, value)
  }
  return { positionals, values }
}

/** Keyed by flag, so that an error for a wrong value names the flag. */
const decodeThemeFlags = Schema.decodeUnknownSync(
  Schema.Struct({
    "--preset": Schema.optional(PresetNameSchema),
    "--dir": Schema.optional(Schema.String),
    "--format": Schema.optional(ThemeFormatSchema)
  }),
  { onExcessProperty: "error" }
)

const COMMAND_USAGE = {
  init: "init [--preset nova|vega|maia|lyra|mira|luma|rhea|sera] [--dir src/ui] [--format eui|shadcn]",
  info: "info",
  prompt: "prompt [style|v1-code] [--dir src/ui] [--help]",
  preset:
    "preset list | apply <style|v1-code> [--format eui|shadcn] | encode --style <name> [--base ...] [--accent ...] [--radius ...] | decode <code>",
  mcp: "mcp"
} as const

const isCommand = (cmd: string): cmd is keyof typeof COMMAND_USAGE =>
  Object.hasOwn(COMMAND_USAGE, cmd)

const HELP_TEXT = `effect-ui-extra — audited theme presets, agent setup prompt and MCP server for effect/ui

Components come from shadcn-effect (https://shadcn-effect.com). Run its init once, then add components:
  bunx shadcn@latest init https://shadcn-effect.com/r/init.json
  bunx shadcn@latest add @shadcn-effect/<name>

Commands:
${Object.values(COMMAND_USAGE)
  .map((usage) => `  ${usage}`)
  .join("\n")}
`

const isHelpFlag = (arg: string): boolean => arg === "--help" || arg === "-h"

export const runCli = (argv: ReadonlyArray<string>, cwd: string): CliResult => {
  const [cmd, ...rest] = argv
  if (cmd === undefined || cmd === "help" || isHelpFlag(cmd)) {
    return { exitCode: 0, stdout: HELP_TEXT, stderr: "" }
  }
  // `<command> --help` prints that command's usage and writes nothing.
  // prompt prints its own longer help below.
  if (cmd !== "prompt" && rest.some(isHelpFlag) && isCommand(cmd)) {
    return {
      exitCode: 0,
      stdout: `Usage: effect-ui-extra ${COMMAND_USAGE[cmd]}\n`,
      stderr: ""
    }
  }

  try {
    switch (cmd) {
      case "init": {
        const { values } = parseArgs("init", rest, [
          "--preset",
          "--dir",
          "--format"
        ])
        const flags = decodeThemeFlags(Object.fromEntries(values))
        const res = runInit(cwd, {
          preset: flags["--preset"],
          dir: flags["--dir"],
          format: flags["--format"]
        })
        return {
          exitCode: 0,
          stdout: `Initialized effect-ui-extra (${res.preset}) -> ${res.writtenFiles.join(", ")}\n`,
          stderr: ""
        }
      }
      case "info": {
        parseArgs("info", rest, [])
        const info = runInfo(cwd)
        return {
          exitCode: 0,
          stdout:
            [
              `Preset: ${info.preset}${info.presetCode !== undefined ? ` (${info.presetCode})` : ""}`,
              `Directory: ${info.dir} (CSS: ${info.cssPath})`
            ].join("\n") + "\n",
          stderr: ""
        }
      }
      case "prompt": {
        const parsed = parsePromptArgs(rest)
        return {
          exitCode: 0,
          stdout:
            parsed.kind === "help"
              ? PROMPT_HELP
              : `${formatAgentPrompt(parsed)}\n`,
          stderr: ""
        }
      }
      case "preset": {
        const [sub, ...args] = rest
        if (sub === "list" || sub === undefined) {
          parseArgs("preset", args, [])
          const lines = listVisualPresets().map(
            (p) =>
              `${p.name.padEnd(8)} (${p.density.padEnd(11)}) ${p.description}`
          )
          return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" }
        }
        if (sub === "apply") {
          const { positionals, values } = parseArgs(
            "preset",
            args,
            ["--format"],
            1
          )
          const [target] = positionals
          if (target !== undefined) {
            const res = runPreset(cwd, target, {
              format: decodeThemeFlags(Object.fromEntries(values))["--format"]
            })
            return {
              exitCode: 0,
              stdout: `Applied preset "${res.presetCode ?? res.preset}"${res.format === "shadcn" ? " in shadcn variables" : ""} -> ${res.cssPath}\n`,
              stderr: ""
            }
          }
        }
        if (sub === "encode") {
          const { values } = parseArgs("preset", args, [
            "--style",
            "--base",
            "--accent",
            "--radius"
          ])
          const spec = decodePresetSpec({
            style: values.get("--style") ?? "nova",
            baseColor: values.get("--base") ?? "neutral",
            accent: values.get("--accent") ?? "default",
            radius: values.get("--radius") ?? "md"
          })
          return {
            exitCode: 0,
            stdout: `${encodePresetCode(spec)}\n`,
            stderr: ""
          }
        }
        if (sub === "decode") {
          const [code] = parseArgs("preset", args, [], 1).positionals
          if (code !== undefined) {
            return {
              exitCode: 0,
              stdout: `${JSON.stringify(decodePresetCode(code))}\n`,
              stderr: ""
            }
          }
        }
        return {
          exitCode: 1,
          stdout: "",
          stderr:
            "Usage: effect-ui-extra preset list | apply <style|code> [--format eui|shadcn] | encode | decode <code>\n"
        }
      }
      case "mcp": {
        return {
          exitCode: 0,
          stdout:
            "Run `effect-ui-extra mcp` via the CLI entrypoint to serve JSON-RPC 2.0 over stdio.\n",
          stderr: ""
        }
      }
      default:
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Unknown command: ${cmd}\n${HELP_TEXT}`
        }
    }
  } catch (err) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${err instanceof Error ? err.message : String(err)}\n`
    }
  }
}
