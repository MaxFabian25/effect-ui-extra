import { Clock, Effect, Layer, Match, Predicate, Schema } from "effect"
import type { Scope } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import type { Play } from "effect/ui/testing"
import {
  A11yFocus,
  auditAccessibleNames,
  auditMarkup,
  auditPattern
} from "effect-ui-extra/a11y"
import type { ApgPattern } from "effect-ui-extra/a11y"
import { Toaster, ToastProvider } from "@/components/ui/sonner"
import type {
  A11yReport,
  A11yViolationItem,
  ComponentA11yResult
} from "./a11yTypes.ts"
import {
  BrokenRadioGroupSpecimen,
  ButtonSpecimen,
  CardSpecimen,
  CheckboxSpecimen,
  CleanRadioGroupSpecimen,
  ComboboxSpecimen,
  DialogSpecimen,
  DropdownMenuSpecimen,
  GALLERY_SPECIMENS,
  InputSpecimen,
  MenubarSpecimen,
  SelectSpecimen,
  SliderSpecimen,
  SwitchSpecimen,
  TabsSpecimen,
  ToastTriggerSpecimen
} from "./specimens.ts"
import type { SpecimenMeta } from "./specimens.ts"

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr"
])

const escapeAttr = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")

const escapeText = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const serializeTestElement = (node: TestHost.TestElement): string => {
  const attrs = Object.entries(node.attrs)
    .map(([name, value]) =>
      value === "" ? ` ${name}` : ` ${name}="${escapeAttr(value)}"`
    )
    .join("")
  if (VOID_TAGS.has(node.tag.toLowerCase())) {
    return `<${node.tag}${attrs}>`
  }
  const children = node.children
    .map((child) =>
      Predicate.isTagged(child, "Text")
        ? escapeText(child.text)
        : serializeTestElement(child)
    )
    .join("")
  return `<${node.tag}${attrs}>${children}</${node.tag}>`
}

const EmptyMessage = UiSchema.TaggedEnum({
  Noop: {}
})

/**
 * Wraps the shared `ToastTriggerSpecimen` in `ToastProvider` + `Toaster`
 * (mirroring `App.ts`) so the live audit exercises clicking "Show toast"
 * and checks the actual rendered toast markup and accessible names.
 */
const ToastAuditHarness = Html.component({
  name: "AuditToastHarness",
  model: Schema.Null,
  message: EmptyMessage
}).make({
  init: () => null,
  update: { Noop: () => null },
  view: (h) =>
    ToastProvider(h, {
      props: { limit: 3 },
      view: (toastProvider) =>
        h.div.children(
          ToastTriggerSpecimen(h, { key: "toast", props: {} }),
          Toaster(h, toastProvider)
        )
    })
})

