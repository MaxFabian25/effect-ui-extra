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

export {
  type CliResult,
  CONFIG_FILENAME,
  type InitResult,
  type ProjectInfoSummary,
  readProjectUiConfig,
  runCli,
  runInfo,
  runInit,
  runPreset,
  writeProjectUiConfig
} from "./cli.js"

export { formatAgentPrompt } from "./prompt.js"

export {
  handleMcpLine,
  handleMcpRequest,
  type JsonRpcRequest,
  type JsonRpcResponse,
  MCP_PROTOCOL_VERSION,
  MCP_TOOL_DEFINITIONS,
  type McpToolDefinition,
  runMcpServer
} from "./mcp.js"
