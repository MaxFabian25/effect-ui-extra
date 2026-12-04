import { decodePresetCode, encodePresetCode } from "./presets.js"
import { decodePresetName, DEFAULT_UI_CONFIG } from "./schema.js"
import type { PresetName, PresetSpec } from "./schema.js"

const EFFECT_PEER_RANGE = "^4.2.0"

const REPO_URL = "https://github.com/MaxFabian25/effect-ui-extra.git"

// The bin has the package's name, so bunx resolves it to this package with or
// without a local install.
const CLI = "bunx effect-ui-extra"

const SHADCN_EFFECT_GUIDE =
  "https://github.com/shadcn-labs/shadcn-effect/blob/main/src/docs/installation.md"
const SHADCN_EFFECT_INIT = "https://shadcn-effect.com/r/init.json"

const PROMPT_USAGE =
  "Usage: effect-ui-extra prompt [style|v1-code] [--dir <path>]"

export const PROMPT_HELP = `${PROMPT_USAGE}

Prints setup instructions for a coding agent with the preset and theme
directory filled in. Pass a style (vega, nova, maia, lyra, mira, luma, rhea,
sera) or a code from \`effect-ui-extra preset encode\`, such as
v1-nova-slate-blue-md. Defaults match \`effect-ui-extra init\`: nova, src/ui.
`

export interface AgentPromptOptions {
  readonly preset?: string | undefined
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
      `Invalid preset "${raw}". Pass a style (vega, nova, maia, lyra, mira, luma, rhea, sera) or a code from \`effect-ui-extra preset encode\`, such as v1-nova-slate-blue-md.\n${errorDetail(err)}`
    )
  }
}

const VALUE_FLAGS = ["--dir"] as const
type ValueFlag = (typeof VALUE_FLAGS)[number]
const isValueFlag = (arg: string): arg is ValueFlag =>
  VALUE_FLAGS.some((flag) => flag === arg)

const ENCODE_FLAGS = new Set(["--style", "--base", "--accent", "--radius"])

const rejectOption = (arg: string): never => {
  const name = arg.split("=")[0] ?? arg
  const hint = isValueFlag(name)
    ? `Write ${name} <value> with a space instead of "=".`
    : ENCODE_FLAGS.has(name)
      ? `prompt takes a preset code instead. Build one with \`effect-ui-extra preset encode ${name} ...\` and pass the code.`
      : PROMPT_USAGE
  throw new Error(`Unknown option "${arg}" for effect-ui-extra prompt. ${hint}`)
}

/**
 * Parses `effect-ui-extra prompt` arguments strictly: one optional preset, and
 * `--dir` at most once with a value. Anything else throws a message naming
 * the input.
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
  return { kind: "prompt", preset, dir: values.get("--dir") }
}

// `=` stays out of the safe set: zsh expands a leading `=word` to a command path.
const shellQuote = (value: string): string =>
  /^[\w./@%+:,-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`

/**
 * Formats a prompt a coding agent can follow to install effect-ui-extra in an
 * app with the chosen preset (style name or `v1-...` code) and theme
 * directory, and to take its components from shadcn-effect. Throws when the
 * preset is neither a style nor a valid code, or when the directory is empty.
 */
export const formatAgentPrompt = (options?: AgentPromptOptions): string => {
  const choice = decodePresetChoice(options?.preset ?? DEFAULT_UI_CONFIG.preset)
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
    `   ${CLI} init --preset ${style} --dir ${shellQuote(dir)}`,
    ...(choice.kind === "code" ? [`   ${CLI} preset apply ${choice.code}`] : [])
  ]

  return [
    `Set up effect-ui-extra in my application with ${presetLabel}.`,
    "",
    "effect-ui-extra is a companion toolkit for effect/ui on Bun and Effect 4: accessibility checks, page helpers, headless widgets, motion and 8 contrast-audited theme presets. Its effect-ui-extra CLI writes the theme. Components come from shadcn-effect, a port of shadcn/ui onto effect/ui/kit.",
    "",
    "1. Install the package pinned to the current commit on main, with Effect 4 as its peer:",
    `   git ls-remote ${REPO_URL} refs/heads/main`,
    `   bun add effect@${EFFECT_PEER_RANGE} github:MaxFabian25/effect-ui-extra#<sha from the line above>`,
    "2. Read node_modules/effect-ui-extra/AGENTS.md and node_modules/effect-ui-extra/llms.txt before writing code. They list the subpath exports and the audit gates.",
    `3. Write the theme into \`${dir}\`:`,
    ...themeCommands,
    `4. The app needs Tailwind CSS v4. Import \`${dir}/theme.css\` from the stylesheet that imports Tailwind, after its @import "tailwindcss" line. The theme follows :root[data-color-scheme="light"|"dark"], so for server rendering inline preferencesScript() from effect-ui-extra/page in <head>.`,
    `5. Add components from shadcn-effect. Follow its installation guide (${SHADCN_EFFECT_GUIDE}), which runs \`bunx shadcn@latest init ${SHADCN_EFFECT_INIT}\`. Then add each component with \`bunx shadcn@latest add @shadcn-effect/<name>\`.`,
    `6. Rewrite \`${dir}/theme.css\` in shadcn's variable names, so shadcn-effect's components take the audited preset instead of the colors its init writes. Its selectors outrank the ones shadcn's init writes, and later \`preset apply\` runs keep this format:`,
    `   ${CLI} preset apply ${choice.kind === "code" ? choice.code : style} --format shadcn`,
    `7. If you support MCP, register \`${CLI} mcp\` as a stdio server so you can list and compose presets and read the audit checklist as tools.`,
    "",
    `Import effect-ui-extra by subpath (effect-ui-extra/widgets, effect-ui-extra/page, effect-ui-extra/a11y, effect-ui-extra/presets) instead of the root entry. Change the preset later with \`${CLI} preset apply <style|code>\` instead of editing \`${dir}/theme.css\` by hand. Finish by running \`${CLI} info\` and the audit gates from AGENTS.md under bun test.`
  ].join("\n")
}
