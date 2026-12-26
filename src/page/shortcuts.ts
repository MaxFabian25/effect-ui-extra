import { HtmlKeyboard } from "effect/ui/html"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { Scope } from "effect/Scope"

export type ShortcutPlatform = "mac" | "other"

export interface ShortcutBinding {
  readonly key?: string | undefined
  readonly keys?: readonly [string, ...ReadonlyArray<string>] | undefined
  readonly mod?: boolean | undefined
  readonly ctrl?: boolean | undefined
  readonly alt?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly shift?: boolean | undefined
}

export interface ShortcutMetadata extends ShortcutBinding {
  readonly id: string
  readonly label: string
  readonly group?: string | undefined
  readonly scope?: string | undefined
}

export interface ShortcutConflict {
  readonly signature: string
  readonly scope: string
  readonly ids: ReadonlyArray<string>
}

const displayKey = (key: string, platform: ShortcutPlatform): string => {
  const lower = key.toLowerCase()
  switch (lower) {
    case " ":
    case "space":
      return "Space"
    case "enter":
      return platform === "mac" ? "↵" : "Enter"
    case "escape":
    case "esc":
      return "Esc"
    case "backspace":
      return platform === "mac" ? "⌫" : "Backspace"
    case "delete":
      return platform === "mac" ? "⌦" : "Del"
    case "tab":
      return platform === "mac" ? "⇥" : "Tab"
    case "arrowup":
      return "↑"
    case "arrowdown":
      return "↓"
    case "arrowleft":
      return "←"
    case "arrowright":
      return "→"
    default:
      return key.length === 1 ? key.toUpperCase() : key
  }
}

const ariaKeyToken = (key: string): string => {
  if (key === " ") return "Space"
  if (key === "+") return "Plus"
  return key.length === 1 ? key.toUpperCase() : key
}

const formatSingleCombo = (
  binding: ShortcutBinding,
  key: string,
  platform: ShortcutPlatform
): string => {
  const parts: Array<string> = []
  if (platform === "mac") {
    if (binding.ctrl) parts.push("⌃")
    if (binding.alt) parts.push("⌥")
    if (binding.shift) parts.push("⇧")
    if (binding.mod || binding.meta) parts.push("⌘")
    parts.push(displayKey(key, platform))
    return parts.join("")
  }
  if (binding.mod || binding.ctrl) parts.push("Ctrl")
  if (binding.alt) parts.push("Alt")
  if (binding.shift) parts.push("Shift")
  if (binding.meta && !binding.mod) parts.push("Meta")
  parts.push(displayKey(key, platform))
  return parts.join("+")
}

/**
 * Formats a shortcut or key sequence for display (`⌘K` on macOS, `Ctrl+K` on
 * Windows/Linux, `G then D` for sequences).
 */
export const formatShortcut = (
  binding: ShortcutBinding,
  platform: ShortcutPlatform = "other"
): string => {
  if (binding.keys !== undefined && binding.keys.length > 0) {
    return binding.keys
      .map((k) => formatSingleCombo(binding, k, platform))
      .join(" then ")
  }
  if (binding.key === undefined) return ""
  return formatSingleCombo(binding, binding.key, platform)
}

const ariaSingleCombo = (
  binding: ShortcutBinding,
  key: string,
  modKey?: "Control" | "Meta"
): string => {
  const parts: Array<string> = []
  if (modKey === "Control" || (!modKey && binding.ctrl)) parts.push("Control")
  if (binding.alt) parts.push("Alt")
  if (binding.shift) parts.push("Shift")
  if (modKey === "Meta" || (!modKey && binding.meta)) parts.push("Meta")
  parts.push(ariaKeyToken(key))
  return parts.join("+")
}

/**
 * Produces a WAI-ARIA `aria-keyshortcuts` attribute string for a single-chord
 * shortcut (for example `"Control+K Meta+K"` for `{ mod: true, key: "k" }`).
 * Returns `""` for multi-key timed sequences (`keys.length > 1`), because
 * WAI-ARIA 1.2 interprets space-separated values as alternative shortcuts
 * rather than sequential keystrokes; expose sequences via `formatShortcut` in
 * visible help or a description instead.
 */
export const ariaKeyshortcuts = (binding: ShortcutBinding): string => {
  if (binding.keys !== undefined && binding.keys.length > 1) return ""
  const key =
    binding.keys !== undefined && binding.keys.length === 1
      ? binding.keys[0]
      : binding.key
  if (key === undefined) return ""
  if (binding.mod) {
    return `${ariaSingleCombo(binding, key, "Control")} ${ariaSingleCombo(binding, key, "Meta")}`
  }
  return ariaSingleCombo(binding, key)
}

type ModifierName = "mod" | "ctrl" | "meta"

/** The modifiers that press `binding`: `mod` answers to Ctrl alone and to Meta alone. */
const pressesOf = (
  binding: ShortcutBinding
): ReadonlyArray<ReadonlyArray<ModifierName>> => {
  if (binding.mod) return [["ctrl"], ["meta"]]
  const own: Array<ModifierName> = []
  if (binding.ctrl) own.push("ctrl")
  if (binding.meta) own.push("meta")
  return [own]
}

