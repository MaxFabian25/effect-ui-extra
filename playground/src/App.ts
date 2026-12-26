import {
  Context,
  Effect,
  Match,
  Predicate,
  Queue,
  Schema,
  Stream
} from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import type { View } from "effect/ui"
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html"
import {
  AccentColorSchema,
  BaseColorSchema,
  formatAgentPrompt,
  PresetNameSchema,
  RadiusScaleSchema,
  shadcnTheme
} from "effect-ui-extra/presets"
import type { PresetSpec } from "effect-ui-extra/presets"
import { Button } from "@/components/ui/button"
import { Dialog } from "@/components/ui/dialog"
import { Toaster, ToastProvider } from "@/components/ui/sonner"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import {
  A11yAuditRunner,
  A11yErrorSchema,
  A11yFailedSchema,
  A11yIdleSchema,
  A11yPanelStateSchema,
  A11yPassedSchema,
  A11yReportSchema,
  A11yRunningSchema
} from "./a11yTypes.ts"
import type { A11yPanelState, A11yReport } from "./a11yTypes.ts"
import { Gallery } from "./Gallery.ts"
import {
  GALLERY_SECTIONS,
  readSectionHash,
  SectionIdSchema
} from "./specimens.ts"
import type { SectionId } from "./specimens.ts"
import {
  ACCENTS,
  auditFor,
  BASES,
  codeOf,
  RADII,
  readCode,
  readMode,
  rootCss,
  STYLES
} from "./theme.ts"
import type { Audit, Mode } from "./theme.ts"

export type ClipboardWriteFn = (text: string) => Effect.Effect<void, string>

/**
 * Clipboard writer service used by Copy code and Copy agent prompt. Tests can
 * override via `Effect.provideService(ClipboardWriter, ...)` to inspect the
 * exact text written and verify both success and failure states.
 */
export const ClipboardWriter: Context.Reference<ClipboardWriteFn> =
  Context.Reference<ClipboardWriteFn>("playground/ClipboardWriter", {
    defaultValue: () => (text) =>
      Effect.uninterruptible(
        Effect.tryPromise({
          try: () => navigator.clipboard.writeText(text),
          catch: (cause) => String(cause)
        })
      )
  })

const SpecSchema = Schema.Struct({
  style: PresetNameSchema,
  baseColor: BaseColorSchema,
  accent: AccentColorSchema,
  radius: RadiusScaleSchema
})

const ModeSchema = Schema.Literals(["light", "dark"])
const AuditTabSchema = Schema.Literals(["contrast", "a11y"])
const CopyActionSchema = Schema.Literals(["code", "prompt"])
const CopyResultSchema = Schema.Struct({
  action: CopyActionSchema,
  code: Schema.String,
  ok: Schema.Boolean
})
type CopyResult = typeof CopyResultSchema.Type

const AppMessage = UiSchema.TaggedEnum({
  PickedStyle: { value: PresetNameSchema },
  PickedBase: { value: BaseColorSchema },
  PickedAccent: { value: AccentColorSchema },
  PickedRadius: { value: RadiusScaleSchema },
  PickedMode: { mode: ModeSchema },
  SelectedSection: { section: SectionIdSchema },
  SyncedFromUrl: {
    spec: SpecSchema,
    mode: ModeSchema,
    notice: Schema.NullOr(Schema.String),
    section: SectionIdSchema
  },
  ClickedCopy: {},
  ClickedCopyPrompt: {},
  FinishedCopy: {
    requestId: Schema.Finite,
    action: CopyActionSchema,
    code: Schema.String,
    ok: Schema.Boolean
  },
  SetAuditOpen: { open: Schema.Boolean },
  SelectedAuditTab: { tab: AuditTabSchema },
  ClickedRunA11y: {},
  ToggledPlantedDefect: { enabled: Schema.Boolean },
  FinishedA11yAudit: { runId: Schema.Finite, report: A11yReportSchema },
  FailedA11yAudit: { runId: Schema.Finite, message: Schema.String },
  ViewportChanged: { desktop: Schema.Boolean },
  DismissedNotice: {}
})

const RunA11yChecks = Command.make(
  "RunA11yChecks",
  { args: { plantedDefect: Schema.Boolean, runId: Schema.Finite } },
  ({ plantedDefect, runId }) =>
    Effect.gen(function* () {
      const run = yield* A11yAuditRunner
      return yield* run({ plantedDefect })
    }).pipe(
      Effect.match({
        onSuccess: (report) => AppMessage.FinishedA11yAudit({ runId, report }),
        onFailure: (message) => AppMessage.FailedA11yAudit({ runId, message })
      })
    )
)

const WriteUrl = Command.make(
  "WriteUrl",
  { args: { search: Schema.String } },
  ({ search }) =>
    Effect.sync(() => {
      if (typeof history !== "undefined" && typeof location !== "undefined") {
        history.replaceState(null, "", `${search}${location.hash}`)
      }
    })
)

const CopyCode = Command.make(
  "CopyCode",
  { args: { requestId: Schema.Finite, code: Schema.String } },
  ({ requestId, code }) =>
    Effect.gen(function* () {
      const write = yield* ClipboardWriter
      yield* write(code)
    }).pipe(
      Effect.match({
        onSuccess: () =>
          AppMessage.FinishedCopy({
            requestId,
            action: "code",
            code,
            ok: true
          }),
        onFailure: () =>
          AppMessage.FinishedCopy({
            requestId,
            action: "code",
            code,
            ok: false
          })
      })
    )
)

