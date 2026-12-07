import { Effect, Match, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import type { View } from "effect/ui"
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html"
import {
  AccentColorSchema,
  BaseColorSchema,
  PresetNameSchema,
  RadiusScaleSchema,
  shadcnTheme
} from "effect-ui-extra/presets"
import type { PresetSpec } from "effect-ui-extra/presets"
import { Button } from "@/components/ui/button"
import { Dialog } from "@/components/ui/dialog"
import { Toaster, ToastProvider } from "@/components/ui/sonner"
import { cn } from "@/lib/utils"
import { Gallery } from "./Gallery.ts"
import {
  ACCENTS,
  auditFor,
  BASES,
  codeOf,
  RADII,
  rootCss,
  STYLES
} from "./theme.ts"
import type { Audit, Mode } from "./theme.ts"

const SpecSchema = Schema.Struct({
  style: PresetNameSchema,
  baseColor: BaseColorSchema,
  accent: AccentColorSchema,
  radius: RadiusScaleSchema
})

const ModeSchema = Schema.Literals(["light", "dark"])

const AppMessage = UiSchema.TaggedEnum({
  PickedStyle: { value: PresetNameSchema },
  PickedBase: { value: BaseColorSchema },
  PickedAccent: { value: AccentColorSchema },
  PickedRadius: { value: RadiusScaleSchema },
  PickedMode: { mode: ModeSchema },
  ClickedCopy: {},
  CopiedCode: { ok: Schema.Boolean },
  SetAuditOpen: { open: Schema.Boolean },
  ViewportChanged: { desktop: Schema.Boolean },
  DismissedNotice: {}
})

const WriteUrl = Command.make(
  "WriteUrl",
  { args: { search: Schema.String } },
  ({ search }) =>
    Effect.sync(() => {
      if (typeof history !== "undefined") {
        history.replaceState(null, "", search)
      }
    })
)

const CopyCode = Command.make(
  "CopyCode",
  { args: { code: Schema.String } },
  ({ code }) =>
    Effect.uninterruptible(
      Effect.tryPromise({
        try: () => navigator.clipboard.writeText(code),
        catch: () => "clipboard-error" as const
      })
    ).pipe(
      Effect.match({
        onSuccess: () => AppMessage.CopiedCode({ ok: true }),
        onFailure: () => AppMessage.CopiedCode({ ok: false })
      })
    )
)

const copyLabel = (copied: boolean | null): string => {
  if (copied === true) return "Copied"
  if (copied === false) return "Copy failed"
  return "Copy code"
}

const copyAnnouncement = (copied: boolean | null, code: string): string => {
  if (copied === true) return `Copied preset code ${code} to clipboard.`
  if (copied === false) return "Could not copy preset code to clipboard."
  return ""
}

const searchOf = (spec: PresetSpec, mode: Mode): string =>
  `?preset=${codeOf(spec)}&mode=${mode}`

export const AppPropsSchema = Schema.Struct({
  spec: SpecSchema,
  mode: ModeSchema,
  notice: Schema.NullOr(Schema.String)
})
export type AppProps = typeof AppPropsSchema.Type

export const App = Html.component({
  name: "App",
  props: AppPropsSchema,
  model: Schema.Struct({
    spec: SpecSchema,
    mode: ModeSchema,
    notice: Schema.NullOr(Schema.String),
    auditOpen: Schema.Boolean,
    copied: Schema.NullOr(Schema.Boolean)
  }),
  message: AppMessage
}).make({
  init: ($) => ({
    spec: $.props.spec,
    mode: $.props.mode,
    notice: $.props.notice,
    auditOpen: false,
    copied: null
  }),
  update: {
    PickedStyle: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, style: value }
      return $.evolve({ spec, notice: null, copied: null }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedBase: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, baseColor: value }
      return $.evolve({ spec, notice: null, copied: null }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedAccent: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, accent: value }
      return $.evolve({ spec, notice: null, copied: null }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedRadius: ($, { value }) => {
      const spec: PresetSpec = { ...$.model.spec, radius: value }
      return $.evolve({ spec, notice: null, copied: null }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf(spec, $.model.mode) }))
      )
    },
    PickedMode: ($, { mode }) =>
      $.evolve({ mode, notice: null, copied: null }).run(
        Command.asNoop(WriteUrl.make({ search: searchOf($.model.spec, mode) }))
      ),
    ClickedCopy: ($) =>
      $.evolve({ copied: null }).run(
        CopyCode.make({ code: codeOf($.model.spec) })
      ),
    CopiedCode: ($, { ok }) => $.evolve({ copied: ok }),
    SetAuditOpen: ($, { open }) => $.evolve({ auditOpen: open }),
    ViewportChanged: ($, { desktop }) =>
      desktop && $.model.auditOpen ? $.evolve({ auditOpen: false }) : $.model,
    DismissedNotice: ($) => $.evolve({ notice: null })
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(min-width: 64rem)", (desktop) =>
      AppMessage.ViewportChanged({ desktop })
    )
  ],
  head: ({ model }) => [
    HtmlHead.htmlClass(model.mode === "dark" ? ["dark"] : [])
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
        .class("grid min-w-0 gap-2")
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

    const codeCopyRow = h.div.class("grid w-full min-w-0 gap-2").children(
      h.code
        .class(
          "bg-muted text-foreground block min-w-0 truncate rounded-md px-2.5 py-1.5 font-mono text-xs select-all"
        )
        .attr("title", code)
        .children(code),
      Button(h, {
        variant: "outline",
        size: "sm",
        class: "w-full",
        onPress: AppMessage.ClickedCopy()
      }).children(copyLabel(model.copied))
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
                      "bg-card text-card-foreground border-border fixed inset-x-0 bottom-0 z-50 flex max-h-[75dvh] flex-col overflow-hidden rounded-t-2xl border-t shadow-2xl outline-none lg:hidden"
                    )
                  )
                  .children(
                    h.div
                      .class(
                        "bg-card border-border shrink-0 border-b px-4 pt-3 pb-2.5"
                      )
                      .children(
                        h.div
                          .class(
                            "bg-muted-foreground/30 mx-auto mb-2.5 h-1 w-10 rounded-full"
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
                                  .children(`Contrast audit (${model.mode})`),
                                auditSummaryBadge(audit, false)
                              ),
                            dialog
                              .close(h.button)
                              .attr("aria-label", "Close contrast audit")
                              .class(
                                "text-muted-foreground hover:text-foreground inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              )
                              .children("Close")
                          )
                      ),
                    dialog
                      .initialFocus(
                        h.div
                          .attrs({
                            id: "mobile-audit-list",
                            role: "region",
                            "aria-label": "Contrast audit pairs",
                            tabindex: "0"
                          })
                          .class(
                            "overflow-y-auto overscroll-contain px-4 pt-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:-outline-offset-2"
                          )
                          .attr(
                            "style",
                            "padding-bottom:calc(1.25rem + env(safe-area-inset-bottom, 0px))"
                          )
                      )
                      .children(auditRows(audit))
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

    const liveAnnouncement = h.div
      .attrs({ role: "status", "aria-live": "polite" })
      .class("sr-only")
      .children(copyAnnouncement(model.copied, code))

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
              "mx-auto grid max-w-[1600px] gap-6 p-4 lg:grid-cols-[296px_minmax(0,1fr)_360px] lg:items-start lg:p-6"
            )
            .children(
              noticeBanner,
              h.aside
                .attr("aria-label", "Theme controls")
                .class(
                  "bg-card border-border min-w-0 rounded-xl border p-4 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto lg:overscroll-contain"
                )
                .children(
                  h.div
                    .class("mb-5 grid gap-1.5")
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
                  h.div.class("grid min-w-0 gap-5").children(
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
                .class("grid min-w-0 gap-4 outline-none")
                .children(
                  Gallery(h, {
                    key: "gallery",
                    props: {
                      columns:
                        "@container grid gap-5 [&>*]:min-w-0 sm:grid-cols-2"
                    }
                  })
                ),
              h.aside
                .attrs({
                  id: "desktop-audit",
                  tabindex: "0",
                  "aria-label": "Contrast audit",
                  "data-final-focus": "mobile-audit-drawer"
                })
                .class(
                  "bg-card border-border hidden rounded-xl border p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:-outline-offset-2 lg:sticky lg:top-6 lg:block lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto lg:overscroll-contain"
                )
                .children(
                  auditHeader(audit, model.mode, true),
                  h.div.class("mt-3").children(auditRows(audit))
                )
            ),
          Toaster(h, toastProvider)
        )
    })
  }
})
