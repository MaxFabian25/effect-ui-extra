# effect-ui-extra (AGENTS.md)

Version: `0.5.1` (generated from `src/` via `bun run gen:docs`; read `llms.txt` in this package for the full symbol index).

## Rules for agents using this package

1. **Import by subpath.** Prefer `effect-ui-extra/widgets`, `effect-ui-extra/page`, `effect-ui-extra/a11y`, `effect-ui-extra/direct`, `effect-ui-extra/theme`, `effect-ui-extra/theme/effect-ui.css`, `effect-ui-extra/motion`, and `effect-ui-extra/presets` over the root barrel so unused modules stay out of client bundles.
2. **Pair zero-FOUC theme persistence with the layered stylesheet.** Inline `preferencesScript()` from `effect-ui-extra/page` in SSR `<head>` and import `effect-ui-extra/theme/effect-ui.css`; both coordinate on `:root[data-color-scheme="light"|"dark"]`.
3. **Run these audit gates under `bun test`.** Provide `TestHost.layer()`, `A11yFocus.layer`, and `TestClock.layer()` for the `HtmlPlay` checks:
   - `checkPattern(play, pattern)` and `checkDirection(...)` from `effect-ui-extra/a11y`
   - `checkAccessibleNames(play)` from `effect-ui-extra/a11y`
   - `checkMarkup(html)` from `effect-ui-extra/a11y` on rendered HTML
   - `checkServer(Component, props)` from `effect-ui-extra/page`
   - `auditThemeContrast(themeContrastPairs(tokens))` from `effect-ui-extra/theme`
4. **Keep secrets redacted.** Use `PasswordInput` (`Schema.Redacted`) and `PageObserver`/`PageHistory` redaction so secrets never serialize into SSR state or undo logs.
5. **Respect Effect 4 conventions.** Read `node_modules/effect/AGENTS.md` before editing Effect code. `Stream.runCollect` returns `Array<A>` directly, `Queue.offerUnsafe(queue, value)` is a module function, and forked test fibers that must register before `TestHost.settle` need `{ startImmediately: true }`.
6. **Use Bun everywhere except the npm release job.** The release workflow's staging job (`.github/workflows/release.yml`) runs npm on Node, because `bun publish` 1.4.5 has no provenance or staging option. Everything else, packing included (`bun run pack`), stays on Bun.

## Subpath reference

| Import path | Exports | Covers |
| --- | --- | --- |
| `effect-ui-extra/a11y` | 13 values, 16 types | 15 WAI-ARIA APG pattern verifiers, LTR/RTL direction checks, accessible-name checks, checkMarkup DOM-integrity auditor, and zero-DOM TestHost focus tracking. |
| `effect-ui-extra/page` | 74 values, 52 types | Zero-FOUC SSR preferences and color scheme, CspContext nonce helpers, iOS modal touch jitter guard, Deferred-backed overlays, LiveAnnouncer, scoped ShortcutRegistry, checkServer SSR purity guard, semantic PageObserver/PageHistory with undoAgent(), transactional history staging and observe marks, InputModalityTracker, hidden="until-found" helpers, theme-color dimming, DOM tabbable walker, and Form validationMode + server-error focus helper. |
| `effect-ui-extra/widgets` | 118 values, 42 types | Headless application widgets and AI-chat controls complementing effect/ui/kit (Command, Tree, Resizable, Listbox, PasswordInput, TimeInput, DateTimePicker, TokenInput, Pagination, SegmentedControl, InlineEdit, Rating, ColorPicker, AreaPicker, ScrollPicker, Carousel, ImageCropper, Timeline, Waterfall, StickToBottom, TriggerMenu, InputHistory, inputHints, TreeChecked, AsyncOptions, structured prompt tokens). |
| `effect-ui-extra/direct` | 60 values, 52 types | Pure 2D spatial/grid focus, CellRange and lasso selection, SwipeActions, TestClock-driven holdEffect/repeatStream, cycle-safe TreeReorder, cross-container Kanban transfer, infinite canvas Viewport/Connect, quadratic edge AutoScroll, TimeSpan math, NumberScale (log/custom + locale parsing), draftMove controller, fixed-size grid geometry for caller-owned viewports (use effect/ui/kit VirtualGrid for rendered grids), CLDR firstDayOfWeek + PlainDate helpers, 2D move/8-handle resize/dragPreview, and textEditor caret-preserving helpers. |
| `effect-ui-extra/theme` | 32 values, 6 types | OKLCH/sRGB/Display-P3 color engine, hue-preserving gamut clamping, WCAG 2.1 and APCA contrast auditing, deltaEOK perceptual distance, 148 CSS named colors, theme CSS generation, and opt-in @layer effect-ui stylesheet (effect-ui-extra/theme/effect-ui.css). |
| `effect-ui-extra/motion` | 27 values, 26 types | Closed-form analytical springs, compositor CSS linear() easing, pointer velocity tracker, momentum projection, rubber-band overscroll, snap points, draggable sheet reducer, scroll-to-drag handoff, radial sectorOf math, popup safePolygon corridor geometry, Presence lifecycle, and Carousel reducer. |
| `effect-ui-extra/presets` | 25 values, 11 types | Theme layer for Effect UI apps: 8 WCAG-audited OKLCH styles plus composable v1 preset codes written as Tailwind v4 theme CSS (VISUAL_PRESETS, generatePresetCss) or as shadcn's variables for shadcn-effect (shadcnTheme, generateShadcnCss, --format shadcn), and a preset-filled coding-agent setup prompt (formatAgentPrompt). The bin (bunx effect-ui-extra init|info|prompt|preset|mcp) writes the theme and serves a 3-tool JSON-RPC 2.0 MCP server (list_presets, compose_preset, get_audit_checklist). Components come from shadcn-effect: run its init (bunx shadcn@latest init https://shadcn-effect.com/r/init.json), then bunx shadcn@latest add @shadcn-effect/<name>. |
| `effect-ui-extra/theme/effect-ui.css` | CSS layer | Opt-in `@layer effect-ui` tokens and control styles, and a CSS-only fluid hover (`[data-fluid-hover]`; Firefox jumps instead of gliding; see README "Fluid hover") |