const CopyAgentPrompt = Command.make(
  "CopyAgentPrompt",
  { args: { requestId: Schema.Finite, code: Schema.String } },
  ({ requestId, code }) =>
    Effect.gen(function* () {
      const prompt = formatAgentPrompt({ preset: code })
      const write = yield* ClipboardWriter
      yield* write(prompt)
    }).pipe(
      Effect.match({
        onSuccess: () =>
          AppMessage.FinishedCopy({
            requestId,
            action: "prompt",
            code,
            ok: true
          }),
        onFailure: () =>
          AppMessage.FinishedCopy({
            requestId,
            action: "prompt",
            code,
            ok: false
          })
      })
    )
)

const copyLabel = (result: CopyResult | null): string => {
  if (result?.action !== "code") return "Copy code"
  return result.ok ? "Code copied" : "Retry copy code"
}

const copyPromptLabel = (result: CopyResult | null): string => {
  if (result?.action !== "prompt") return "Copy agent prompt"
  return result.ok ? "Prompt copied" : "Retry agent prompt"
}

const reportOf = (state: A11yPanelState): A11yReport | null =>
  Match.value(state).pipe(
    Match.tagsExhaustive({
      Passed: ({ report }) => report,
      Failed: ({ report }) => report,
      Running: ({ previous }) => previous,
      Idle: () => null,
      Error: () => null
    })
  )

const a11yStateName = (state: A11yPanelState): string =>
  Match.value(state).pipe(
    Match.tagsExhaustive({
      Idle: () => "idle",
      Running: () => "running",
      Passed: () => "passed",
      Failed: () => "failed",
      Error: () => "error"
    })
  )

const a11yAnnouncement = (state: A11yPanelState): string =>
  Match.value(state).pipe(
    Match.tagsExhaustive({
      Running: () => "Running live accessibility checks.",
      Passed: ({ report }) =>
        `Live accessibility checks passed with 0 violations across ${report.results.length} components.`,
      Failed: ({ report }) => {
        const rules = report.results
          .flatMap((row) => row.violations.map((v) => v.rule))
          .join(", ")
        return `Live accessibility checks found ${report.totalViolations} ${report.totalViolations === 1 ? "violation" : "violations"}: ${rules}.`
      },
      Error: ({ message }) =>
        `Live accessibility checks failed to run: ${message}.`,
      Idle: () => ""
    })
  )

const copyAnnouncement = (result: CopyResult | null): string => {
  if (result === null) return ""
  if (result.action === "prompt") {
    return result.ok
      ? `Copied agent setup prompt for ${result.code} to clipboard.`
      : "Could not copy agent setup prompt to clipboard."
  }
  return result.ok
    ? `Copied preset code ${result.code} to clipboard.`
    : "Could not copy preset code to clipboard."
}

export const readUrlState = (
  search: string,
  hash: string
): {
  readonly spec: PresetSpec
  readonly mode: Mode
  readonly notice: string | null
  readonly section: SectionId
} => {
  const params = new URLSearchParams(search)
  const { spec, notice } = readCode(params.get("preset"))
  const mode = readMode(params.get("mode"))
  const section = readSectionHash(hash)
  return { spec, mode, notice, section }
}

const urlHistorySubscription = Subscription.make(
  "playground/url-history",
  Stream.callback<typeof AppMessage.Type>(
    Effect.fnUntraced(function* (queue) {
      if (typeof window === "undefined") return
      const sync = () => {
        Queue.offerUnsafe(
          queue,
          AppMessage.SyncedFromUrl(
            readUrlState(window.location.search, window.location.hash)
          )
        )
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          window.addEventListener("hashchange", sync)
          window.addEventListener("popstate", sync)
        }),
        () =>
          Effect.sync(() => {
            window.removeEventListener("hashchange", sync)
            window.removeEventListener("popstate", sync)
          })
      )
    })
  )
)

const searchOf = (spec: PresetSpec, mode: Mode): string =>
  `?preset=${codeOf(spec)}&mode=${mode}`

export const AppPropsSchema = Schema.Struct({
  spec: SpecSchema,
  mode: ModeSchema,
  notice: Schema.NullOr(Schema.String),
  section: Schema.optional(SectionIdSchema)
})
export type AppProps = typeof AppPropsSchema.Type

