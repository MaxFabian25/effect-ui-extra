import {
  AccentColorSchema,
  BaseColorSchema,
  PresetNameSchema,
  RadiusScaleSchema
} from "../../src/presets/index.js"

export const ALL_CODES = PresetNameSchema.literals.flatMap((style) =>
  BaseColorSchema.literals.flatMap((base) =>
    AccentColorSchema.literals.flatMap((accent) =>
      RadiusScaleSchema.literals.map(
        (radius) => `v1-${style}-${base}-${accent}-${radius}`
      )
    )
  )
)
