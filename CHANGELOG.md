# Changelog

## Unreleased

### Breaking changes

- **`ColorPicker` with a `value` that it can't read, such as `tomato` or an empty string:** it still shows blue, but moving a slider with the keyboard no longer stores a color near that blue. The new color is sent when the user presses Enter or leaves the hex field. With a pointer, it is sent on release and not while the slider moves. A new `value` from outside drops a color that wasn't sent yet. A readable value works as before, except that Page Up and Page Down keep an amount between two slider steps, so 0.523 becomes 0.623 and not 0.6.
- **`Resizable`:** the handle no longer has the attribute `data-resizable-handle`. Use `data-resize-handle`, which has the same value.
- **`effect-ui-extra/theme/effect-ui.css`:** the rules for `data-resizable-handle` and for buttons with `data-hovered` are gone. The package sets neither.
- **Keys with the old name `effect-ui-page`:** `ResolveOverlay` is now `effect-ui-extra/page/ResolveOverlay`, and the subscriptions are `effect-ui-extra/page/overlays-queue`, `effect-ui-extra/page/live-announcer` and `effect-ui-extra/page/preference/KEY`. This matters only to a test that names one, such as with `Steps.subscription`.
- **`blendThemeColor` and `createThemeColorDimmer`:** they read colors as `parseColor` does. `#rgba` and `#rrggbbaa` are now blended too, without their transparency. An `rgb()` without its closing bracket is refused, and channels above 255 count as 255. Channels are rounded before the blend, so an `oklch()` color can come out one step of 255 lighter or darker.
- **`A11yDriver`:** `click`, `focus`, `keydown` and `keyup` return `Effect<void>` instead of `Effect<boolean>`. No audit read the answer.
- **`A11yFocus.isSameNode`:** removed. Compare the two nodes with `===`, and check that they aren't both `undefined`.
- **`ServerPurityViolation`:** the kind `"serialization"`, which was never reported, is gone from the type.
- **`ImageCropper`:** the hidden instructions use `clip-path` and `position: fixed` in their `style` attribute, as the other widgets do.

### Added

- **`checkPattern` and `auditPattern`:** `comboboxList: "always-visible"` audits a combobox whose list never closes, such as a command palette in a dialog. The combobox must start with `aria-expanded="true"`, and the audit doesn't check Escape, because that key belongs to the dialog. With `staticOnly`, the audit checks the list and its options too. The default stays `"popup"`, where Escape must close the list.
- **`createShortcutTable`, `ShortcutRegistry`, `formatShortcut` and `ariaKeyshortcuts`:** `alternatives` gives one action several keys, such as `mod+shift+z` and `mod+y` for redo. Any of them sends the message. `formatShortcut` shows the first, `ariaKeyshortcuts` lists them all, and `conflicts` checks each one. The new type `ShortcutKeys` describes one set of keys.
- **`fitBounds`:** `padding` also takes a number per side, such as `{ bottom: 64 }` above a floating toolbar, and centers the content in the room that is left. A single number works as before.
- **`stepDrawBox`:** draws a new box from a press on empty space, in any direction, with the options of `stepResizeBox`.

### Changed

#### `effect-ui-extra/a11y`

These audits are stricter, so a widget that passed before can now get new violations:

