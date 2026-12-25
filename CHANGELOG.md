# Changelog

## Unreleased

### Added

- **`checkPattern` and `auditPattern`:** `comboboxList: "always-visible"` audits a combobox whose list never closes, such as a command palette in a dialog. The combobox must start with `aria-expanded="true"`, and the audit doesn't check Escape, because that key belongs to the dialog. With `staticOnly`, the audit checks the list and its options too. The default stays `"popup"`, where Escape must close the list.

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
