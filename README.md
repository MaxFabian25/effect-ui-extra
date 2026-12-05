# effect-ui-extra

Unified, tree-shakeable companion toolkit for `effect/ui` and `effect/ui/kit` on Bun and Effect 4. One package, one SHA pin, zero upstream fork rebase debt.

## Subpath exports

Install pinned to a commit SHA (`github:MaxFabian25/effect-ui-extra#<sha>`) and import only the subpaths you use:

- **`effect-ui-extra/a11y`**: 15 WAI-ARIA APG pattern verifiers (`checkPattern`, `auditPattern`), LTR/RTL direction verifier (`checkDirection`), accessible-name verifier (`checkAccessibleNames`, `auditAccessibleNames`), markup integrity auditor (`checkMarkup`, `auditMarkup`), and zero-DOM `A11yFocus.layer` for `TestHost`.
- **`effect-ui-extra/page`**: zero-FOUC SSR `Preferences` / `ColorScheme` / `preferencesScript()`, `CspContext` nonce helpers, iOS modal touch jitter guard, `Deferred`-backed `Overlays` & `OverlayHost`, `LiveAnnouncer` & `LiveRegion`, scoped `ShortcutRegistry`, `checkServer` SSR purity verifier, semantic `PageObserver` & `PageHistory` with `undoAgent()`, transactional `createHistoryStage` & `createMarkRegistry`, `InputModalityTracker` (`PointerKind`), `hidden="until-found"` / `beforematch` helpers, `createThemeColorDimmer`, DOM `getTabbables`/`preserveFocusAcrossUpdate` walker, and `Form` `validationMode` + server-error focus helper.
- **`effect-ui-extra/widgets`**: headless `Command` (+ `fuzzyMatch`/`fuzzyFilter`), `Tree` (+ `recoverFocusKey`, tri-state `TreeChecked`), `Resizable`, `Listbox`, `PasswordInput` (`Schema.Redacted`), `TimeInput`, `DateTimePicker`, `TokenInput`, `Pagination`, `SegmentedControl` (+ `computeIndicatorGeometry`), `InlineEdit`, `Rating`, `ColorPicker`, `AreaPicker` (2D XY), `ScrollPicker` (momentum wheel), `Carousel`, `ImageCropper`, `Timeline`, `Waterfall`, `StickToBottom`, `TriggerMenu`, `InputHistory`, `inputHints`, `makeAsyncOptionsLoader`, and structured prompt tokens.
- **`effect-ui-extra/direct`**: 2D spatial/grid focus, `CellRange` & `computeLassoSelection`, `SwipeActions`, `TestClock`-deterministic `holdEffect`/`repeatStream`, cycle-safe `TreeReorder`, cross-container Kanban `transferItem`, infinite-canvas `Viewport`/`Connect`, quadratic edge `computeAutoScroll`, `TimeSpan` math, `NumberScale` (linear/log/custom + locale formatting/parsing), `draftMove` controller, 2D `computeVirtualGrid`, CLDR `firstDayOfWeek` + `PlainDate` helpers, 2D `stepMove2D`/`stepResizeBox`/`computeDragPreview`, and `textEditor` caret-preserving helpers.
- **`effect-ui-extra/theme`** & **`effect-ui-extra/theme/effect-ui.css`**: OKLCH / sRGB / Display-P3 gamut engine (`clampToGamut`, `mixOklch`, `generateScale`), `deltaEOK` perceptual distance, 148 CSS named colors, WCAG 2.1 + APCA contrast math (`wcagContrast`, `apcaContrast`, `auditThemeContrast`), `generateThemeCss`, and optional `@layer effect-ui` stylesheet with `light-dark()` and `[data-color-scheme]` integration.
- **`effect-ui-extra/motion`**: closed-form analytical springs (`solveSpring`, `settleTime`, `springLinearEasing` CSS `linear(...)`), `createVelocityTracker`, `projectDistance`, `rubberBand`, `resolveSnapPoints`/`findSnapIndex`, `reduceSheet`, `reduceScrollHandoff`, radial `sectorOf`, popup `computeSafePolygon`/`isPointInSafePolygon`, `reducePresence`, and `reduceCarousel`.
- **`effect-ui-extra/presets`** & **`effect-ui-extra` CLI**: the theme layer for Effect UI apps. `8` WCAG-audited OKLCH visual styles (`vega`, `nova`, `maia`, `lyra`, `mira`, `luma`, `rhea`, `sera`) + composable `v1-...` preset codes written as Tailwind v4 theme CSS (`VISUAL_PRESETS`, `generatePresetCss`) or, with `--format shadcn`, as the 31 colour variables and `--radius` that shadcn-effect reads (`shadcnTheme`, `generateShadcnCss`, `shadcnContrastPairs`; every style and preset code passes the contrast audit in light and dark), a preset-filled coding-agent setup prompt (`formatAgentPrompt`, or `effect-ui-extra prompt`), a 3-tool JSON-RPC 2.0 `effect-ui-extra mcp` stdio server (`list_presets`, `compose_preset`, `get_audit_checklist`), and `bunx effect-ui-extra init|info|prompt|preset|mcp`. The bin has the package's name, so `bunx` resolves it to this package with or without a local install. Components come from [shadcn-effect](https://github.com/shadcn-labs/shadcn-effect), a port of shadcn/ui onto `effect/ui/kit`: run its init once (`bunx shadcn@latest init https://shadcn-effect.com/r/init.json`, see its [installation guide](https://github.com/shadcn-labs/shadcn-effect/blob/main/src/docs/installation.md)), then `bunx shadcn@latest add @shadcn-effect/<name>`.