- **`checkPattern` and `auditPattern`, pattern `checkbox`:** a checkbox that ignores clicks gives `click-toggle`, as a switch does already.
- **`checkPattern` and `auditPattern`, patterns `disclosure` and `accordion`:** a trigger that can't take the keyboard focus gives `focusable`. A closed trigger that Enter or Space doesn't expand gives `keyboard-enter-toggle` or `keyboard-space-toggle`. An accordion that always keeps one panel open still passes.
- **Older key handlers in these two patterns:** the audit sends no `keypress` event and no `event.keyCode`, so a custom trigger that relies on one of them gets both keyboard violations although it works in a browser.
- **`checkPattern` and `auditPattern`, visible panels and lists:** content that CSS hides with `display: none` or `visibility: hidden`, or that sits in a closed `<details>`, counts as hidden. A tab panel, an accordion or disclosure panel or a combobox list that is hidden in this way while its trigger says that it is open is now reported, and a toolbar audit leaves out controls that are hidden in this way.
- **Hidden test containers:** if the audited container itself has `display: none`, every panel in it counts as hidden, and `auditAccessibleNames` skips every control and finds nothing. Audit a container that is shown.
- **`auditMarkup` and `checkMarkup`:** tags with a `>` or `<` inside a quoted attribute, such as the class `[&>svg]:size-4`, are read in full. Duplicate ids and broken references on them are now found, and references to their ids no longer count as broken.
- **Types:** `PatternViolation`, `MarkupViolation` and `AccessibleNameViolation` are type aliases instead of interfaces, with the same fields. `interface X extends PatternViolation` still works. Only a declaration that adds fields to one of them from outside no longer compiles.

#### `effect-ui-extra/page`

These functions are stricter or return something else for the same input:

- **`checkServer` and `auditServer`, `new Date()`:** a component that calls `new Date()` without arguments while it renders on the server gives a `clock` violation, as the documentation of `forbidClock` said already. `new Date(value)` still passes, and so does `Date()` without `new`, although it reads the clock too. While the check runs, the global `Date` is a stand-in: `date.constructor === Date` stays true, but a `Date` that a module saved when it loaded no longer equals `date.constructor`.
- **`checkServer` and `auditServer`, components that throw:** a component that throws while it renders gives a violation of the new kind `render`, with the path of the component and the message of the error. Before, `checkServer` could pass, or name only a call of `Date.now()` that came from the logger.
- **`checkServer`:** `ServerPurityError` names the component as it was defined, such as `UserMenu`. Before, every component was called `component`.
- **`preferencesScript`, `preferencesScriptBody` and `preferencesScriptWithCsp`:** the text of the script changed, so a Content Security Policy that pins its hash needs the new one. When the browser blocks `localStorage`, the script now still applies the preferences from cookies and the default values.
- **`ShortcutRegistry`, `conflicts`:** `mod+k` now clashes with `ctrl+k` and with `meta+k`, because one key press fires both. `signature` names that press, such as `ctrl+k`.
- **`getTabbables`, `findNextTabbable` and `isTabbable`:** audio and video players with controls count, and so does a control with `visibility: visible` inside a hidden parent. A group of radio buttons counts as one stop, at the checked button or else at the first, as Tab does in Chromium. From an unchecked button, `findNextTabbable` stops at the checked one of the group when that lies ahead, and otherwise leaves the group. `isTabbable` still judges each radio button alone.
- **`PageHistory`, `redo` and `canRedo`:** both leave out the changes that `undoAgent` or `undoSource` reverted. Before, `redo` brought them back.
- **`PageHistory`, `undoAgent` and `undoSource`:** a field that somebody else edited later keeps that later value, and undoing the later edit gives the value from before the agent's change.
- **`PageHistory`, `undo` and `redo` of a transaction:** one call moves all neighbouring changes that share a `transactionKey`, such as a batch that `createHistoryStage` committed. Before, each field took its own undo. A `checkpoint` between two changes still separates them. If you use one `transactionKey` for a long run of edits, call `checkpoint` where an undo should stop.
- **`PageHistory`, the result of `undo` and `redo`:** the new `outcomes` lists every change of the step as `"applied"`, `"skipped-redacted"` or `"missing-target"`. `applied`, `skippedRedacted` and `missingTarget` are each true when at least one change ended that way, so several can be true at once. `entry` is the first change in `outcomes`. When one field of a transaction has no target any more, the other fields still go back.
- **`PageHistory`, secrets:** `undo`, `redo`, `undoAgent` and `undoSource` no longer write over a secret that still stands in a field, because the history holds no copy of it. Before, a secret that `undo` had skipped was lost at the next `undo` or `undoAgent`. The only exception is `undoSource` for the source that wrote the secret itself.
- **`PageHistory`, `maxEntries`:** a transaction is dropped as a whole or not at all, and the newest one stays whole even when it has more changes than `maxEntries`.
- **`HistoryEntry` and `HistoryActionResult`:** both types have a new required field, `step` and `outcomes`, so code that builds such an object itself, for example in a test, has to add it.
- **`createMarkRegistry`, `changesSince`:** changes are found too when old entries were dropped, when an edit extended an entry from before the mark, and after an undo past the mark.

