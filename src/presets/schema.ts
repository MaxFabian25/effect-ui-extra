import * as Schema from "effect/Schema"

export const PresetNameSchema = Schema.Literals([
  "vega",
  "nova",
  "maia",
  "lyra",
  "mira",
  "luma",
  "rhea",
  "sera"
])
export type PresetName = typeof PresetNameSchema.Type

export const BaseColorSchema = Schema.Literals([
  "neutral",
  "slate",
  "zinc",
  "stone",
  "gray"
])
export type BaseColor = typeof BaseColorSchema.Type

export const AccentColorSchema = Schema.Literals([
  "default",
  "blue",
  "emerald",
  "amber",
  "rose",
  "violet"
])
export type AccentColor = typeof AccentColorSchema.Type

export const RadiusScaleSchema = Schema.Literals([
  "none",
  "sm",
  "md",
  "lg",
  "full"
])
export type RadiusScale = typeof RadiusScaleSchema.Type

export const PresetSpecSchema = Schema.Struct({
  style: PresetNameSchema,
  baseColor: BaseColorSchema,
  accent: AccentColorSchema,
  radius: RadiusScaleSchema
})
export type PresetSpec = typeof PresetSpecSchema.Type

/** `eui` writes `--eui-*` tokens and a Tailwind v4 theme; `shadcn` writes shadcn's variable names. */
export const ThemeFormatSchema = Schema.Literals(["eui", "shadcn"])
export type ThemeFormat = typeof ThemeFormatSchema.Type

export const ProjectUiConfigSchema = Schema.Struct({
  preset: PresetNameSchema,
  dir: Schema.String,
  cssPath: Schema.String,
  presetCode: Schema.optional(Schema.String),
  format: Schema.optional(ThemeFormatSchema)
})
export type ProjectUiConfig = typeof ProjectUiConfigSchema.Type

export const DEFAULT_UI_CONFIG: ProjectUiConfig = {
  preset: "nova",
  dir: "src/ui",
  cssPath: "src/ui/theme.css"
}

export const decodeProjectUiConfig = Schema.decodeUnknownSync(
  ProjectUiConfigSchema,
  { onExcessProperty: "error" }
)
export const encodeProjectUiConfig = Schema.encodeSync(ProjectUiConfigSchema)
const strict = { onExcessProperty: "error" } as const
export const decodeJsonUnknown = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
  strict
)
export const decodePresetName = Schema.decodeUnknownSync(
  PresetNameSchema,
  strict
)
export const decodePresetSpec = Schema.decodeUnknownSync(
  PresetSpecSchema,
  strict
)
