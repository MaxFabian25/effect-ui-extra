import { decodePresetCode, encodePresetCode } from "./presets.js"
import {
  decodeIconPack,
  decodePresetName,
  DEFAULT_UI_CONFIG
} from "./schema.js"
import type { IconPack, PresetName, PresetSpec } from "./schema.js"

const EFFECT_PEER_RANGE = "^4.2.0"

const REPO_URL = "https://github.com/MaxFabian25/effect-ui-extra.git"

const PROMPT_USAGE =
  "Usage: effect-ui prompt [style|v1-code] [--icon-pack inline-svg|lucide|tabler] [--dir <path>]"

export const PROMPT_HELP = `${PROMPT_USAGE}

Prints setup instructions for a coding agent with the preset, icon pack and UI
directory filled in. Pass a style (vega, nova, maia, lyra, mira, luma, rhea,
sera) or a code from \`effect-ui preset encode\`, such as v1-nova-slate-blue-md.
Defaults match \`effect-ui init\`: nova, inline-svg, src/ui.
`

export interface AgentPromptOptions {
  readonly preset?: string | undefined
  readonly iconPack?: IconPack | undefined
  readonly dir?: string | undefined
}

type PresetChoice =
  | { readonly kind: "style"; readonly style: PresetName }
  | { readonly kind: "code"; readonly code: string; readonly spec: PresetSpec }

const errorDetail = (err: unknown): string =>
  err instanceof Error ? err.message : String(err)

const decodePresetChoice = (raw: string): PresetChoice => {
  try {
    if (raw.trim().toLowerCase().startsWith("v1-")) {
      const spec = decodePresetCode(raw)
      return { kind: "code", code: encodePresetCode(spec), spec }
    }
    return { kind: "style", style: decodePresetName(raw) }
  } catch (err) {
    throw new Error(
      `Invalid preset "${raw}". Pass a style (vega, nova, maia, lyra, mira, luma, rhea, sera) or a code from \`effect-ui preset encode\`, such as v1-nova-slate-blue-md.\n${errorDetail(err)}`
    )
  }
}

const VALUE_FLAGS = ["--icon-pack", "--dir"] as const
type ValueFlag = (typeof VALUE_FLAGS)[number]
const isValueFlag = (arg: string): arg is ValueFlag =>
  VALUE_FLAGS.some((flag) => flag === arg)

const ENCODE_FLAGS = new Set(["--style", "--base", "--accent", "--radius"])

const rejectOption = (arg: string): never => {
  const name = arg.split("=")[0] ?? arg
  const hint = isValueFlag(name)
    ? `Write ${name} <value> with a space instead of "=".`
    : ENCODE_FLAGS.has(name)
      ? `prompt takes a preset code instead. Build one with \`effect-ui preset encode ${name} ...\` and pass the code.`
      : PROMPT_USAGE
  throw new Error(`Unknown option "${arg}" for effect-ui prompt. ${hint}`)
}

/**
 * Parses `effect-ui prompt` arguments strictly: one optional preset, and
 * `--icon-pack` / `--dir` each at most once with a value. Anything else throws
 * a message naming the input.
 */