#### `effect-ui-extra/widgets`

These functions now return something else for the same input:

- **`stepTimeSegment`:** a `delta` of 0 returns the time unchanged. Before, it moved one step forward, and switched AM and PM.
- **`parseTokenText`:** every delimiter is taken literally and in full, so `[",", "-", ";"]` no longer splits at digits and `[", "]` no longer splits "New York". Empty delimiters are ignored. When delimiters overlap, their order counts: with `["b", "ab"]`, `"xaby"` gives `["xa", "y"]`, and with `["ab", "b"]` it gives `["x", "y"]`.
- **`resizePanes`:** the sizes stay unchanged when two panes together have less room than the first one's minimum. Before, the second pane got a negative size, such as `[15, -15, 100]` for `[0, 0, 100]`.
- **`resizeCropRect` with `aspectRatio`:** a change of height alone now resizes the crop. Before, it had no effect.
- **`zoomCropRect`:** the crop stays centered when it reaches its minimum size or a fixed ratio changes its shape. Other results can differ by up to 0.0005.
- **`formatDurationMs`:** a value that rounds up to a second, such as `999.6`, gives `"1.00s"` instead of `"1000ms"`.
- **`normalizeText`:** a Greek `ς` comes back as `σ`, so that both forms of the letter match.
- **`detectTrigger`:** a trigger character inside a word no longer hides the trigger at the start of that word, so `"@src/app"` gives the trigger `@` with the query `src/app`. Before, it gave `undefined`. E-mail addresses still give `undefined`.
- **`TriggerMenu` with the custom trigger `:`:** if the label or value of a suggestion contains the closing colon, such as `:smile:`, the menu stays open after that colon, and Enter picks the suggestion. Before, the second colon closed the menu.
- **`syncInputHistory`:** if a prompt occurs more than once, the cursor stays on the nearest copy at or before its place. Before, it jumped to the oldest copy.
- **`syncInputHistory` with the same prompt twice in a row:** once a capped history drops old entries, the cursor can land on the other copy. The user sees the same text and needs one more key press.
- **`upsertStructuredToken`:** if one token has the same id and another the same type and value, only the new token stays, in the place of the one with the same id. Before, two tokens could end up with one id.
- **`upsertStructuredToken` with two mentions of one file:** updating one mention removes the other, also when it has another id.
- **`computeTreeCheckStates`, `toggleTreeNodeCheck` and `getCheckedByStrategy`:** a branch with only disabled leaves no longer counts toward its parent. Before, the parent stayed `"mixed"` and could not be unchecked.

- **`parseDateTimeString`:** a time out of range, such as `"2026-11-28T25:61"`, a second `T` and a space before the `T` give `undefined`. Before, the wrong time and the space came back unchanged, and the text after a second `T` was ignored.

The markup, the keys or the events of these widgets changed:

