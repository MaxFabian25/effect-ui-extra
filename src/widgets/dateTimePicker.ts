import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import * as Schema from "effect/Schema"
import { firstDayOfWeek, parsePlainDate } from "../direct/dateLocale.js"
import { parseTimeString, TimeInput } from "./timeInput.js"

export interface ParsedDateTime {
  readonly date: string
  readonly time: string
}

/** Splits an ISO local datetime string (`YYYY-MM-DDTHH:mm[:ss]`) into validated date and time parts. */
export const parseDateTimeString = (
  raw: string
): ParsedDateTime | undefined => {
  const [, date, time] =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)$/.exec(raw.trim()) ?? []
  if (date === undefined || time === undefined) return undefined
  if (parsePlainDate(date) === undefined) return undefined
  if (parseTimeString(time) === undefined) return undefined
  return { date, time }
}

export const formatDateTimeString = (date: string, time: string): string =>
  `${date}T${time}`

const NOTHING_CHOSEN: ParsedDateTime = { date: "", time: "09:00" }

const shownParts = (value: string, pending: ParsedDateTime): ParsedDateTime =>
  parseDateTimeString(value) ?? pending

export const DateTimePickerProps = Schema.Struct({
  label: Schema.String,
  /** `YYYY-MM-DDTHH:mm[:ss]`. Any other value, such as `""`, shows an empty date. */
  value: Schema.String,
  locale: Schema.optional(Schema.String),
  hourCycle: Schema.optional(Schema.Literals([12, 24])),
  granularity: Schema.optional(Schema.Literals(["minute", "second"])),
  disabled: Schema.optional(Schema.Boolean),
  idPrefix: Schema.optional(Schema.String)
})
export type DateTimePickerProps = typeof DateTimePickerProps.Type

export const DateTimePickerEvents = UiSchema.TaggedEnum({
  ValueChanged: { value: Schema.String }
})
export type DateTimePickerEvents = typeof DateTimePickerEvents.Type

const DateTimePickerMsg = UiSchema.TaggedEnum({
  DateChanged: { date: Schema.String },
  TimeChanged: { time: Schema.String },
  ValueReplaced: {}
})

/**
 * Combines a native date input and `TimeInput` spinbuttons into one local
 * datetime value, with locale-specific week-start metadata. While no date is
 * chosen, the picker keeps a changed time itself and emits nothing. Choosing a
 * date then emits it with the time that the picker shows, 09:00 by default. A
 * date that the parent doesn't store stays visible until the user changes it or
 * the parent passes another `value`.
 */
export const DateTimePicker = Html.component({
  name: "DateTimePicker",
  props: DateTimePickerProps,
  model: Schema.Struct({
    /** What the user chose while `value` holds no date. A date stays here when the parent refuses it. */
    pending: Schema.Struct({ date: Schema.String, time: Schema.String })
  }),
  message: DateTimePickerMsg,
  events: DateTimePickerEvents
}).make({
  init: () => ({ pending: NOTHING_CHOSEN }),
  onPropsChange: (props, previous) =>
    props.value === previous.value
      ? undefined
      : DateTimePickerMsg.ValueReplaced(),
  update: {
    DateChanged: ($, { date }) => {
      if ($.props.disabled) return $.model
      const { time } = shownParts($.props.value, $.model.pending)
      if (parsePlainDate(date) === undefined) {
        // A cleared field drops a refused date, but not the date in `value`.
        return parseDateTimeString($.props.value) === undefined
          ? $.evolve({ pending: { date: "", time } })
          : $.model
      }
      return $.evolve({ pending: { date, time } }).emit(
        DateTimePickerEvents.ValueChanged({
          value: formatDateTimeString(date, time)
        })
      )
    },
    TimeChanged: ($, { time }) => {
      if ($.props.disabled) return $.model
      const { date } = shownParts($.props.value, $.model.pending)
      const next = $.evolve({ pending: { date, time } })
      if (date === "") return next
      return next.emit(
        DateTimePickerEvents.ValueChanged({
          value: formatDateTimeString(date, time)
        })
      )
    },
    ValueReplaced: ($) => $.evolve({ pending: NOTHING_CHOSEN })
  },
  view: (h, model) => {
    const p = h.props
    const shown = shownParts(p.value, model.pending)
    const prefix = p.idPrefix ?? "datetime"
    const weekStart = firstDayOfWeek(p.locale ?? "en-US")

    return h.div
      .attrs({
        role: "group",
        "aria-label": p.label,
        "data-datetime-picker": "",
        "data-first-day-of-week": String(weekStart)
      })
      .children(
        h.input
          .attrs({
            id: `${prefix}-date`,
            type: "date",
            "aria-label": `${p.label} date`,
            ...(p.disabled ? { disabled: "" } : {})
          })
          .value(shown.date)
          .on("input", ({ value }) =>
            DateTimePickerMsg.DateChanged({ date: value })
          ),
        TimeInput(h, {
          props: {
            label: `${p.label} time`,
            value: shown.time,
            hourCycle: p.hourCycle,
            granularity: p.granularity,
            disabled: p.disabled,
            idPrefix: `${prefix}-time`
          },
          onEmit: {
            ValueChanged: ({ value }) =>
              DateTimePickerMsg.TimeChanged({ time: value })
          }
        })
      )
  }
})
