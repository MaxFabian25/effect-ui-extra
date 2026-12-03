import { decodePresetCode, encodePresetCode } from "./presets.js"
import { decodePresetName, DEFAULT_UI_CONFIG } from "./schema.js"
import type { IconPack, PresetName, PresetSpec } from "./schema.js"

const EFFECT_PEER_RANGE = "^4.2.0"

const REPO_URL = "https://github.com/MaxFabian25/effect-ui-extra.git"

type PresetChoice =
  | { readonly kind: "style"; readonly style: PresetName }
  | { readonly kind: "code"; readonly code: string; readonly spec: PresetSpec }

const decodePresetChoice = (raw: string): PresetChoice => {
  try {
    if (raw.trim().toLowerCase().startsWith("v1-")) {
      const spec = decodePresetCode(raw)
      return { kind: "code", code: encodePresetCode(spec), spec }
    }
    return { kind: "style", style: decodePresetName(raw) }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new Error(
      `Invalid preset "${raw}". Pass a style (vega, nova, maia, lyra, mira, luma, rhea, sera) or a code from \`effect-ui preset encode\`, such as v1-nova-slate-blue-md.\n${detail}`
    )
  }
}

/**
 * Formats a prompt a coding agent can follow to install effect-ui-extra in an
 * app with the chosen preset (style name or `v1-...` code), icon pack and UI
 * directory. Throws when the preset is neither a style nor a valid code.
 */
export const formatAgentPrompt = (options?: {
  readonly preset?: string | undefined
  readonly iconPack?: IconPack | undefined
  readonly dir?: string | undefined
}): string => {
  const choice = decodePresetChoice(options?.preset ?? DEFAULT_UI_CONFIG.preset)
  const iconPack = options?.iconPack ?? DEFAULT_UI_CONFIG.iconPack
  const dir = options?.dir ?? DEFAULT_UI_CONFIG.dir
  const style = choice.kind === "code" ? choice.spec.style : choice.style
  const presetLabel =
    choice.kind === "code"
      ? `the preset ${choice.code} (style ${style}, base color ${choice.spec.baseColor}, accent ${choice.spec.accent}, radius ${choice.spec.radius})`
      : `the ${style} style`
  const themeCommands = [
    `   bunx effect-ui init --preset ${style} --icon-pack ${iconPack} --dir ${dir}`,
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
    `3. Write the theme, icon module and cn helper into ${dir}:`,
    ...themeCommands,
    `4. The app needs Tailwind CSS v4. Import ${dir}/theme.css from the stylesheet that imports Tailwind, after its @import "tailwindcss" line. The theme follows :root[data-color-scheme="light"|"dark"], so for server rendering inline preferencesScript() from effect-ui-extra/page in <head>.`,
    "5. Add components by name. Find them with `bunx effect-ui list` or `bunx effect-ui search <term>`, read `bunx effect-ui docs <name>` for exports and package dependencies, then run `bunx effect-ui add <name>` and `bun add` the package dependencies that docs listed.",
    "6. If you support MCP, register `bunx effect-ui mcp` as a stdio server so you can list, search and view registry items as tools.",
    "",
    `Import effect-ui-extra by subpath (effect-ui-extra/widgets, effect-ui-extra/page, effect-ui-extra/a11y) instead of the root entry. Change the preset later with \`bunx effect-ui preset apply <style|code>\` instead of editing ${dir}/theme.css by hand. Finish by running \`bunx effect-ui info\` and the audit gates from AGENTS.md under bun test.`
  ].join("\n")
}
