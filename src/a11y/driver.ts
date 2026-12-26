import { Locator } from "effect/ui/testing"
import type { Play } from "effect/ui/testing"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import {
  describeNode,
  getAttr,
  getParent,
  getTag,
  isDomElement,
  isHardDisabled,
  isTestElement
} from "./aria.js"
import { FocusTracker } from "./focus.js"
import type { FocusTrackerService } from "./focus.js"
import type {
  A11yDriver,
  A11yTarget,
  AnyHtmlPlay,
  DomTarget,
  KeyModifiers,
  NodeLike
} from "./types.js"

const isDomTarget = (target: A11yTarget): target is DomTarget =>
  typeof target === "object" &&
  target !== null &&
  "container" in target &&
  isDomElement(target.container)

const isPlayTarget = (target: A11yTarget): target is AnyHtmlPlay =>
  typeof target === "object" &&
  target !== null &&
  "root" in target &&
  typeof target.keydown === "function"

const exactLocator = (root: NodeLike, node: NodeLike): Locator.Locator =>
  Locator.make(
    describeNode(root, node),
    <N extends Locator.Node>(searchRoot: N): ReadonlyArray<N> =>
      Locator.elements(searchRoot).filter((el) => Object.is(el, node))
  )

const preventsDefault = (
  node: NodeLike,
  event: "keydown" | "keyup"
): boolean => {
  if (!isTestElement(node)) return false
  for (
    let at: NodeLike | undefined = node;
    at !== undefined;
    at = getParent(at)
  ) {
    if (!isTestElement(at)) continue
    if (Object.hasOwn(at.handlers, event)) {
      const how = at.eventOptions[event]?.preventDefault
      return how === true || how === "always"
    }
  }
  return false
}

const isNativeButton = (node: NodeLike): boolean => {
  const tag = getTag(node)
  if (tag === "button") return !isHardDisabled(node)
  if (tag === "input") {
    const type = (getAttr(node, "type") ?? "").toLowerCase()
    return (
      !isHardDisabled(node) &&
      (type === "button" || type === "submit" || type === "reset")
    )
  }
  return false
}

/** Elements that a browser clicks for Enter. */
const isEnterClicked = (node: NodeLike): boolean => {
  const tag = getTag(node)
  return (
    isNativeButton(node) ||
    tag === "summary" ||
    ((tag === "a" || tag === "area") && getAttr(node, "href") !== undefined)
  )
}

/** Elements that a browser clicks when Space is released. */
const isSpaceClicked = (node: NodeLike): boolean =>
  isNativeButton(node) || getTag(node) === "summary"

const isNativeCheckbox = (node: NodeLike): boolean =>
  getTag(node) === "input" &&
  (getAttr(node, "type") ?? "").toLowerCase() === "checkbox" &&
  !isHardDisabled(node)

const makePlayDriver = (
  play: AnyHtmlPlay,
  tracker: FocusTrackerService | undefined
): A11yDriver => {
  let localActive: NodeLike | undefined = undefined
  let spaceDown: NodeLike | undefined = undefined

  const activeElement = (): NodeLike | undefined =>
    tracker?.activeElement() ?? localActive

  const runStep = (
    step: Effect.Effect<void, Play.StepError, never>
  ): Effect.Effect<{ readonly reached: boolean; readonly handled: boolean }> =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(step)
      if (Exit.isFailure(exit)) {
        return { reached: false, handled: false }
      }
      const ignored = yield* Effect.exit(play.expectIgnored())
      return { reached: true, handled: Exit.isFailure(ignored) }
    })

  const click = (node: NodeLike): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const loc = exactLocator(play.root.container, node)
      const res = yield* runStep(play.click(loc))
      if (res.reached) return res.handled
      return false
    })

  const keyboardClick = (node: NodeLike): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const loc = exactLocator(play.root.container, node)
      const res = yield* runStep(
        play.fire(loc, "click", {
          button: 0,
          x: 0,
          y: 0,
          shift: false,
          ctrl: false,
          alt: false,
          meta: false,
          pointerId: -1,
          pointerType: ""
        })
      )
      return res.reached && res.handled
    })

  const focus = (node: NodeLike): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      localActive = node
      if (tracker !== undefined && isTestElement(node)) {
        const prev = tracker.activeElement()
        if (prev !== undefined && prev !== node) {
          yield* runStep(play.blur(exactLocator(play.root.container, prev)))
        }
        tracker.focus(node)
      }
      const loc = exactLocator(play.root.container, node)
      const res = yield* runStep(play.focus(loc))
      return res.reached
    })

  const keydown = (
    node: NodeLike,
    key: string,
    modifiers?: KeyModifiers
  ): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const loc = exactLocator(play.root.container, node)
      const willPrevent = preventsDefault(node, "keydown")
      const before = activeElement()
      const details =
        modifiers === undefined
          ? undefined
          : {
              shift: modifiers.shift ?? false,
              ctrl: modifiers.ctrl ?? false,
              alt: modifiers.alt ?? false,
              meta: modifiers.meta ?? false
            }
      const res = yield* runStep(play.keydown(loc, key, details))
      const prevented = res.handled && willPrevent
      spaceDown = key === " " && !prevented ? node : undefined
      // Enter clicks what has the focus after the press
      if (
        key === "Enter" &&
        !prevented &&
        activeElement() === before &&
        isEnterClicked(node)
      ) {
        const clicked = yield* keyboardClick(node)
        if (clicked) return true
      }
      return res.handled
    })

  const keyup = (
    node: NodeLike,
    key: string,
    modifiers?: KeyModifiers
  ): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const loc = exactLocator(play.root.container, node)
      const willPrevent = preventsDefault(node, "keyup")
      const pressed = key === " " && spaceDown === node
      spaceDown = undefined
      const res = yield* runStep(
        play.fire(loc, "keyup", {
          key,
          shift: modifiers?.shift ?? false,
          ctrl: modifiers?.ctrl ?? false,
          alt: modifiers?.alt ?? false,
          meta: modifiers?.meta ?? false,
          composing: false,
          repeat: false,
          editable: false,
          selectionStart: null,
          selectionEnd: null
        })
      )
      if (pressed && !(res.handled && willPrevent)) {
        if (isSpaceClicked(node)) yield* keyboardClick(node)
        else if (isNativeCheckbox(node)) yield* click(node)
      }
      return res.handled
    })

  return {
    kind: "testhost",
    root: () => play.root.container,
    activeElement,
    click,
    focus,
    keydown,
    keyup
  }
}