Namespace imports are also available from the root entry (`import { A11y, Page, Widgets, Direct, Theme, Motion, Presets } from "effect-ui-extra"`).

## Agent setup prompt

`effect-ui-extra prompt` prints instructions a coding agent can follow to set up effect-ui-extra in an app. It fills in the preset and theme directory you pass, using the same values as `effect-ui-extra init`. Pass a style name or a `v1-...` code from `effect-ui-extra preset encode`. Pipe the output to your clipboard tool and paste it into the agent.

```bash
bunx effect-ui-extra prompt v1-sera-slate-emerald-lg --dir src/ui
```

The prompt tells the agent to install the package pinned to a commit SHA, run `effect-ui-extra init --preset sera --dir src/ui` and `effect-ui-extra preset apply v1-sera-slate-emerald-lg`, and import the generated theme after Tailwind CSS v4. It then sends the agent through shadcn-effect's installation guide, which runs `bunx shadcn@latest init https://shadcn-effect.com/r/init.json`, to add components with `bunx shadcn@latest add @shadcn-effect/<name>`. Last, it runs `effect-ui-extra preset apply v1-sera-slate-emerald-lg --format shadcn` so those components take the audited preset. `effect-ui.json` records the format, so later `preset apply` runs keep it until `--format eui`. Every CLI command it prints starts with `bunx effect-ui-extra`: the bin has the package's name, so `bunx` cannot resolve it to npm's unrelated `effect-ui` package. An invalid preset exits with status 1 and names the part that failed, such as `Invalid preset "v1-nova-slate-purple-md"` followed by the allowed accents. `prompt` also exits with status 1 for an empty `--dir`, a flag without a value, a `--flag=value` form, a second preset, or any other option, such as the `--style` and `--accent` flags of `preset encode`. `effect-ui-extra prompt --help` prints its usage, and so does `--help` or `-h` after any other command, such as `effect-ui-extra init --help`; it writes nothing. A `--dir` with spaces or shell characters is quoted in the printed commands.

## Verification

```bash
bun install
bun run verify
```

`bun run verify` runs `tsc --noEmit`, `tsc -p tsconfig.build.json`, `bun test`, `check:docs` (verifies `AGENTS.md` and `llms.txt` match `src/`), `pack` (writes `artifacts/effect-ui-extra-<version>.tgz` with the published manifest), `check:tarball` (fails when an `exports` or `bin` target is missing from the tarball), `check:consumer` (installs that tarball into a fresh project with `bun add`, and copies the source for the git-install mode, then type-checks and runs all 8 exports and the `effect-ui-extra` bin in each), and `check:size` (enforces per-subpath gzipped budgets in `size-budget.json`).

`bun run pack` exists because `bun pm pack` 1.4.5 and `npm pack` 12.2.3 both keep the source-first `exports` and `bin` and ignore `publishConfig`. A plain `bun publish` would ship a package that fails to import. The pack step builds, writes the published manifest (`publishConfig`'s `exports` and `bin`, no `scripts`, `devDependencies` or `publishConfig`) into a staging folder and packs that folder with Bun.

## Releasing

Every release waits for the maintainer's 2FA approval on npm, and no npm write token is ever stored in this repository.

1. In a release pull request, bump `version` in `package.json` and run `bun run gen:docs`. Merge it.
2. Tag the merge commit `v<version>` and push the tag. The **Release** workflow (`.github/workflows/release.yml`) runs `verify`, refuses a tag that differs from `package.json`, packs, checks the tarball, installs it into a fresh project, and uploads the tarball with its SHA-256 as the `npm-tarball` artifact. The SHA-256 is also printed in the "Pack the tarball" step's log. A manual run (**Run workflow**) does the same without the tag check.
3. **First releases (no trusted publisher yet):** download the `npm-tarball` artifact, check it with `sha256sum --check effect-ui-extra-<version>.tgz.sha256`, log in with `npm login` (2FA), run `npm stage publish ./effect-ui-extra-<version>.tgz --access public`, then approve it with `npm stage approve <stage-id>` and 2FA. These versions carry no provenance.
4. **One-time step for the second release:** right before tagging it, add a trusted publisher on npmjs.com for this repository and `release.yml`, allowed only `npm stage publish`. Then set the repository variable `NPM_TRUSTED_PUBLISHER` to `true` (`gh variable set NPM_TRUSTED_PUBLISHER --body true`) and push the tag **within 2 days**, because a new trusted publisher expires unless it completes a publish in that time. From then on the workflow's **Stage on npm** job stages the checked tarball through short-lived OIDC credentials with provenance, and the release goes public when the maintainer runs `npm stage approve` with 2FA.

## Upgrading to the first npm release

These changes land before the first npm release (0.6.0), so importers of a 0.5.x commit pin change these lines:

- **Subpath:** the presets subpath is now `effect-ui-extra/presets`. Change the import path, for example `import { VISUAL_PRESETS } from "effect-ui-extra/presets"`. The root namespace `Registry` is now `Presets`.
- **Bin:** the CLI's bin is now `effect-ui-extra`, so run `bunx effect-ui-extra init|info|prompt|preset|mcp` and register `bunx effect-ui-extra mcp` as the MCP server. The MCP server reports its name as `effect-ui-extra`.
- **Library exports:** the CLI and MCP entry points (`runCli`, `runInit`, `runPreset`, `handleMcpRequest`, `runMcpServer` and their types) are no longer exported; use the bin.

## Decisions

- [Registry vs shadcn-effect](docs/adr/registry-vs-shadcn-effect.md) (accepted 2026-12-03): drop the registry's copy-paste components and keep its preset and theme layer, now that `shadcn-labs/shadcn-effect` ports shadcn/ui to the same `effect/ui/kit`.

## License

MIT
