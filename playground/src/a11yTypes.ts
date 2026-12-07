import { Context, Effect, Schema } from "effect"

export const A11yCheckKindSchema = Schema.Literals(["apg", "names", "markup"])
export type A11yCheckKind = typeof A11yCheckKindSchema.Type

export const A11yViolationItemSchema = Schema.Struct({
  check: A11yCheckKindSchema,
  rule: Schema.String,
  message: Schema.String
})
export type A11yViolationItem = typeof A11yViolationItemSchema.Type

export const ComponentA11yResultSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  pattern: Schema.NullOr(Schema.String),
  apgNote: Schema.NullOr(Schema.String),
  apgCount: Schema.Finite,
  namesCount: Schema.Finite,
  markupCount: Schema.Finite,
  violations: Schema.Array(A11yViolationItemSchema)
})
export type ComponentA11yResult = typeof ComponentA11yResultSchema.Type

export const A11yReportSchema = Schema.Struct({
  results: Schema.Array(ComponentA11yResultSchema),
  totalViolations: Schema.Finite,
  durationMs: Schema.Finite
})
export type A11yReport = typeof A11yReportSchema.Type

export const A11yIdleSchema = Schema.TaggedStruct("Idle", {})
export const A11yRunningSchema = Schema.TaggedStruct("Running", {
  previous: Schema.NullOr(A11yReportSchema)
})
export const A11yPassedSchema = Schema.TaggedStruct("Passed", {
  report: A11yReportSchema
})
export const A11yFailedSchema = Schema.TaggedStruct("Failed", {
  report: A11yReportSchema
})
export const A11yErrorSchema = Schema.TaggedStruct("Error", {
  message: Schema.String
})

export const A11yPanelStateSchema = Schema.Union([
  A11yIdleSchema,
  A11yRunningSchema,
  A11yPassedSchema,
  A11yFailedSchema,
  A11yErrorSchema
])
export type A11yPanelState = typeof A11yPanelStateSchema.Type

export type A11yAuditFn = (options: {
  readonly plantedDefect: boolean
}) => Effect.Effect<A11yReport, string>

/**
 * Lazily loads `a11yRunner.ts` (and `effect-ui-extra/a11y` + `TestHost`) only
 * when the visitor opens the live accessibility panel, keeping the checker
 * chunk out of the initial paint bundle. Tests can override this reference
 * via `Layer.succeed(A11yAuditRunner, ...)` to deterministically observe
 * `idle -> running -> passed -> failed` states.
 */
export const A11yAuditRunner: Context.Reference<A11yAuditFn> =
  Context.Reference<A11yAuditFn>("playground/A11yAuditRunner", {
    defaultValue: () => (options) =>
      Effect.uninterruptible(
        Effect.tryPromise({
          try: () => import("./a11yRunner.ts"),
          catch: (cause) =>
            `Failed to load live checker chunk: ${String(cause)}`
        })
      ).pipe(
        Effect.flatMap((mod) => mod.runLiveA11yAudit(options)),
        Effect.mapError((cause) =>
          typeof cause === "string" ? cause : String(cause)
        )
      )
  })