export const auditSpecimen = <Model, Msg, Events, Props>(entry: {
  readonly id: string
  readonly label: string
  readonly pattern: ApgPattern | null
  readonly apgNote: string | null
  readonly mount: Effect.Effect<
    HtmlPlay.HtmlPlay<Model, Msg, Events, Props>,
    Play.StepError,
    TestHost.TestHost | Scope.Scope
  >
  readonly beforeAudit?: (
    play: HtmlPlay.HtmlPlay<Model, Msg, Events, Props>
  ) => Effect.Effect<void, Play.StepError, TestHost.TestHost>
}): Effect.Effect<ComponentA11yResult, string> => {
  const AuditLayer = Layer.mergeAll(TestHost.layer(), A11yFocus.layer)
  return Effect.gen(function* () {
    const play = yield* entry.mount
    if (entry.beforeAudit !== undefined) {
      yield* entry.beforeAudit(play)
    }
    const apgViolations =
      entry.pattern === null ? [] : yield* auditPattern(play, entry.pattern)
    const nameViolations = yield* auditAccessibleNames(play)
    const markupViolations = auditMarkup(
      serializeTestElement(play.root.container)
    )
    const violations: Array<A11yViolationItem> = [
      ...apgViolations.map((v) => ({
        check: "apg" as const,
        rule: v.rule,
        message: v.message
      })),
      ...nameViolations.map((v) => ({
        check: "names" as const,
        rule: v.rule,
        message: v.message
      })),
      ...markupViolations.map((v) => ({
        check: "markup" as const,
        rule: v.rule,
        message: v.message
      }))
    ]
    return {
      id: entry.id,
      label: entry.label,
      pattern: entry.pattern,
      apgNote: entry.apgNote,
      apgCount: apgViolations.length,
      namesCount: nameViolations.length,
      markupCount: markupViolations.length,
      violations
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(AuditLayer),
    Effect.mapError((cause) => `${entry.label}: ${String(cause)}`)
  )
}

const auditEntry = (
  meta: SpecimenMeta,
  plantedDefect: boolean
): Effect.Effect<ComponentA11yResult, string> => {
  const audit = <Model, Msg, Events, Props>(
    mount: Parameters<
      typeof auditSpecimen<Model, Msg, Events, Props>
    >[0]["mount"]
  ) => auditSpecimen({ ...meta, mount })
  return Match.value(meta.id).pipe(
    Match.when("button", () => audit(HtmlPlay.make(ButtonSpecimen, {}))),
    Match.when("card", () => audit(HtmlPlay.make(CardSpecimen, {}))),
    Match.when("input", () => audit(HtmlPlay.make(InputSpecimen, {}))),
    Match.when("checkbox", () => audit(HtmlPlay.make(CheckboxSpecimen, {}))),
    Match.when("switch", () => audit(HtmlPlay.make(SwitchSpecimen, {}))),
    Match.when("radio-group", () =>
      plantedDefect
        ? audit(HtmlPlay.make(BrokenRadioGroupSpecimen, {}))
        : audit(HtmlPlay.make(CleanRadioGroupSpecimen, {}))
    ),
    Match.when("tabs", () => audit(HtmlPlay.make(TabsSpecimen, {}))),
    Match.when("select", () => audit(HtmlPlay.make(SelectSpecimen, {}))),
    Match.when("combobox", () => audit(HtmlPlay.make(ComboboxSpecimen, {}))),
    Match.when("slider", () => audit(HtmlPlay.make(SliderSpecimen, {}))),
    Match.when("dialog", () => audit(HtmlPlay.make(DialogSpecimen, {}))),
    Match.when("dropdown-menu", () =>
      audit(HtmlPlay.make(DropdownMenuSpecimen, {}))
    ),
    Match.when("menubar", () => audit(HtmlPlay.make(MenubarSpecimen, {}))),
    Match.when("toast", () =>
      auditSpecimen({
        ...meta,
        mount: HtmlPlay.make(ToastAuditHarness, {}),
        beforeAudit: (play) =>
          Effect.gen(function* () {
            yield* play.click(Locator.text("Show toast", { exact: true }))
            const html = serializeTestElement(play.root.container)
            if (!html.includes("Preset saved")) {
              return yield* Effect.die(
                new Error("Expected Show toast click to render a live toast")
              )
            }
          })
      })
    ),
    Match.when("badge", () =>
      Effect.fail("Non-interactive Badge specimen is not audited")
    ),
    Match.exhaustive
  )
}

/**
 * Runs `effect-ui-extra/a11y`'s real APG pattern, accessible-name, and markup
 * checks inside the browser on the exact shared specimens mounted in `Gallery.ts`.
 * When `plantedDefect` is true, audits `BrokenRadioGroupSpecimen` (the #21 defect)
 * instead of `CleanRadioGroupSpecimen`.
 */
export const runLiveA11yAudit = (options: {
  readonly plantedDefect: boolean
}): Effect.Effect<A11yReport, string> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const audited = GALLERY_SPECIMENS.filter((entry) => entry.audited)
    const results: Array<ComponentA11yResult> = []
    for (const meta of audited) {
      results.push(yield* auditEntry(meta, options.plantedDefect))
    }
    const finishedAt = yield* Clock.currentTimeMillis
    const totalViolations = results.reduce(
      (sum, row) => sum + row.violations.length,
      0
    )
    return {
      results,
      totalViolations,
      durationMs: Math.max(0, finishedAt - startedAt)
    }
  })