- **`DateTimePicker` without a valid `value`, such as `""`:** the date field is empty. Before, it showed 2026-01-01, and changing the time emitted that date. Now a changed time emits nothing until the user chooses a date. The picker keeps that time and emits it with the date. It starts at 09:00, and goes back to 09:00 when the parent passes another `value`. A chosen date that the parent doesn't store stays visible until the user changes or clears it or the parent passes another `value`, and a changed time emits it again.
- **`ScrollPicker`:** a value that matches no option selects nothing: no option has `aria-selected="true"`, `aria-activedescendant` is absent and `data-active-index` is `-1`. Before, the first option looked selected, even a disabled one. The first ArrowDown then selects the first enabled option.
- **`ScrollPicker` without an enabled option:** Home and End no longer scroll the page while it has the focus, as the arrow keys do already.
- **`Carousel`:** the autoplay button no longer has `aria-pressed`, because its name already changes between "Pause slide show" and "Play slide show".
- **`Resizable`:** `aria-valuemin` and `aria-valuemax` take the neighbouring pane into account, so they are the sizes that the handle can reach. A current size outside that range widens it, so `aria-valuenow` is always inside.

#### `effect-ui-extra/direct`

These functions now return something else for the same input:

- **`parseLocalizedNumber`:** accounting brackets make a number negative, so `"($5.00)"` and `"(5)"` give `-5`. Before, they gave `5`. This holds for anything in brackets that contains a number: `"(+5)"` gives `-5` and `"(12 items)"` gives `-12`.
- **`firstDayOfWeek`:** a tag without a region uses the likely region of its language, so `"pt"` and `"hi"` give Sunday, `"fa"` gives Saturday and `"dv"` gives Friday. Before, most languages gave Monday. `"en-001"` now gives Monday. `DateTimePicker` writes this value to `data-first-day-of-week`.
- **`firstDayOfWeek`, other tags:** a tag that `Intl.Locale` refuses gives Monday, also when it names a region, so `"en-US-"` and `"pt-br-abnt"` go from Sunday to Monday. `"und"` and `"en-ZZ"` go from Monday to Sunday, and `"ar-001"` from Saturday to Monday.
- **`stepResizeBox`, `fromCenter` with `bounds`:** a box whose center starts outside the bounds shrinks to its minimum size. Before, it kept at least the part that lay inside the bounds.
- **`computeLassoSelection`, mode `"add"`:** a key that stands twice in the earlier selection comes back once.
- **`parsePlainDate`, `isValidPlainDate` and `addDays`:** the years 0 to 99 are valid and stay in their century. Before, `"0050-01-01"` was refused and `addDays` moved the year 50 to 1950. While a user types the year 2027, a browser's date field passes through the years 2 and 20, and `DateTimePicker` now emits `ValueChanged` for those too, as it did already for 202.

#### `effect-ui-extra/motion` and `effect-ui-extra/theme`

- **`parseColor`, and with it `deltaEOK`, the contrast functions and the `ColorPicker` widget:** hex colors with other characters than 0-9 and a-f, such as `#12345g`, are no longer read as a color. Numbers that CSS refuses, such as `1.` and `0.5.5` in `oklch()` or `rgb()`, aren't either. `parseColor` and `deltaEOK` return `undefined` for them, and `wcagContrast` and `auditThemeContrast` throw.

#### `effect-ui-extra/presets`, the command line and the MCP server

These commands and MCP calls exited 0 or returned a preset before, and are refused now:

- **`effect-ui-extra init`, `info` and `preset`:** a flag without a value, a flag given twice, an unknown flag or an extra argument exits 1, names the argument and writes nothing. Before, `init --presett vega` and `init vega` wrote the default style `nova`. The value flags of `init`, `preset apply` and `preset encode` also take `--flag=value`, such as `init --preset=vega`, which used to write `nova` too.
- **MCP tool `compose_preset`:** a value of the wrong type or an unknown argument name returns an error that names it. Before, `{"style": "vega", "base": "slate"}` returned a code with the default base colour. The tool's schema now says `additionalProperties: false`.
- **MCP, `null` and lists:** `compose_preset` with `"baseColor": null`, and any tool call with `"arguments": []`, are refused too. Leave an optional argument out to get its default. `arguments` that aren't an object give the JSON-RPC error `-32602`.

