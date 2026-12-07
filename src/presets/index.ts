export {
  type AccentColor,
  AccentColorSchema,
  type BaseColor,
  BaseColorSchema,
  decodePresetName,
  decodePresetSpec,
  decodeProjectUiConfig,
  DEFAULT_UI_CONFIG,
  encodeProjectUiConfig,
  type PresetName,
  PresetNameSchema,
  type PresetSpec,
  PresetSpecSchema,
  type ProjectUiConfig,
  ProjectUiConfigSchema,
  type RadiusScale,
  RadiusScaleSchema,
  type ThemeFormat,
  ThemeFormatSchema
} from "./schema.js"

export {
  generateShadcnCss,
  SHADCN_COLOR_VARIABLES,
  type ShadcnColors,
  type ShadcnColorVariable,
  shadcnContrastPairs,
  type ShadcnTheme,
  shadcnTheme
} from "./shadcn.js"

export {
  composeVisualPreset,
  decodePresetCode,
  encodePresetCode,
  generateCustomPresetCss,
  generatePresetCss,
  getVisualPreset,
  listVisualPresets,
  VISUAL_PRESETS,
  type VisualPreset
} from "./presets.js"

// The CLI (./cli.js) and MCP server (./mcp.js) are reached through the
// `effect-ui-extra` bin, not this subpath.
export { formatAgentPrompt } from "./prompt.js"
