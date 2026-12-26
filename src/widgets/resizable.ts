import { UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { resolveDir } from "./internal.js"

export const PaneSpec = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  minSize: Schema.optional(Schema.Finite),
  maxSize: Schema.optional(Schema.Finite),
  collapsible: Schema.optional(Schema.Boolean),
  collapsedSize: Schema.optional(Schema.Finite)
})
export type PaneSpec = typeof PaneSpec.Type

export const ResizableProps = Schema.Struct({
  panes: Schema.Array(PaneSpec),
  sizes: Schema.Array(Schema.Finite),
  orientation: Schema.optional(Schema.Literals(["horizontal", "vertical"])),
  dir: Schema.optional(Schema.Literals(["ltr", "rtl"])),
  step: Schema.optional(Schema.Finite),
  largeStep: Schema.optional(Schema.Finite),
  idPrefix: Schema.optional(Schema.String)
})
export type ResizableProps = typeof ResizableProps.Type

export const ResizableEvents = UiSchema.TaggedEnum({
  Resized: { sizes: Schema.Array(Schema.Finite) }
})
export type ResizableEvents = typeof ResizableEvents.Type

const DragState = Schema.Struct({
  handleIndex: Schema.Finite,
  pointerId: Schema.Finite,
  startPos: Schema.Finite,
  startSizes: Schema.Array(Schema.Finite),
  containerSize: Schema.Finite
})

const ResizableMsg = UiSchema.TaggedEnum({
  Adjusted: { handleIndex: Schema.Finite, delta: Schema.Finite },
  SetEdge: {
    handleIndex: Schema.Finite,
    edge: Schema.Literals(["min", "max"])
  },
  ToggledCollapse: { handleIndex: Schema.Finite },
  DragStarted: {
    handleIndex: Schema.Finite,
    pointerId: Schema.Finite,
    startPos: Schema.Finite
  },
  Measured: { size: Schema.Finite },
  DragMoved: {
    pointerId: Schema.Finite,
    pos: Schema.Finite,
    isRtl: Schema.Boolean
  },
  DragEnded: { pointerId: Schema.optional(Schema.Finite) }
})

const containerRef = Html.ref("ResizableRoot", "div")

const round2 = (n: number): number => Math.round(n * 100) / 100

/** The sizes that the pane before a handle can take beside its neighbour. */
const primaryPaneRange = (
  left: PaneSpec,
  right: PaneSpec,
  pairTotal: number
) => ({
  min: Math.max(left.minSize ?? 5, pairTotal - (right.maxSize ?? 95)),
  max: Math.min(left.maxSize ?? 95, pairTotal - (right.minSize ?? 5))
})

const isCollapsed = (pane?: PaneSpec, size = 50): boolean =>
  pane?.collapsible === true && size <= (pane.collapsedSize ?? 0) + 0.01

/**
 * Pure layout solver for `Resizable` split panes. Adjusts the pair of panes
 * adjacent to `handleIndex` by `deltaPercent` while enforcing `minSize`,
 * `maxSize`, and exact sum preservation.
 */
export const resizePanes = (
  sizes: ReadonlyArray<number>,
  panes: ReadonlyArray<PaneSpec>,
  handleIndex: number,
  deltaPercent: number
): ReadonlyArray<number> => {
  if (handleIndex < 0 || handleIndex >= sizes.length - 1) return sizes
  const leftSpec = panes[handleIndex]
  const rightSpec = panes[handleIndex + 1]
  if (leftSpec === undefined || rightSpec === undefined) return sizes

  const leftCurr = sizes[handleIndex]
  const rightCurr = sizes[handleIndex + 1]
  if (leftCurr === undefined || rightCurr === undefined) return sizes
  const pairTotal = leftCurr + rightCurr

  const { max, min } = primaryPaneRange(leftSpec, rightSpec, pairTotal)
  if (min > pairTotal) return sizes
  const targetLeft = Math.max(min, Math.min(max, leftCurr + deltaPercent))
  const nextLeft = round2(targetLeft)
  const nextRight = round2(pairTotal - nextLeft)

  const out = [...sizes]
  out[handleIndex] = nextLeft
  out[handleIndex + 1] = nextRight
  return out
}

/** `resizePanes`, but a collapsed pane only opens when the handle grows it. */
const moveHandle: typeof resizePanes = (sizes, panes, handleIndex, delta) => {
  const right = handleIndex + 1
  return (delta <= 0 && isCollapsed(panes[handleIndex], sizes[handleIndex])) ||
    (delta >= 0 && isCollapsed(panes[right], sizes[right]))
    ? sizes
    : resizePanes(sizes, panes, handleIndex, delta)
}

