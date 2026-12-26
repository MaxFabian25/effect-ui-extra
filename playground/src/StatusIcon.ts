import type { Html } from "effect/ui/html"

/** A tick for a passed check, otherwise an exclamation mark. */
export const StatusIcon = <Msg>(h: Html.H<Msg>, pass: boolean, size: number) =>
  h.svg
    .attrs({
      viewBox: "0 0 16 16",
      width: String(size),
      height: String(size),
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