const defaultDomSettle: Effect.Effect<void> = Effect.sleep("25 millis")

const makeDomDriver = (
  container: globalThis.Element,
  settle: Effect.Effect<void>
): A11yDriver => {
  const doc = container.ownerDocument
  let spaceDown: NodeLike | undefined = undefined

  const keyboardClick = (node: globalThis.Element): Effect.Effect<void> =>
    Effect.suspend(() => {
      node.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
          detail: 0,
          button: 0
        })
      )
      return settle
    })

  const click = (node: NodeLike): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (!isDomElement(node) || isHardDisabled(node)) return false
      const PointerCtor =
        typeof PointerEvent !== "undefined" ? PointerEvent : MouseEvent
      node.dispatchEvent(
        new PointerCtor("pointerdown", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0
        })
      )
      node.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0
        })
      )
      yield* settle
      node.dispatchEvent(
        new PointerCtor("pointerup", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0
        })
      )
      node.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0
        })
      )
      node.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          composed: true,
          detail: 1,
          button: 0
        })
      )
      yield* settle
      return true
    })

  const focus = (node: NodeLike): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (!isDomElement(node) || isHardDisabled(node)) return false
      if (typeof HTMLElement !== "undefined" && node instanceof HTMLElement) {
        node.focus()
      }
      yield* settle
      return doc.activeElement === node
    })

  const keydown = (
    node: NodeLike,
    key: string,
    modifiers?: KeyModifiers
  ): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (!isDomElement(node)) return false
      const before = doc.activeElement
      const event = new KeyboardEvent("keydown", {
        key,
        code: key === " " ? "Space" : key,
        bubbles: true,
        cancelable: true,
        composed: true,
        shiftKey: modifiers?.shift ?? false,
        ctrlKey: modifiers?.ctrl ?? false,
        altKey: modifiers?.alt ?? false,
        metaKey: modifiers?.meta ?? false
      })
      node.dispatchEvent(event)
      const focusMoved = doc.activeElement !== before
      yield* settle
      spaceDown = key === " " && !event.defaultPrevented ? node : undefined
      // Enter clicks what has the focus after the press
      if (
        key === "Enter" &&
        !event.defaultPrevented &&
        !focusMoved &&
        isEnterClicked(node)
      ) {
        yield* keyboardClick(node)
        return true
      }
      return event.defaultPrevented
    })

  const keyup = (
    node: NodeLike,
    key: string,
    modifiers?: KeyModifiers
  ): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (!isDomElement(node)) return false
      const pressed = key === " " && spaceDown === node
      spaceDown = undefined
      const event = new KeyboardEvent("keyup", {
        key,
        code: key === " " ? "Space" : key,
        bubbles: true,
        cancelable: true,
        composed: true,
        shiftKey: modifiers?.shift ?? false,
        ctrlKey: modifiers?.ctrl ?? false,
        altKey: modifiers?.alt ?? false,
        metaKey: modifiers?.meta ?? false
      })
      node.dispatchEvent(event)
      yield* settle
      if (
        pressed &&
        !event.defaultPrevented &&
        (isSpaceClicked(node) || isNativeCheckbox(node))
      ) {
        yield* keyboardClick(node)
        return true
      }
      return event.defaultPrevented
    })

  return {
    kind: "dom",
    root: () => container,
    activeElement: () => doc.activeElement ?? undefined,
    click,
    focus,
    keydown,
    keyup
  }
}

export const resolveDriver = (
  target: A11yTarget,
  settleOverride?: Effect.Effect<void>
): Effect.Effect<A11yDriver> =>
  Effect.gen(function* () {
    if (isPlayTarget(target)) {
      const tracker = Option.getOrUndefined(
        yield* Effect.serviceOption(FocusTracker)
      )
      return makePlayDriver(target, tracker)
    }
    if (isDomTarget(target)) {
      return makeDomDriver(
        target.container,
        settleOverride ?? target.settle ?? defaultDomSettle
      )
    }
    return makeDomDriver(target, settleOverride ?? defaultDomSettle)
  })