The CSS that these functions and files give has changed, so run `effect-ui-extra preset apply` again to update a theme file that was written earlier:

- **`generatePresetCss`, `generateCustomPresetCss` and `effect-ui-extra/theme/effect-ui.css`:** headings and text set `text-wrap-style` instead of `text-wrap`, so Tailwind's `truncate` and `text-nowrap` work on them again.
- **The same CSS inside a `whitespace-nowrap` parent:** a `p` or `h2` there now stays on one line, as the parent asks. Before, it wrapped, so check such places for overflow.
- **`generateShadcnCss` and `--format shadcn`:** with `data-color-scheme="system"`, which `preferencesScript()` writes by default, the theme follows a dark operating system. Before, it stayed light.
- **The same shadcn CSS and `dark:` classes:** on a dark system the colours turn dark by default, while shadcn's `dark:` classes still wait for `.dark`.
- **The same shadcn CSS beside [Fibre UI](https://github.com/tonycastanheira/fibre-ui)'s theme:** the preset's dark colours now win there too, because the selectors are `:root.dark.dark.dark` and `html .dark` instead of `.dark.dark`. If you override a preset colour with your own `.dark` rule, give that rule the same selectors and put it after the preset. An element inside the page with its own `data-theme` keeps the Fibre UI theme that it names. The README shows how to use the presets with Fibre UI's components.

### Fixed

#### `effect-ui-extra/a11y`

- **`checkAccessibleNames` and `auditAccessibleNames`:** controls that CSS hides and controls in a closed `<details>` are no longer reported.
- **`checkPattern` and `auditPattern`, keyboard:** every key press is now followed by its release, except in the combobox audit, so a widget that acts when Space is released passes. As in a browser, Space clicks a native button or checkbox on the release, and a native checkbox gets a real click.
- **`checkPattern` and `auditPattern`, native inputs:** `<input type="checkbox" role="switch">` and a group of `<input type="radio">` with one `name` no longer need `aria-checked` or `tabindex`. The arrow keys of native radio buttons aren't checked, because the browser handles them.
- **`checkPattern` and `auditPattern`, patterns `listbox` and `menu`:** a widget that starts on its last item and stops there passes. The menu audit also follows `aria-activedescendant` and a focus that moves without the tab stop.
- **`checkPattern` and `auditPattern`, patterns `dialog` and `alertdialog`:** on `TestHost`, only a button with the whole word close, cancel, dismiss, OK or okay in its name counts as the close button. Before, "Book now" counted too.
- **`auditMarkup` and `checkMarkup`:** text inside `<textarea>` and `<title>` is no longer read as tags.

#### `effect-ui-extra/page`

- **`PageHistory`, `checkpoint`:** the checkpoint holds when the first edits after it cancel each other out. An edit that cancels out now also starts a new undo step without a checkpoint, so the next edit no longer joins the entry before it.
- **`checkServer` and `auditServer`:** checks that run at the same time take turns, so clean components pass and the global objects are restored.
- **`Preference.subscription`:** a preference that is written while the first value is being handled reaches the component.
- **`browserStorageLayer`:** when another tab calls `localStorage.clear()`, the preferences go back to their defaults, and the `storage` listener is removed when the subscription ends.
- **`bindIosModalTouchGuard`:** a slightly wobbling tap on an element that the guard doesn't know as interactive keeps its own click.
- **`cspScriptTag` and `cspStyleTag`:** escaping `</SCRIPT>` keeps its upper case.

#### `effect-ui-extra/widgets`

- **`ScrollPicker`:** a mouse click on an option selects it, and dragging the wheel back to where it started selects the starting option again.
- **`TimeInput`:** dragging a segment works while another segment has the focus.
- **`Carousel`:** in right-to-left layouts, the track follows the pointer instead of moving away from it.
- **`ImageCropper`:** Shift+ArrowUp and Shift+ArrowDown resize a crop with a fixed ratio.
- **`Resizable`:** a collapsed pane stays closed when a key or a drag would shrink it further. This also holds for a collapsed pane after the handle, where growing its neighbour made that neighbour smaller. Enter beside two collapsed panes no longer gives one of them a negative size.
- **`TokenInput`:** when every pasted item is refused, the text keeps its commas. Before, "a,b" became the new word "ab". A comma in an empty field is no longer announced as "Item already added".
- **`fuzzyMatch`, `fuzzyFilter` and `Command`:** Greek words in capitals and letters outside the basic Unicode plane match themselves, and an emoji is highlighted as a whole instead of by half.
- **`TriggerMenu`:** after Escape, the menu opens again when the app puts another text with the same caret position into the field.
- **`Command`:** an ungrouped item with a value such as `"group-Git"` beside a group named `Git` no longer crashes the view.
- **`ColorPicker`:** a hue between 359 and 360 no longer puts `aria-valuenow` above `aria-valuemax`.
- **Theme, `Rating` with half stars:** the stars are whole when the `dir` prop differs from the direction of the page.

#### `effect-ui-extra/direct`

- **`stepResizeBox`, `fromCenter` with `bounds`:** the center stays in place when the box reaches a bound. Before, the box moved.
- **`stepResizeBox`, `preserveAspectRatio` or `aspectRatio` with `bounds`:** the box keeps its ratio when it reaches a bound.
- **`stepResizeBox` and `stepMove2D` with `grid`:** only the side or axis that the drag changes snaps to the grid. Before, the east handle could change the height, and a move locked with Shift could shift the locked axis.
- **`computeAutoScroll`:** in a container smaller than both edge zones, the nearest edge decides. Before, a pointer at the bottom edge scrolled up. If the container can't scroll further toward that edge, it stays still.
- **`snapToStep`:** the decimals of `min` count too, so a step of 1 from 0.5 gives 1.5 instead of 2, and steps such as `1e-7` no longer round to 0. `AreaPicker` uses this function.
- **`parseLocalizedNumber`:** `"-$5.00"`, the minus sign U+2212 that `formatLocalizedNumber` writes for Swedish, and currencies that end in a dot, such as `"Rs.500"`, are read correctly.
- **`findWordBoundary`:** words with combining marks, such as Hindi, and letters outside the basic Unicode plane count as whole words.
- **`toggleLinePrefix`:** a caret at the start of a text that begins with an empty line no longer duplicates that line, and a selection that ends right after a line break leaves the next line alone.
- **`snapTimeValue`, `moveTimeSpan`, `resizeTimeSpanStart` and `resizeTimeSpanEnd`:** a step of `NaN`, which an empty number field gives, means no snapping. Before, the result was `NaN`.

#### `effect-ui-extra/motion` and `effect-ui-extra/theme`

- **`parseColor`, and with it `auditThemeContrast`:** more valid CSS is read. `oklch()` takes a negative hue, a hue in `turn`, `grad` or `rad`, a chroma in percent and `none`. `rgb()` takes channels in percent and `none`. Numbers can have a sign and an exponent. Before, a theme with `oklch(1 0 none)` made the audit throw.
- **`resolveCssNamedColor` and `deltaEOK`:** names such as `constructor` give `undefined`. Before, the first returned a function and the second threw.
- **`reduceCarousel` and the `Carousel` widget:** with `loop`, a drag past the last page goes to the first one and the other way round, as the buttons do. Before, the carousel sprang back. One drag goes at most one page past either end: with five pages, a hard flick forward from the third page stops at the first.
- **`reduceSheet`:** `DragEnd` changes nothing when no drag is running, so one that arrives after `DragCancel` no longer closes the sheet. `Settled` changes nothing during a drag.
- **`sectorOf`:** a `start` above 1.5 turns gives the right sector. Before, it could give a negative number, which stands for the dead zone.
- **Theme:** on touch screens, the thumb of a switch that is on has the same distance to the edge as one that is off.

#### `effect-ui-extra/presets`, the command line and the MCP server

- **`effect-ui-extra preset apply`:** a preset code in capitals or with spaces around it is accepted, as in `preset decode` and `prompt`. An invalid style or code no longer leaves empty folders behind.
- **`effect-ui-extra mcp`:** messages without an `id`, such as `notifications/cancelled`, no longer get a reply.

## 0.6.1 — 2026-12-22

### Fixed

- **`makeAsyncOptionsLoader` (`#58`):** results always belong to the latest search. Before, the matches of the previous search stayed in `items` while a new one was loading or after it had failed. Now `items` is empty until the new results arrive, and `cancel` ends a running search as `idle` with an empty list.
- **`TriggerMenu` (`#57`):** the choice made with the keyboard stays when the suggestions are loaded again in another order. If the chosen suggestion disappears, nothing is chosen until the user chooses again.
- **`Timeline` (`#57`):** only the live step has the `aria-current` marker. Before, the step that the reader had selected was marked as well. If no step is live, a selected step without a status still gets the marker.
- **Theme (`#59`):** the focused field in a dialog stays visible when the dialog gets smaller, for example when the window gets shorter.

### Changed

- **Error classes (`#71`):** `MarkupViolationError`, `AccessibleNameError`, `PatternViolationError` and `ServerPurityError` are `Schema.TaggedError` classes now. Their tags and fields are the same, and the constructors now check their input.
- **`effect-ui-extra prompt` and `formatAgentPrompt`:** the instructions install the package from npm at the version that printed them, instead of a commit from GitHub, and register the MCP server at that version.

## 0.6.0 — 2026-12-07

First public npm release of `effect-ui-extra` as the theme, accessibility, motion, and agent layer for Effect UI kits.

### Breaking changes

- **Removed blueprint component layer (`#23`, `#36`):** removed the `add` command, `REGISTRY_ITEMS`, blueprint templates, and `--icon-pack`. Use `shadcn-effect` (`bunx shadcn@latest init https://shadcn-effect.com/r/init.json`) for UI components and `effect-ui-extra` for presets, theme contrast audits, accessibility checks, and motion.
- **Renamed CLI bin (`#26`, `#38`):** renamed the CLI binary from `effect-ui` to `effect-ui-extra` and dropped the local-only `bunx` guard flag from printed commands.
- **Renamed library subpath (`#26`, `#38`):** renamed the old `/registry` subpath to `effect-ui-extra/presets`, and stopped exporting CLI and MCP entry points from the library barrel so `effect-ui-extra/presets` is browser-safe (`tsc && vite build` with `vite/client` and no `@types/node`). Importers of `VISUAL_PRESETS` or preset helpers update their import path to `"effect-ui-extra/presets"`.

### Added

- **shadcn-effect variable adapter (`#25`, `#37`):** added `--format shadcn` to `init` and `preset apply`, plus browser-safe `shadcnTheme`, `generateShadcnCss`, `shadcnContrastPairs`, and `SHADCN_COLOR_VARIABLES` exports. Audits all 8 named styles and 1,200 preset codes in light and dark against 8-bit painted contrast in both sRGB and Display P3 (`0` failures across all `78,520` rows per profile).
- **CSS-only fluid hover (`#20`, `#40`, `#42`):** added `@layer effect-ui` CSS anchor-positioning glide recipe with `allow-discrete` fade-out and reduced-motion / forced-colours / non-anchor fallbacks.
- **CLI help and legacy config compatibility (`#26`, `#38`):** `--help` and `-h` print usage without mutating files on every command; legacy `effect-ui.json` keys (`iconPack`, `installed`, `registries`) are ignored on read and dropped cleanly on write.
- **Release packing and CI staging pipeline (`#27`, `#39`):** added `bun run pack`, `check:tarball`, `check:consumer` (git-source + packed tarball + browser-only), and `.github/workflows/release.yml` for 2FA-gated staged npm releases.