/**
 * Accessible WAI-ARIA Window Splitter (`Resizable` split panes).
 *
 * Each handle renders `role="separator"`, `tabindex="0"`, `aria-orientation`
 * perpendicular to the split axis, `aria-valuenow`/`min`/`max`, and
 * `aria-controls` pointing to its primary pane. Supports pointer/touch drag
 * with pointer capture plus Arrow keys (`step`), Shift+Arrow (`largeStep`),
 * `Home` (min), `End` (max), and `Enter` (collapse/restore when `collapsible`).
 */
export const Resizable = Html.component({
  name: "Resizable",
  props: ResizableProps,
  model: Schema.Struct({
    /** Stores pre-collapse size per pane id so Enter restores cleanly. */
    restoredSizes: Schema.Record(Schema.String, Schema.Finite),
    drag: Schema.NullOr(DragState)
  }),
  message: ResizableMsg,
  events: ResizableEvents
}).make({
  init: () => ({ restoredSizes: {}, drag: null }),
  subscriptions: ($) =>
    $.model.drag === null
      ? []
      : [
          HtmlSubscription.onDocument("pointerup", ({ pointerId }) =>
            ResizableMsg.DragEnded({ pointerId })
          ),
          HtmlSubscription.onDocument("pointercancel", ({ pointerId }) =>
            ResizableMsg.DragEnded({ pointerId })
          ),
          HtmlSubscription.onWindow("blur", () => ResizableMsg.DragEnded({}))
        ],
  update: {
    Adjusted: ($, { delta, handleIndex }) => {
      const next = moveHandle($.props.sizes, $.props.panes, handleIndex, delta)
      return $.emit(ResizableEvents.Resized({ sizes: [...next] }))
    },
    SetEdge: ($, { edge, handleIndex }) => {
      const next = moveHandle(
        $.props.sizes,
        $.props.panes,
        handleIndex,
        edge === "min" ? -Infinity : Infinity
      )
      return $.emit(ResizableEvents.Resized({ sizes: [...next] }))
    },
    ToggledCollapse: ($, { handleIndex }) => {
      const leftSpec = $.props.panes[handleIndex]
      const rightSpec = $.props.panes[handleIndex + 1]
      if (
        leftSpec === undefined ||
        rightSpec === undefined ||
        !leftSpec.collapsible
      ) {
        return $.model
      }
      const collapsedSize = leftSpec.collapsedSize ?? 0
      const curr = $.props.sizes[handleIndex] ?? 50
      const pairTotal = curr + ($.props.sizes[handleIndex + 1] ?? 50)

      if (isCollapsed(leftSpec, curr)) {
        const restoreTo =
          $.model.restoredSizes[leftSpec.id] ??
          Math.max(leftSpec.minSize ?? 15, 25)
        const next = resizePanes(
          $.props.sizes,
          $.props.panes,
          handleIndex,
          restoreTo - curr
        )
        return $.emit(ResizableEvents.Resized({ sizes: [...next] }))
      }

      const out = [...$.props.sizes]
      out[handleIndex] = collapsedSize
      out[handleIndex + 1] = round2(pairTotal - collapsedSize)
      return $.evolve({
        restoredSizes: { ...$.model.restoredSizes, [leftSpec.id]: curr }
      }).emit(ResizableEvents.Resized({ sizes: out }))
    },
    DragStarted: ($, { handleIndex, pointerId, startPos }) => {
      const orientation = $.props.orientation ?? "horizontal"
      return $.evolve({
        drag: {
          handleIndex,
          pointerId,
          startPos,
          startSizes: [...$.props.sizes],
          containerSize: 0
        }
      }).run(
        HtmlCommand.measure(containerRef, (rect) =>
          ResizableMsg.Measured({
            size: Option.isSome(rect)
              ? orientation === "horizontal"
                ? rect.value.width
                : rect.value.height
              : 0
          })
        )
      )
    },
    Measured: ($, { size }) =>
      $.model.drag === null
        ? $.model
        : $.evolve({ drag: { ...$.model.drag, containerSize: size } }),
    DragMoved: ($, { isRtl, pointerId, pos }) => {
      const drag = $.model.drag
      if (
        drag === null ||
        drag.pointerId !== pointerId ||
        drag.containerSize <= 0
      ) {
        return $.model
      }
      const orientation = $.props.orientation ?? "horizontal"
      const sign = orientation === "horizontal" && isRtl ? -1 : 1
      const deltaPercent =
        (((pos - drag.startPos) * sign) / drag.containerSize) * 100
      const next = moveHandle(
        drag.startSizes,
        $.props.panes,
        drag.handleIndex,
        deltaPercent
      )
      return $.emit(ResizableEvents.Resized({ sizes: [...next] }))
    },
    DragEnded: ($, { pointerId }) =>
      $.model.drag !== null &&
      (pointerId === undefined || $.model.drag.pointerId === pointerId)
        ? $.evolve({ drag: null })
        : $.model
  },
  view: (h, model) => {
    const p = h.props
    const orientation = p.orientation ?? "horizontal"
    const separatorOrientation =
      orientation === "horizontal" ? "vertical" : "horizontal"
    const step = p.step ?? 5
    const largeStep = p.largeStep ?? 15
    const prefix = p.idPrefix ?? "resizable"

    const children = []
    for (let i = 0; i < p.panes.length; i++) {
      const pane = p.panes[i]
      if (pane === undefined) continue
      const size = p.sizes[i] ?? 50
      const paneId = `${prefix}-pane-${pane.id}`
      children.push(
        h.div
          .key(`pane-${pane.id}`)
          .attrs({
            id: paneId,
            "data-pane": pane.id,
            "data-size": String(size),
            style: `flex:${size} 1 0%;min-width:0;min-height:0`
          })
          .children(pane.label)
      )

      const nextPane = p.panes[i + 1]
      if (nextPane !== undefined) {
        const nextSize = p.sizes[i + 1] ?? 50
        const range = primaryPaneRange(pane, nextPane, size + nextSize)
        const min = pane.collapsible ? (pane.collapsedSize ?? 0) : range.min
        const isDragging = model.drag?.handleIndex === i

        children.push(
          h.div
            .key(`handle-${i}`)
            .attrs({
              role: "separator",
              tabindex: "0",
              "aria-label": `Resize ${pane.label}`,
              "aria-orientation": separatorOrientation,
              "aria-valuenow": String(round2(size)),
              "aria-valuemin": String(round2(Math.min(min, size))),
              "aria-valuemax": String(round2(Math.max(range.max, size))),
              "aria-controls": paneId,
              "data-resize-handle": String(i),
              "data-resizable-handle": String(i),
              ...(isDragging ? { "data-dragging": "true" } : {})
            })
            .on(
              "pointerdown",
              ({ button, pointerId, x, y }) =>
                button === 0
                  ? ResizableMsg.DragStarted({
                      handleIndex: i,
                      pointerId,
                      startPos: orientation === "horizontal" ? x : y
                    })
                  : undefined,
              { capturePointer: true, preventDefault: true }
            )
            .on("pointermove", ({ pointerId, x, y }) =>
              model.drag !== null && model.drag.pointerId === pointerId
                ? ResizableMsg.DragMoved({
                    pointerId,
                    pos: orientation === "horizontal" ? x : y,
                    isRtl: resolveDir(p.dir) === "rtl"
                  })
                : undefined
            )
            .on("pointerup", ({ pointerId }) =>
              ResizableMsg.DragEnded({ pointerId })
            )
            .on("pointercancel", ({ pointerId }) =>
              ResizableMsg.DragEnded({ pointerId })
            )
            .on(
              "keydown",
              ({ key, shift }) => {
                const isRtl = resolveDir(p.dir) === "rtl"
                const incKey =
                  orientation === "horizontal"
                    ? isRtl
                      ? "ArrowLeft"
                      : "ArrowRight"
                    : "ArrowDown"
                const decKey =
                  orientation === "horizontal"
                    ? isRtl
                      ? "ArrowRight"
                      : "ArrowLeft"
                    : "ArrowUp"
                const delta = shift ? largeStep : step
                if (key === incKey) {
                  return ResizableMsg.Adjusted({ handleIndex: i, delta })
                }
                if (key === decKey) {
                  return ResizableMsg.Adjusted({
                    handleIndex: i,
                    delta: -delta
                  })
                }
                if (key === "Home") {
                  return ResizableMsg.SetEdge({ handleIndex: i, edge: "min" })
                }
                if (key === "End") {
                  return ResizableMsg.SetEdge({ handleIndex: i, edge: "max" })
                }
                if (key === "Enter" && pane.collapsible) {
                  return ResizableMsg.ToggledCollapse({ handleIndex: i })
                }
                return undefined
              },
              { preventDefault: true }
            )
        )
      }
    }

    return h.div
      .ref(containerRef)
      .attrs({
        ...(p.dir !== undefined ? { dir: p.dir } : {}),
        "data-resizable": "",
        "data-orientation": orientation,
        style: `display:flex;flex-direction:${orientation === "horizontal" ? "row" : "column"}`
      })
      .children(...children)
  }
})
