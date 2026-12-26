const TABBABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]:not([contenteditable='false'])",
  "details > summary:first-of-type",
  "[tabindex]"
].join(",")

const FORM_CONTROL_TAGS = new Set(["button", "input", "select", "textarea"])

const isDisabledByFieldset = (el: HTMLElement): boolean => {
  if (!FORM_CONTROL_TAGS.has(el.tagName.toLowerCase())) return false
  let cur: HTMLElement | null = el.parentElement
  while (cur !== null) {
    if (
      cur.tagName.toLowerCase() === "fieldset" &&
      cur.hasAttribute("disabled")
    ) {
      const firstLegend = Array.from(cur.children).find(
        (child) => child.tagName.toLowerCase() === "legend"
      )
      if (firstLegend === undefined || !firstLegend.contains(el)) {
        return true
      }
    }
    cur = cur.parentElement
  }
  return false
}

const isHiddenOrInert = (el: HTMLElement): boolean => {
  const view = el.ownerDocument?.defaultView
  const styleOf = (node: HTMLElement): CSSStyleDeclaration | undefined =>
    typeof view?.getComputedStyle === "function"
      ? view.getComputedStyle(node)
      : node.style
  // Only the element's own value counts: a child can undo an inherited `hidden`.
  const visibility = styleOf(el)?.visibility
  if (visibility === "hidden" || visibility === "collapse") return true
  let prev: HTMLElement | null = null
  let cur: HTMLElement | null = el
  while (cur !== null) {
    if (cur.hasAttribute("hidden") || cur.hasAttribute("inert")) return true
    if (cur.style?.display === "none" || styleOf(cur)?.display === "none") {
      return true
    }
    if (
      prev !== null &&
      cur.tagName.toLowerCase() === "details" &&
      !cur.hasAttribute("open")
    ) {
      const firstSummary = Array.from(cur.children).find(
        (child) => child.tagName.toLowerCase() === "summary"
      )
      if (
        firstSummary === undefined ||
        (prev !== firstSummary && !firstSummary.contains(el))
      ) {
        return true
      }
    }
    prev = cur
    cur = cur.parentElement
  }
  return false
}

/**
 * Returns `true` when `el` is keyboard-reachable via Tab in its current DOM
 * state. It judges each radio button alone; `getTabbables` knows their groups.
 */
export const isTabbable = (el: HTMLElement): boolean => {
  if (isHiddenOrInert(el)) return false
  if (("disabled" in el && el.disabled === true) || isDisabledByFieldset(el))
    return false
  const tabIndexAttr = el.getAttribute("tabindex")
  if (tabIndexAttr !== null) {
    const parsed = Number.parseInt(tabIndexAttr, 10)
    if (Number.isNaN(parsed) || parsed < 0) return false
    return true
  }
  const tag = el.tagName.toLowerCase()
  if (tag === "a" || tag === "area") return el.hasAttribute("href")
  if (tag === "input")
    return el.getAttribute("type")?.toLowerCase() !== "hidden"
  if (
    tag === "button" ||
    tag === "select" ||
    tag === "textarea" ||
    tag === "iframe"
  )
    return true
  if (tag === "audio" || tag === "video") return el.hasAttribute("controls")
  if (tag === "summary")
    return el.parentElement?.tagName.toLowerCase() === "details"
  return (
    el.getAttribute("contenteditable") !== null &&
    el.getAttribute("contenteditable") !== "false"
  )
}

const isNamedRadio = (el: HTMLElement): el is HTMLInputElement =>
  el.tagName.toLowerCase() === "input" &&
  el.getAttribute("type")?.toLowerCase() === "radio" &&
  Boolean(el.getAttribute("name"))

/** Keeps `current` and the one radio button per group at which Tab stops. */
const keepRadioStops = (
  sorted: ReadonlyArray<HTMLElement>,
  current: HTMLElement | null
): ReadonlyArray<HTMLElement> =>
  sorted.filter((el) => {
    if (!isNamedRadio(el)) return true
    const group = sorted
      .filter(isNamedRadio)
      .filter((radio) => radio.name === el.name && radio.form === el.form)
    const stop =
      group.find((radio) => radio.checked) ??
      group.find((radio) => radio === current) ??
      group[0]
    return el === stop || el === current
  })

const sortTabbables = (root: ParentNode): ReadonlyArray<HTMLElement> => {
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)
  )
  const valid = candidates.filter(isTabbable)
  const positive: Array<{
    readonly el: HTMLElement
    readonly idx: number
    readonly order: number
  }> = []
  const regular: Array<HTMLElement> = []

  valid.forEach((el, order) => {
    const raw = el.getAttribute("tabindex")
    const parsed = raw !== null ? Number.parseInt(raw, 10) : 0
    if (!Number.isNaN(parsed) && parsed > 0) {
      positive.push({ el, idx: parsed, order })
    } else {
      regular.push(el)
    }
  })

  positive.sort((a, b) => (a.idx !== b.idx ? a.idx - b.idx : a.order - b.order))
  return [...positive.map((p) => p.el), ...regular]
}

/**
 * Returns every tabbable element inside `root` in W3C Tab order (positive
 * `tabindex` ascending first, then DOM order for `tabindex="0"` and native
 * tabbable elements). A group of radio buttons counts once, with its checked
 * button or, when none is checked, its first one.
 */
export const getTabbables = (root: ParentNode): ReadonlyArray<HTMLElement> =>
  keepRadioStops(sortTabbables(root), null)

/**
 * Finds the next or previous tabbable element relative to `current` inside
 * `root`. From a radio button it leaves the group, or stops first at the checked
 * button of the group when that one lies ahead, as Tab does in Chromium.
 */
export const findNextTabbable = (
  root: ParentNode,
  current: HTMLElement | null,
  direction: "next" | "prev" = "next",
  options?: { readonly wrap?: boolean | undefined }
): HTMLElement | null => {
  const list = keepRadioStops(sortTabbables(root), current)
  const first = list[0]
  const last = list[list.length - 1]
  if (first === undefined || last === undefined) return null
  if (current === null) return direction === "next" ? first : last
  const idx = list.indexOf(current)
  if (idx === -1) return direction === "next" ? first : last
  const delta = direction === "next" ? 1 : -1
  const rawNext = idx + delta
  if (rawNext >= 0 && rawNext < list.length) return list[rawNext] ?? null
  if (options?.wrap === true) {
    return list[(rawNext + list.length) % list.length] ?? null
  }
  return null
}

/**
 * Runs a DOM mutation while preserving focus on an element identified by
 * `resolveTarget` (for list/tree reorders where frameworks move DOM nodes and
 * browsers drop `document.activeElement`).
 */
export const preserveFocusAcrossUpdate = (
  doc: Document,
  mutate: () => void,
  resolveTarget?: () => HTMLElement | null
): boolean => {
  const prev =
    typeof HTMLElement !== "undefined" &&
    doc.activeElement instanceof HTMLElement
      ? doc.activeElement
      : null
  mutate()
  const target = resolveTarget !== undefined ? resolveTarget() : prev
  if (target !== null && doc.contains(target) && doc.activeElement !== target) {
    target.focus({ preventScroll: true })
    return true
  }
  return false
}