export const parsePromptArgs = (
  args: ReadonlyArray<string>
):
  | { readonly kind: "help" }
  | ({ readonly kind: "prompt" } & AgentPromptOptions) => {
  if (args.some((a) => a === "--help" || a === "-h")) return { kind: "help" }
  let preset: string | undefined
  const values = new Map<ValueFlag, string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ""
    if (isValueFlag(arg)) {
      const value = args[i + 1]
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}. ${PROMPT_USAGE}`)
      }
      if (values.has(arg)) throw new Error(`${arg} was given twice.`)
      values.set(arg, value)
      i++
    } else if (arg.startsWith("-")) {
      rejectOption(arg)
    } else if (preset === undefined) {
      preset = arg
    } else {
      throw new Error(
        `Unexpected argument "${arg}". prompt takes one preset, and "${preset}" was already given.`
      )
    }
  }
  const iconPackRaw = values.get("--icon-pack")
  let iconPack: IconPack | undefined
  if (iconPackRaw !== undefined) {
    try {
      iconPack = decodeIconPack(iconPackRaw)
    } catch (err) {
      throw new Error(
        `Invalid icon pack "${iconPackRaw}". Pass inline-svg, lucide or tabler.\n${errorDetail(err)}`
      )
    }
  }
  return { kind: "prompt", preset, iconPack, dir: values.get("--dir") }
}

const shellQuote = (value: string): string =>
  /^[\w./@%+=:,-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`

/**
 * Formats a prompt a coding agent can follow to install effect-ui-extra in an
 * app with the chosen preset (style name or `v1-...` code), icon pack and UI
 * directory. Throws when the preset is neither a style nor a valid code, or
 * when the directory is empty.
 */
export const formatAgentPrompt = (options?: AgentPromptOptions): string => {
  const choice = decodePresetChoice(options?.preset ?? DEFAULT_UI_CONFIG.preset)
  const iconPack = options?.iconPack ?? DEFAULT_UI_CONFIG.iconPack
  const dir = options?.dir ?? DEFAULT_UI_CONFIG.dir
  if (dir.trim().length === 0) {
    throw new Error(
      `Invalid --dir "${dir}". Pass a non-empty path such as src/ui.`
    )
  }
  const style = choice.kind === "code" ? choice.spec.style : choice.style
  const presetLabel =
    choice.kind === "code"
      ? `the preset ${choice.code} (style ${style}, base color ${choice.spec.baseColor}, accent ${choice.spec.accent}, radius ${choice.spec.radius})`
      : `the ${style} style`
  const themeCommands = [
    `   bunx effect-ui init --preset ${style} --icon-pack ${iconPack} --dir ${shellQuote(dir)}`,
    ...(choice.kind === "code"
      ? [`   bunx effect-ui preset apply ${choice.code}`]
      : [])
  ]

  return [
    `Set up effect-ui-extra in my application with ${presetLabel} and the ${iconPack} icon pack.`,
    "",
    "effect-ui-extra is a companion toolkit for effect/ui on Bun and Effect 4. Its effect-ui CLI copies styled Tailwind CSS v4 components into the app, so the app owns their source.",
    "",
    "1. Install the package pinned to the current commit on main, with Effect 4 as its peer:",
    `   git ls-remote ${REPO_URL} refs/heads/main`,
    `   bun add effect@${EFFECT_PEER_RANGE} github:MaxFabian25/effect-ui-extra#<sha from the line above>`,
    "2. Read node_modules/effect-ui-extra/AGENTS.md and node_modules/effect-ui-extra/llms.txt before writing code. They list the subpath exports and the audit gates.",
    `3. Write the theme, icon module and cn helper into \`${dir}\`:`,
    ...themeCommands,
    `4. The app needs Tailwind CSS v4. Import \`${dir}/theme.css\` from the stylesheet that imports Tailwind, after its @import "tailwindcss" line. The theme follows :root[data-color-scheme="light"|"dark"], so for server rendering inline preferencesScript() from effect-ui-extra/page in <head>.`,
    "5. Add components by name. Find them with `bunx effect-ui list` or `bunx effect-ui search <term>`, read `bunx effect-ui docs <name>` for exports and package dependencies, then run `bunx effect-ui add <name>` and `bun add` the package dependencies that docs listed.",
    "6. If you support MCP, register `bunx effect-ui mcp` as a stdio server so you can list, search and view registry items as tools.",
    "",
    `Import effect-ui-extra by subpath (effect-ui-extra/widgets, effect-ui-extra/page, effect-ui-extra/a11y) instead of the root entry. Change the preset later with \`bunx effect-ui preset apply <style|code>\` instead of editing \`${dir}/theme.css\` by hand. Finish by running \`bunx effect-ui info\` and the audit gates from AGENTS.md under bun test.`
  ].join("\n")
}