export const App = Html.component({
  name: "App",
  props: AppPropsSchema,
  model: Schema.Struct({
    spec: SpecSchema,
    mode: ModeSchema,
    notice: Schema.NullOr(Schema.String),
    dismissedNotice: Schema.NullOr(Schema.String),
    activeSection: SectionIdSchema,
    auditOpen: Schema.Boolean,
    auditTab: AuditTabSchema,
    plantedDefect: Schema.Boolean,
    a11yState: A11yPanelStateSchema,
    a11yRunId: Schema.Finite,
    copyRequestId: Schema.Finite,
    copyResult: Schema.NullOr(CopyResultSchema)
  }),
  message: AppMessage
}).make({
  init: ($) => ({
    spec: $.props.spec,
    mode: $.props.mode,
    notice: $.props.notice,
    dismissedNotice: null,
    activeSection: $.props.section ?? "basics",
    auditOpen: false,
    auditTab: "contrast",
    plantedDefect: false,
    a11yState: A11yIdleSchema.make({}),
    a11yRunId: 0,
    copyRequestId: 0,
    copyResult: null
  }),
  update: {
    PickedStyle: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, style: value }
      return $.evolve({
        spec,
        notice: null,
        dismissedNotice: null,
        copyRequestId: $.model.copyRequestId + 1,
        copyResult: null
      }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedBase: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, baseColor: value }
      return $.evolve({
        spec,
        notice: null,
        dismissedNotice: null,
        copyRequestId: $.model.copyRequestId + 1,
        copyResult: null
      }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedAccent: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, accent: value }
      return $.evolve({
        spec,
        notice: null,
        dismissedNotice: null,
        copyRequestId: $.model.copyRequestId + 1,
        copyResult: null
      }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedRadius: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, radius: value }
      return $.evolve({
        spec,
        notice: null,
        dismissedNotice: null,
        copyRequestId: $.model.copyRequestId + 1,
        copyResult: null
      }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedMode: ($, { mode }) =>
      $.evolve({
        mode,
        notice: null,
        dismissedNotice: null,
        copyRequestId: $.model.copyRequestId + 1,
        copyResult: null
      }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf($.model.spec, mode) }))
      ),
    SelectedSection: ($, { section }) => $.evolve({ activeSection: section }),
    SyncedFromUrl: ($, { spec, mode, notice, section }) => {
      const copyInvalidated =
        codeOf(spec) !== codeOf($.model.spec) || mode !== $.model.mode
      const keepDismissed =
        !copyInvalidated &&
        notice !== null &&
        notice === $.model.dismissedNotice
      const nextNotice = keepDismissed ? null : notice
      const nextDismissedNotice = keepDismissed ? $.model.dismissedNotice : null
      if (
        !copyInvalidated &&
        nextNotice === $.model.notice &&
        nextDismissedNotice === $.model.dismissedNotice &&
        section === $.model.activeSection
      ) {
        return $.model
      }
      return $.evolve({
        spec,
        mode,
        notice: nextNotice,
        dismissedNotice: nextDismissedNotice,
        activeSection: section,
        ...(copyInvalidated
          ? {
              copyRequestId: $.model.copyRequestId + 1,
              copyResult: null
            }
          : {})
      })
    },
    ClickedCopy: ($) => {
      const requestId = $.model.copyRequestId + 1
      return $.evolve({ copyRequestId: requestId, copyResult: null }).run(
        CopyCode.make({ requestId, code: codeOf($.model.spec) })
      )
    },
    ClickedCopyPrompt: ($) => {
      const requestId = $.model.copyRequestId + 1
      return $.evolve({ copyRequestId: requestId, copyResult: null }).run(
        CopyAgentPrompt.make({ requestId, code: codeOf($.model.spec) })
      )
    },
    FinishedCopy: ($, { requestId, action, code, ok }) => {
      if (requestId !== $.model.copyRequestId) return $.model
      return $.evolve({ copyResult: { action, code, ok } })
    },
    SetAuditOpen: ($, { open }) =>
      open
        ? $.evolve({ auditOpen: true, auditTab: "contrast" })
        : $.evolve({ auditOpen: false }),
    SelectedAuditTab: ($, { tab }) => {
      if (tab === "a11y" && Predicate.isTagged($.model.a11yState, "Idle")) {
        const runId = $.model.a11yRunId + 1
        return $.evolve({
          auditTab: "a11y",
          a11yRunId: runId,
          a11yState: A11yRunningSchema.make({ previous: null })
        }).run(
          RunA11yChecks.make({
            plantedDefect: $.model.plantedDefect,
            runId
          })
        )
      }
      return $.evolve({ auditTab: tab })
    },
    ClickedRunA11y: ($) => {
      if (Predicate.isTagged($.model.a11yState, "Running")) return $.model
      const runId = $.model.a11yRunId + 1
      return $.evolve({
        a11yRunId: runId,
        a11yState: A11yRunningSchema.make({
          previous: reportOf($.model.a11yState)
        })
      }).run(
        RunA11yChecks.make({
          plantedDefect: $.model.plantedDefect,
          runId
        })
      )
    },
    ToggledPlantedDefect: ($, { enabled }) => {
      const runId = $.model.a11yRunId + 1
      return $.evolve({
        plantedDefect: enabled,
        a11yRunId: runId,
        a11yState: A11yRunningSchema.make({
          previous: reportOf($.model.a11yState)
        })
      }).run(
        RunA11yChecks.make({
          plantedDefect: enabled,
          runId
        })
      )
    },
    FinishedA11yAudit: ($, { runId, report }) => {
      if (runId !== $.model.a11yRunId) return $.model
      return $.evolve({
        a11yState:
          report.totalViolations === 0
            ? A11yPassedSchema.make({ report })
            : A11yFailedSchema.make({ report })
      })
    },
    FailedA11yAudit: ($, { runId, message }) => {
      if (runId !== $.model.a11yRunId) return $.model
      return $.evolve({
        a11yState: A11yErrorSchema.make({ message })
      })
    },
    ViewportChanged: ($, { desktop }) =>
      desktop && $.model.auditOpen ? $.evolve({ auditOpen: false }) : $.model,
    DismissedNotice: ($) =>
      $.evolve({
        notice: null,
        dismissedNotice: $.model.notice ?? $.model.dismissedNotice
      })
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(min-width: 64rem)", (desktop) =>
      AppMessage.ViewportChanged({ desktop })
    ),
    urlHistorySubscription
  ],
  head: ({ model }) => [
    HtmlHead.htmlClass(model.mode === "dark" ? ["dark"] : []),
    HtmlHead.htmlData("data-color-scheme", model.mode),
    HtmlHead.meta({
      name: "theme-color",
      content: shadcnTheme(codeOf(model.spec))[model.mode].background
    })
  ],
  view: (h, model) => {
    const spec = model.spec
    const code = codeOf(spec)
    const audit = auditFor(spec, model.mode)

    const statusIcon = (pass: boolean) =>
      h.svg
        .attrs({
          viewBox: "0 0 16 16",
          width: "14",
          height: "14",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.75",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true"
        })
        .class("shrink-0")
        .children(
          pass
            ? h.path.attr("d", "M3.5 8.5 6.5 11.5 12.5 4.5")
            : h.path.attr("d", "M8 4.5v4M8 11.25h.01")
        )

    const chip = (
      active: boolean,
      label: string,
      msg: typeof AppMessage.Type,
      swatch?: string
    ) =>
      h.button
        .key(label)
        .attrs({ type: "button", "aria-pressed": active ? "true" : "false" })
        .class(
          cn(
            "inline-flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium capitalize transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]",
            active
              ? "border-foreground bg-foreground text-background"
              : "border-border bg-background text-foreground hover:bg-muted"
          )
        )
        .on("click", msg)
        .children(
          swatch === undefined
            ? undefined
            : h.span
                .attrs({
                  "aria-hidden": "true",
                  style: `background:${swatch}`
                })
                .class(
                  "size-3 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                ),
          label
        )

    const accentSwatchOf = (accent: (typeof ACCENTS)[number]) =>
      shadcnTheme(codeOf({ ...spec, accent }))[model.mode].primary

    const baseSwatchOf = (baseColor: (typeof BASES)[number]) =>
      shadcnTheme(codeOf({ ...spec, baseColor }))[model.mode][
        "muted-foreground"
      ]

    const controlGroup = (
      label: string,
      content: View.Children<typeof AppMessage.Type, never>
    ) =>
      h.fieldset
        .key(label)
        .class("grid min-w-0 gap-1.5 lg:gap-2")
        .children(
          h.legend
            .class("text-muted-foreground text-xs font-medium")
            .children(label),
          h.div.class("flex min-w-0 flex-wrap gap-1.5").children(...content)
        )

    const modeToggle = h.div
      .class("bg-muted inline-flex rounded-lg p-0.5")
      .attrs({ role: "group", "aria-label": "Colour scheme" })
      .children(
        (["light", "dark"] as const).map((m) =>
          h.button
            .key(m)
            .attrs({
              type: "button",
              "aria-pressed": model.mode === m ? "true" : "false"
            })
            .class(
              cn(
                "min-h-8 rounded-md px-3 text-xs font-medium capitalize transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                model.mode === m
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )
            )
            .on("click", AppMessage.PickedMode({ mode: m }))
            .children(m)
        )
      )

    const copyResult = model.copyResult

    const codeCopyRow = h.div
      .class("grid w-full min-w-0 gap-1.5 lg:gap-2")
      .children(
        h.code
          .class(
            "bg-muted text-foreground block min-w-0 truncate rounded-md px-2.5 py-1.5 font-mono text-xs select-all"
          )
          .attr("title", code)
          .children(code),
        h.div.class("flex min-h-9 items-center").children(
          copyResult === null
            ? h.p
                .class("text-muted-foreground min-w-0 text-xs leading-snug")
                .children(
                  "Copy the active preset code or full coding-agent setup prompt."
                )
            : h.p
                .attr(
                  "data-testid",
                  copyResult.action === "prompt"
                    ? "agent-prompt-confirmation"
                    : "copy-code-confirmation"
                )
                .class(
                  cn(
                    "inline-flex min-w-0 items-start gap-1 text-xs leading-snug font-medium",
                    copyResult.ok
                      ? "text-emerald-700 dark:text-emerald-400"
                      : "text-destructive"
                  )
                )
                .children(
                  h.span
                    .class("mt-0.5 shrink-0")
                    .children(statusIcon(copyResult.ok)),
                  h.span
                    .class("min-w-0 break-words")
                    .children(
                      copyResult.action === "prompt"
                        ? copyResult.ok
                          ? `Copied setup prompt for ${copyResult.code}.`
                          : "Could not copy agent prompt to clipboard."
                        : copyResult.ok
                          ? `Copied preset code ${copyResult.code}.`
                          : "Could not copy preset code to clipboard."
                    )
                )
        ),
        Button(h, {
          variant: "outline",
          size: "sm",
          class: "w-full h-auto min-h-11 py-2 lg:h-8 lg:min-h-8 lg:py-0",
          onPress: AppMessage.ClickedCopy()
        })
          .attr("data-testid", "copy-code")
          .children(copyLabel(copyResult)),
        Button(h, {
          variant: "default",
          size: "sm",
          class: "w-full h-auto min-h-11 py-2 lg:h-8 lg:min-h-8 lg:py-0",
          onPress: AppMessage.ClickedCopyPrompt()
        })
          .attr("data-testid", "copy-agent-prompt")
          .children(copyPromptLabel(copyResult))
      )

    const auditSummaryClass = (failures: number) =>
      failures === 0
        ? "text-emerald-700 dark:text-emerald-400"
        : "text-destructive"

    const auditSwatch = (row: Audit["rows"][number]) =>
      row.minRatio >= 4.5
        ? h.span
            .class(
              "grid size-7 place-items-center rounded-md text-[11px] font-semibold ring-1 ring-black/15 dark:ring-white/15"
            )
            .attrs({
              style: `background:${row.bg};color:${row.fg}`,
              "aria-hidden": "true"
            })
            .children("Aa")
        : h.span
            .class(
              "grid size-7 place-items-center rounded-md ring-1 ring-black/15 dark:ring-white/15"
            )
            .attrs({
              style: `background:${row.bg}`,
              "aria-hidden": "true"
            })
            .children(
              h.span
                .class("size-3.5 rounded-xs")
                .attr("style", `background:${row.fg}`)
            )

    const auditRows = (a: Audit) =>
      h.ol.class("divide-border divide-y").children(
        a.rows.map((row) =>
          h.li
            .key(row.name)
            .class(
              "grid grid-cols-[2rem_minmax(0,1fr)_auto] items-start gap-x-2.5 py-2"
            )
            .children(
              auditSwatch(row),
              h.div
                .class("min-w-0")
                .children(
                  h.div
                    .class("break-words text-xs leading-snug font-medium")
                    .children(row.name),
                  h.div
                    .class("text-muted-foreground text-xs tabular-nums")
                    .children(
                      `needs ${row.minRatio}:1 · APCA Lc ${row.apca.toFixed(1)}`
                    )
                ),
              h.div
                .class("shrink-0 text-end")
                .children(
                  h.div
                    .class("text-xs font-semibold tabular-nums")
                    .children(`${row.ratio.toFixed(2)}:1`),
                  h.div
                    .class(
                      cn(
                        "inline-flex items-center justify-end gap-1 text-xs font-medium",
                        row.pass
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-destructive"
                      )
                    )
                    .children(statusIcon(row.pass), row.pass ? "Pass" : "Fail")
                )
            )
        )
      )

    const auditSummaryBadge = (a: Audit, withTestId: boolean) =>
      h.span
        .class(
          cn(
            "inline-flex items-center gap-1 text-xs font-medium tabular-nums",
            auditSummaryClass(a.failures)
          )
        )
        .attrs(
          withTestId
            ? {
                "data-testid": "audit-failures",
                "data-failures": String(a.failures)
              }
            : {}
        )
        .children(
          statusIcon(a.failures === 0),
          `${a.failures} of ${a.rows.length} pairs fail`
        )

    const auditTabToggle = (surface: "desktop" | "mobile") =>
      h.div
        .class("bg-muted inline-flex w-full rounded-lg p-0.5")
        .attrs({ role: "group", "aria-label": "Audit panel" })
        .children(
          (
            [
              { tab: "contrast", label: "Contrast" },
              { tab: "a11y", label: "Accessibility" }
            ] as const
          ).map(({ tab, label }) =>
            h.button
              .key(`${surface}-${tab}`)
              .attrs({
                type: "button",
                "data-slot": "audit-tab",
                "aria-pressed": model.auditTab === tab ? "true" : "false",
                "data-testid":
                  surface === "desktop"
                    ? `audit-tab-${tab}`
                    : `mobile-audit-tab-${tab}`
              })
              .class(
                cn(
                  "flex-1 rounded-md px-2.5 text-xs font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-[Highlight]",
                  surface === "mobile" ? "min-h-11" : "min-h-8",
                  model.auditTab === tab
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )
              )
              .on("click", AppMessage.SelectedAuditTab({ tab }))
              .children(label)
          )
        )

    const a11ySummary = (state: A11yPanelState) =>
      Match.value(state).pipe(
        Match.tagsExhaustive({
          Idle: () =>
            h.span
              .class("text-muted-foreground text-xs font-medium")
              .children("Not run yet"),
          Running: () =>
            h.span
              .class("text-muted-foreground text-xs font-medium")
              .children("Running live checks…"),
          Passed: ({ report }) =>
            h.span
              .class(
                "inline-flex items-center gap-1 text-xs font-medium tabular-nums text-emerald-700 dark:text-emerald-400"
              )
              .children(
                statusIcon(true),
                `0 violations (${report.results.length} components)`
              ),
          Failed: ({ report }) => {
            const failing = report.results.filter(
              (row) => row.violations.length > 0
            ).length
            return h.span
              .class(
                "inline-flex items-center gap-1 text-xs font-medium tabular-nums text-destructive"
              )
              .children(
                statusIcon(false),
                `${report.totalViolations} ${report.totalViolations === 1 ? "violation" : "violations"} in ${failing} ${failing === 1 ? "component" : "components"}`
              )
          },
          Error: ({ message }) =>
            h.span
              .class(
                "inline-flex items-center gap-1 text-xs font-medium text-destructive"
              )
              .children(statusIcon(false), message)
        })
      )

    const a11yPanelBody = (surface: "desktop" | "mobile") => {
      const report = reportOf(model.a11yState)
      const switchId = `${surface}-plant-defect-switch`
      const isRunning = Predicate.isTagged(model.a11yState, "Running")
      return h.div
        .attrs({
          "data-testid":
            surface === "desktop" ? "a11y-panel" : "mobile-a11y-panel",
          "data-a11y-state": a11yStateName(model.a11yState)
        })
        .class("grid min-w-0 gap-2.5")
        .children(
          h.div
            .class("flex flex-wrap items-center justify-between gap-2")
            .children(
              a11ySummary(model.a11yState),
              h.button
                .attrs({
                  type: "button",
                  "data-testid":
                    surface === "desktop" ? "a11y-rerun" : "mobile-a11y-rerun",
                  "aria-disabled": isRunning ? "true" : undefined,
                  "aria-busy": isRunning ? "true" : undefined
                })
                .class(
                  cn(
                    "border-border bg-background text-foreground hover:bg-muted inline-flex items-center justify-center rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-[Highlight] aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
                    surface === "mobile" ? "min-h-11" : "min-h-8"
                  )
                )
                .on("click", AppMessage.ClickedRunA11y())
                .children(
                  isRunning
                    ? "Running…"
                    : Predicate.isTagged(model.a11yState, "Idle")
                      ? "Run checks"
                      : "Re-run"
                )
            ),
          h.div
            .attr("data-slot", "plant-defect-row")
            .class(
              "border-border flex min-h-11 items-center justify-between gap-3 border-y py-2"
            )
            .children(
              h.div
                .class("grid min-w-0 gap-0.5")
                .children(
                  h.label
                    .attr("for", switchId)
                    .class("cursor-pointer text-xs font-semibold")
                    .children("Plant a defect"),
                  h.p
                    .class(
                      "text-muted-foreground break-words text-xs leading-snug"
                    )
                    .children(
                      "Swap Radio group to the #21 arrow-key focus bug."
                    )
                ),
              Switch(h, {
                props: { checked: model.plantedDefect },
                onToggle: ({ checked }) =>
                  AppMessage.ToggledPlantedDefect({ enabled: checked })
              }).attrs({
                id: switchId,
                "aria-label": "Plant a defect",
                "data-testid":
                  surface === "desktop"
                    ? "plant-defect-switch"
                    : "mobile-plant-defect-switch"
              })
            ),
          report === null
            ? h.p
                .class("text-muted-foreground text-xs leading-relaxed")
                .children(
                  isRunning
                    ? "Running effect-ui-extra/a11y APG pattern, accessible-name, and markup checks in your browser…"
                    : "Open this panel or press Run checks to audit each interactive component live in your browser."
                )
            : h.div.class("grid min-w-0 gap-2").children(
                h.p
                  .class("text-muted-foreground text-xs tabular-nums")
                  .children(
                    `Checked live in browser (${report.durationMs} ms).`
                  ),
                h.ol.class("divide-border divide-y").children(
                  [
                    ...report.results.filter(
                      (row) => row.violations.length > 0
                    ),
                    ...report.results.filter(
                      (row) => row.violations.length === 0
                    )
                  ].map((row) => {
                    const count = row.violations.length
                    const pass = count === 0
                    const coverage =
                      row.pattern !== null
                        ? `APG (${row.pattern}) · Names · Markup`
                        : "Names · Markup"
                    return h.li
                      .key(row.id)
                      .attrs({
                        "data-testid": `a11y-row-${row.id}`,
                        "data-violations": String(count)
                      })
                      .class("grid min-w-0 gap-1.5 py-2")
                      .children(
                        h.div
                          .class(
                            "flex items-start justify-between gap-2 min-w-0"
                          )
                          .children(
                            h.div
                              .class("min-w-0")
                              .children(
                                h.div
                                  .class(
                                    "break-words text-xs leading-snug font-medium"
                                  )
                                  .children(row.label),
                                h.div
                                  .class(
                                    "text-muted-foreground break-words text-xs leading-snug"
                                  )
                                  .children(coverage),
                                row.apgNote === null
                                  ? undefined
                                  : h.p
                                      .class(
                                        "text-muted-foreground mt-1 break-words text-xs leading-snug"
                                      )
                                      .children(row.apgNote)
                              ),
                            h.span
                              .class(
                                cn(
                                  "inline-flex shrink-0 items-center gap-1 text-xs font-medium tabular-nums",
                                  pass
                                    ? "text-emerald-700 dark:text-emerald-400"
                                    : "text-destructive"
                                )
                              )
                              .children(
                                statusIcon(pass),
                                pass
                                  ? "0 violations"
                                  : `${count} ${count === 1 ? "violation" : "violations"}`
                              )
                          ),
                        count === 0
                          ? undefined
                          : h.ul
                              .class("grid min-w-0 gap-1 pl-0.5")
                              .children(
                                [...row.violations]
                                  .sort((a, b) =>
                                    a.rule === "keyboard-arrow-down"
                                      ? -1
                                      : b.rule === "keyboard-arrow-down"
                                        ? 1
                                        : 0
                                  )
                                  .map((v, idx) =>
                                    h.li
                                      .key(`${row.id}-${v.rule}-${idx}`)
                                      .class(
                                        "border-destructive/30 bg-destructive/5 grid min-w-0 gap-0.5 rounded-md border px-2.5 py-1.5"
                                      )
                                      .children(
                                        h.code
                                          .attr("data-violation-rule", v.rule)
                                          .class(
                                            "text-destructive break-all font-mono text-xs font-semibold"
                                          )
                                          .children(v.rule),
                                        h.span
                                          .class(
                                            "text-muted-foreground break-words text-xs leading-snug"
                                          )
                                          .children(v.message)
                                      )
                                  )
                              )
                      )
                  })
                )
              )
        )
    }

    const a11yStatusRegion = (surface: "desktop" | "mobile") =>
      h.div
        .attrs({
          role: "status",
          "aria-live": "polite",
          "aria-atomic": "true",
          "data-testid":
            surface === "desktop" ? "desktop-a11y-status" : "mobile-a11y-status"
        })
        .class("sr-only")
        .children(a11yAnnouncement(model.a11yState))

    const auditHeader = (a: Audit, mode: Mode, withTestId: boolean) =>
      h.div
        .class("flex flex-wrap items-baseline justify-between gap-2")
        .children(
          h.h2
            .class("text-sm font-semibold")
            .children(`Contrast audit (${mode})`),
          auditSummaryBadge(a, withTestId)
        )

    const pillLabel = `Contrast: ${audit.failures} ${audit.failures === 1 ? "failure" : "failures"}`

    const mobileAuditDialog = Dialog(h, {
      key: "mobile-audit-dialog",
      props: {
        open: model.auditOpen,
        id: "mobile-audit-drawer"
      },
      onEmit: (event) =>
        Match.value(event).pipe(
          Match.tag("RequestedOpen", () =>
            AppMessage.SetAuditOpen({ open: true })
          ),
          Match.tag("RequestedClose", () =>
            AppMessage.SetAuditOpen({ open: false })
          ),
          Match.orElse(() => undefined)
        ),
      view: (dialog) => {
        const portal = dialog.portal(h.div)
        return h.div.class("shrink-0").children(
          dialog
            .trigger(h.button)
            .attrs({
              "data-testid": "audit-pill",
              "data-failures": String(audit.failures)
            })
            .class(
              cn(
                "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium tabular-nums transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]",
                audit.failures === 0
                  ? "border-emerald-600/30 bg-emerald-600/10 text-emerald-800 dark:text-emerald-300"
                  : "border-destructive/40 bg-destructive/10 text-destructive"
              )
            )
            .children(statusIcon(audit.failures === 0), pillLabel),
          portal === undefined
            ? undefined
            : portal.attr("data-slot", "dialog-portal").children(
                dialog.backdrop(
                  h.div.class(
                    "fixed inset-0 z-50 bg-black/40 backdrop-blur-xs lg:hidden"
                  )
                ),
                dialog
                  .popup(
                    h.div.class(
                      "bg-card text-card-foreground border-border fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] max-w-none flex-col overflow-hidden rounded-t-2xl border-t p-0 shadow-2xl outline-none lg:hidden"
                    )
                  )
                  .children(
                    h.div
                      .class(
                        "bg-card border-border grid shrink-0 gap-2 border-b px-4 pt-2.5 pb-2"
                      )
                      .children(
                        h.div
                          .class(
                            "bg-muted-foreground/30 mx-auto h-1 w-10 rounded-full"
                          )
                          .attr("aria-hidden", "true"),
                        h.div
                          .class("flex items-center justify-between gap-2")
                          .children(
                            h.div
                              .class(
                                "flex flex-wrap items-baseline gap-x-2 gap-y-1"
                              )
                              .children(
                                dialog
                                  .title(h.h2.class("text-sm font-semibold"))
                                  .children(
                                    model.auditTab === "contrast"
                                      ? `Contrast audit (${model.mode})`
                                      : "Live accessibility checks"
                                  ),
                                model.auditTab === "contrast"
                                  ? auditSummaryBadge(audit, false)
                                  : undefined
                              ),
                            dialog
                              .close(h.button)
                              .attr("aria-label", "Close audit")
                              .class(
                                "text-muted-foreground hover:text-foreground inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              )
                              .children("Close")
                          ),
                        auditTabToggle("mobile")
                      ),
                    dialog
                      .initialFocus(
                        h.div
                          .attrs({
                            id: "mobile-audit-list",
                            role: "region",
                            "aria-label":
                              model.auditTab === "contrast"
                                ? "Contrast audit pairs"
                                : "Live accessibility check results",
                            tabindex: "0"
                          })
                          .class(
                            "overflow-y-auto overscroll-contain px-4 pt-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:-outline-offset-2"
                          )
                          .attr(
                            "style",
                            "padding-bottom:calc(1.25rem + env(safe-area-inset-bottom, 0px))"
                          )
                      )
                      .children(
                        a11yStatusRegion("mobile"),
                        model.auditTab === "contrast"
                          ? auditRows(audit)
                          : a11yPanelBody("mobile")
                      )
                  )
              )
        )
      }
    })

    const mobileBar = h.header
      .class(
        "bg-background/95 border-border sticky top-0 z-40 flex items-center justify-between gap-3 border-b px-4 py-2 backdrop-blur-sm lg:hidden"
      )
      .attr("style", "padding-top:max(0.5rem,env(safe-area-inset-top))")
      .children(
        h.div
          .class("min-w-0")
          .children(
            h.span
              .class("block truncate font-mono text-xs font-medium")
              .children(code),
            h.span
              .class("text-muted-foreground block truncate text-xs capitalize")
              .children(`${spec.style} · ${model.mode}`)
          ),
        mobileAuditDialog
      )

    const noticeBanner =
      model.notice === null
        ? undefined
        : h.div
            .attr("role", "status")
            .attr("data-testid", "url-notice")
            .class(
              "border-amber-500/40 bg-amber-500/10 text-foreground flex min-w-0 items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-sm lg:col-span-3"
            )
            .children(
              h.span
                .class("min-w-0 flex-1 break-words [overflow-wrap:anywhere]")
                .children(model.notice),
              h.button
                .attrs({ type: "button", "aria-label": "Dismiss notice" })
                .class(
                  "text-muted-foreground hover:text-foreground inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-base leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
                )
                .on("click", AppMessage.DismissedNotice())
                .children("×")
            )

    const sectionNav = h.div.class("border-border border-b pb-1").children(
      h.nav
        .attrs({
          id: "section-nav",
          "aria-label": "Component sections",
          "data-fluid-hover": ""
        })
        .children(
          ...GALLERY_SECTIONS.map((section) =>
            h.a
              .key(section.id)
              .attrs({
                href: `#section-${section.id}`,
                "aria-current":
                  model.activeSection === section.id ? "location" : undefined
              })
              .on("click", AppMessage.SelectedSection({ section: section.id }))
              .children(section.label)
          ),
          h.span.attrs({
            "data-fluid-hover-highlight": "",
            "aria-hidden": "true"
          })
        )
    )

    const liveAnnouncement = h.div
      .attrs({
        role: "status",
        "aria-live": "polite",
        "aria-atomic": "true",
        "data-testid": "copy-status"
      })
      .class("sr-only")
      .children(copyAnnouncement(model.copyResult))

    const currentA11yReport = reportOf(model.a11yState)

    const styleEl = h
      .el("style")
      .attr("data-preset", code)
      .children(rootCss(spec))

    return ToastProvider(h, {
      props: { limit: 3 },
      view: (toastProvider) =>
        h.div.class("min-h-dvh").children(
          styleEl,
          liveAnnouncement,
          h.a
            .attr("href", "#gallery")
            .class(
              "sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-foreground focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-background"
            )
            .children("Skip to component gallery"),
          mobileBar,
          h.div
            .class(
              "mx-auto grid max-w-[1600px] gap-4 p-3 lg:grid-cols-[296px_minmax(0,1fr)_360px] lg:items-start lg:gap-6 lg:p-6"
            )
            .children(
              noticeBanner,
              h.aside
                .attr("aria-label", "Theme controls")
                .class(
                  "bg-card border-border min-w-0 rounded-xl border p-3.5 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto lg:overscroll-contain lg:p-4"
                )
                .children(
                  h.div
                    .class("mb-3 grid gap-1 lg:mb-5 lg:gap-1.5")
                    .children(
                      h.h1
                        .class(
                          "text-2xl leading-tight font-semibold tracking-[-0.02em] text-balance"
                        )
                        .children("Preset playground"),
                      h.p
                        .class(
                          "text-muted-foreground text-xs leading-relaxed text-pretty"
                        )
                        .children(
                          "Pick a style, base colour, accent, radius, or mode. Every component and contrast check updates at once."
                        )
                    ),
                  h.div.class("grid min-w-0 gap-3 lg:gap-5").children(
                    controlGroup(
                      "Style",
                      STYLES.map((s) =>
                        chip(
                          spec.style === s,
                          s,
                          AppMessage.PickedStyle({ value: s })
                        )
                      )
                    ),
                    controlGroup(
                      "Base colour",
                      BASES.map((b) =>
                        chip(
                          spec.baseColor === b,
                          b,
                          AppMessage.PickedBase({ value: b }),
                          baseSwatchOf(b)
                        )
                      )
                    ),
                    controlGroup(
                      "Accent",
                      ACCENTS.map((a) =>
                        chip(
                          spec.accent === a,
                          a,
                          AppMessage.PickedAccent({ value: a }),
                          accentSwatchOf(a)
                        )
                      )
                    ),
                    controlGroup(
                      "Radius",
                      RADII.map((r) =>
                        chip(
                          spec.radius === r,
                          r,
                          AppMessage.PickedRadius({ value: r })
                        )
                      )
                    ),
                    controlGroup("Colour scheme", [modeToggle]),
                    controlGroup("Preset code", [codeCopyRow])
                  )
                ),
              h.main
                .attrs({ id: "gallery", tabindex: "-1" })
                .class("grid min-w-0 gap-5 outline-none")
                .children(
                  sectionNav,
                  Gallery(h, {
                    key: "gallery",
                    props: {
                      columns:
                        "@container grid gap-5 [&>*]:min-w-0 sm:grid-cols-2",
                      plantedDefect: model.plantedDefect,
                      a11yResults:
                        currentA11yReport === null
                          ? null
                          : [...currentA11yReport.results],
                      a11yRunning: Predicate.isTagged(
                        model.a11yState,
                        "Running"
                      )
                    }
                  })
                ),
              h.aside
                .attrs({
                  id: "desktop-audit",
                  tabindex: "0",
                  "aria-label":
                    model.auditTab === "contrast"
                      ? "Contrast audit"
                      : "Live accessibility checks",
                  "data-final-focus": "mobile-audit-drawer",
                  "data-a11y-state": a11yStateName(model.a11yState)
                })
                .class(
                  "bg-card border-border hidden rounded-xl border p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:-outline-offset-2 lg:sticky lg:top-6 lg:block lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto lg:overscroll-contain"
                )
                .children(
                  a11yStatusRegion("desktop"),
                  h.div.class("mb-3").children(auditTabToggle("desktop")),
                  model.auditTab === "contrast"
                    ? h.div.children(
                        auditHeader(audit, model.mode, true),
                        h.div.class("mt-3").children(auditRows(audit))
                      )
                    : h.div.children(
                        h.h2
                          .class("mb-2 text-sm font-semibold")
                          .children("Live accessibility checks"),
                        a11yPanelBody("desktop")
                      )
                )
            ),
          Toaster(h, toastProvider)
        )
    })
  }
})