const signatureOf = (
  binding: ShortcutBinding,
  pressed: ReadonlyArray<ModifierName>
): string => {
  const mods = [
    pressed.includes("mod") ? "mod" : "",
    pressed.includes("ctrl") ? "ctrl" : "",
    binding.alt ? "alt" : "",
    binding.shift ? "shift" : "",
    pressed.includes("meta") ? "meta" : ""
  ]
    .filter(Boolean)
    .join("+")
  const keys =
    binding.keys !== undefined
      ? binding.keys.map((k) => k.toLowerCase()).join(" ")
      : (binding.key ?? "").toLowerCase()
  return mods.length > 0 ? `${mods}+${keys}` : keys
}

export interface ShortcutRegistryService {
  /** Registers shortcut metadata for the lifetime of the current `Scope`. */
  readonly register: (
    entry: ShortcutMetadata
  ) => Effect.Effect<void, never, Scope>
  /** Lists all currently active shortcuts in registration order. */
  readonly list: Effect.Effect<ReadonlyArray<ShortcutMetadata>>
  /**
   * Reports the bindings of one scope that the same key press fires, such as
   * `mod+k` and `ctrl+k`. `signature` names that press, with `mod` when every
   * binding in the conflict uses it.
   */
  readonly conflicts: Effect.Effect<ReadonlyArray<ShortcutConflict>>
}

export class ShortcutRegistry extends Context.Service<
  ShortcutRegistry,
  ShortcutRegistryService
>()("effect-ui-extra/page/shortcuts/ShortcutRegistry") {}

export const makeShortcutRegistry: Effect.Effect<ShortcutRegistryService> =
  Effect.sync(() => {
    const entries = new Map<string, ShortcutMetadata>()

    const register = (
      entry: ShortcutMetadata
    ): Effect.Effect<void, never, Scope> =>
      Effect.acquireRelease(
        Effect.sync(() => {
          entries.set(entry.id, entry)
        }),
        () =>
          Effect.sync(() => {
            if (entries.get(entry.id) === entry) {
              entries.delete(entry.id)
            }
          })
      )

    const list: Effect.Effect<ReadonlyArray<ShortcutMetadata>> = Effect.sync(
      () => Array.from(entries.values())
    )

    const conflicts: Effect.Effect<ReadonlyArray<ShortcutConflict>> =
      Effect.sync(() => {
        const grouped = new Map<
          string,
          {
            scope: string
            signature: string
            rows: Array<ShortcutMetadata>
          }
        >()
        for (const entry of entries.values()) {
          const scope = entry.scope ?? "global"
          for (const pressed of pressesOf(entry)) {
            const signature = signatureOf(entry, pressed)
            const mapKey = `${scope}::${signature}`
            const bucket = grouped.get(mapKey) ?? { scope, signature, rows: [] }
            bucket.rows.push(entry)
            grouped.set(mapKey, bucket)
          }
        }
        const out = new Map<string, ShortcutConflict>()
        for (const { rows, scope, signature: pressed } of grouped.values()) {
          const [first] = rows
          if (first === undefined || rows.length < 2) continue
          // Rows that all use `mod` clash on Ctrl and on Meta: report them once.
          const signature = rows.every((row) => row.mod)
            ? signatureOf(first, ["mod"])
            : pressed
          out.set(`${scope}::${signature}`, {
            scope,
            signature,
            ids: rows.map((row) => row.id)
          })
        }
        return [...out.values()]
      })

    return { register, list, conflicts }
  })

export const shortcutRegistryLayer: Layer.Layer<ShortcutRegistry> =
  Layer.effect(ShortcutRegistry, makeShortcutRegistry)

export interface DocumentedShortcut<Msg> extends HtmlKeyboard.Shortcut<Msg> {
  readonly id: string
  readonly label: string
  readonly group?: string | undefined
  readonly scope?: string | undefined
}

/**
 * Turns a single source-of-truth table of documented single-chord shortcuts
 * into both an `effect/ui` `HtmlKeyboard.shortcuts` handler and metadata
 * entries for `ShortcutRegistry` and `aria-keyshortcuts`. For timed multi-key
 * sequences, use `HtmlSubscription.keySequences` and register sequence metadata
 * directly in `ShortcutRegistry`.
 */
export const createShortcutTable = <
  const Rows extends ReadonlyArray<DocumentedShortcut<unknown>>
>(
  rows: Rows
) => ({
  handler: HtmlKeyboard.shortcuts(rows),
  metadata: rows.map(
    ({
      alt,
      ctrl,
      group,
      id,
      key,
      label,
      meta,
      mod,
      scope,
      shift
    }): ShortcutMetadata => ({
      id,
      label,
      key,
      mod,
      ctrl,
      alt,
      meta,
      shift,
      group,
      scope
    })
  )
})
