# effect-ui-extra

Unified, tree-shakeable companion toolkit for `effect/ui` and `effect/ui/kit` on Bun and Effect 4. One npm package, zero upstream fork rebase debt.

Try the interactive preset playground at [effect-ui-extra.maximilianfabian.dev](https://effect-ui-extra.maximilianfabian.dev) (`playground/` in this repository) to preview all 8 WCAG-audited OKLCH visual styles, live contrast and accessibility audits, CSS-only fluid hover, and copy-ready coding-agent setup prompts.

## Subpath exports

Install from npm (`bun add effect-ui-extra effect@^4.2.0`) and import only the subpaths you use. To verify registry signatures after installing, run `npm audit signatures`. To try an unreleased commit before it ships on npm, install a commit pin (`bun add github:MaxFabian25/effect-ui-extra#<sha> effect@^4.2.0`).

- **`effect-ui-extra/a11y`**: 15 WAI-ARIA APG pattern verifiers (`checkPattern`, `auditPattern`), LTR/RTL direction verifier (`checkDirection`), accessible-name verifier (`checkAccessibleNames`, `auditAccessibleNames`), markup integrity auditor (`checkMarkup`, `auditMarkup`), and zero-DOM `A11yFocus.layer` for `TestHost`.
- **`effect-ui-extra/page`**: zero-FOUC SSR `Preferences` / `ColorScheme` / `preferencesScript()`, `CspContext` nonce helpers, iOS modal touch jitter guard, `Deferred`-backed `Overlays` & `OverlayHost`, `LiveAnnouncer` & `LiveRegion`, scoped `ShortcutRegistry`, `checkServer` SSR purity verifier, semantic `PageObserver` & `PageHistory` with `undoAgent()`, transactional `createHistoryStage` & `createMarkRegistry`, `InputModalityTracker` (`PointerKind`), `hidden="until-found"` / `beforematch` helpers, `createThemeColorDimmer`, DOM `getTabbables`/`preserveFocusAcrossUpdate` walker, and `Form` `validationMode` + server-error focus helper.
- **`effect-ui-extra/widgets`**: headless `Command` (+ `fuzzyMatch`/`fuzzyFilter`), `Tree` (+ `recoverFocusKey`, tri-state `TreeChecked`), `Resizable`, `Listbox`, `PasswordInput` (`Schema.Redacted`), `TimeInput`, `DateTimePicker`, `TokenInput`, `Pagination`, `SegmentedControl` (+ `computeIndicatorGeometry`), `InlineEdit`, `Rating`, `ColorPicker`, `AreaPicker` (2D XY), `ScrollPicker` (scroll wheel), `Carousel`, `ImageCropper`, `Timeline`, `Waterfall`, `StickToBottom`, `TriggerMenu`, `InputHistory`, `inputHints`, `makeAsyncOptionsLoader`, and structured prompt tokens.
- **`effect-ui-extra/direct`**: 2D spatial/grid focus, `CellRange` & `computeLassoSelection`, `SwipeActions`, `TestClock`-deterministic `holdEffect`/`repeatStream`, cycle-safe `TreeReorder`, cross-container Kanban `transferItem`, infinite-canvas `Viewport`/`Connect`, quadratic edge `computeAutoScroll`, `TimeSpan` math, `NumberScale` (linear/log/custom + locale formatting/parsing), `draftMove` controller, 2D `computeVirtualGrid`, CLDR `firstDayOfWeek` + `PlainDate` helpers, 2D `stepMove2D`/`stepResizeBox`/`stepDrawBox`/`computeDragPreview`, and `textEditor` caret-preserving helpers.
- **`effect-ui-extra/theme`** & **`effect-ui-extra/theme/effect-ui.css`**: OKLCH / sRGB / Display-P3 gamut engine (`clampToGamut`, `mixOklch`, `generateScale`; `isInSrgbGamut` checks linear channels within a `±0.0001` tolerance), `deltaEOK` perceptual distance, 148 CSS named colors, WCAG 2.1 + APCA contrast math (`wcagContrast`, `apcaContrast`, `auditThemeContrast`), `generateThemeCss`, and optional `@layer effect-ui` stylesheet with `light-dark()` and `[data-color-scheme]` integration and a CSS-only [fluid hover](#fluid-hover).
- **`effect-ui-extra/motion`**: closed-form analytical springs (`solveSpring`, `settleTime`, `springLinearEasing` CSS `linear(...)`), `createVelocityTracker`, `projectDistance`, `rubberBand`, `resolveSnapPoints`/`findSnapIndex`, `reduceSheet`, `reduceScrollHandoff`, radial `sectorOf`, popup `computeSafePolygon`/`isPointInSafePolygon`, `reducePresence`, and `reduceCarousel`.
- **`effect-ui-extra/presets`** & **`effect-ui-extra` CLI**: the theme layer for Effect UI apps. `8` WCAG-audited OKLCH visual styles (`vega`, `nova`, `maia`, `lyra`, `mira`, `luma`, `rhea`, `sera`) + composable `v1-...` preset codes written as Tailwind v4 theme CSS (`VISUAL_PRESETS`, `generatePresetCss`) or, with `--format shadcn`, as the 31 colour variables and `--radius` that shadcn-effect reads (`shadcnTheme`, `generateShadcnCss`, `shadcnContrastPairs`; every style and preset code stays inside sRGB gamut within `±0.0001` linear-channel tolerance and passes the 8-bit painted contrast audit in both sRGB and Display P3 for light and dark), a preset-filled coding-agent setup prompt (`formatAgentPrompt`, or `effect-ui-extra prompt`), a 3-tool JSON-RPC 2.0 `effect-ui-extra mcp` stdio server (`list_presets`, `compose_preset`, `get_audit_checklist`), and `bunx effect-ui-extra init|info|prompt|preset|mcp`. The bin has the package's name, so `bunx` resolves it to this npm package with or without a local install. Components come from [shadcn-effect](https://github.com/shadcn-labs/shadcn-effect), a port of shadcn/ui onto `effect/ui/kit`: run its init once (`bunx shadcn@latest init https://shadcn-effect.com/r/init.json`, see its [installation guide](https://github.com/shadcn-labs/shadcn-effect/blob/main/src/docs/installation.md)), then `bunx shadcn@latest add @shadcn-effect/<name>`. [Fibre UI](#presets-with-fibre-ui) is a second source.

Namespace imports are also available from the root entry (`import { A11y, Page, Widgets, Direct, Theme, Motion, Presets } from "effect-ui-extra"`).

## Agent setup prompt

`effect-ui-extra prompt` prints instructions a coding agent can follow to set up effect-ui-extra in an app. It fills in the preset and theme directory you pass, using the same values as `effect-ui-extra init`. Pass a style name or a `v1-...` code from `effect-ui-extra preset encode`. Pipe the output to your clipboard tool and paste it into the agent.

```bash
bunx effect-ui-extra prompt v1-sera-slate-emerald-lg --dir src/ui
```

The prompt tells the agent to install the package from npm at the version that printed it (`bun add effect-ui-extra@<version> effect@^4.2.0`), run `effect-ui-extra init --preset sera --dir src/ui` and `effect-ui-extra preset apply v1-sera-slate-emerald-lg`, and import the generated theme after Tailwind CSS v4. It then sends the agent through shadcn-effect's installation guide, which runs `bunx shadcn@latest init https://shadcn-effect.com/r/init.json`, to add components with `bunx shadcn@latest add @shadcn-effect/<name>`. Last, it runs `effect-ui-extra preset apply v1-sera-slate-emerald-lg --format shadcn` so those components take the audited preset, and registers `bunx effect-ui-extra@<version> mcp` for MCP-capable agents. `effect-ui.json` records the format, so later `preset apply` runs keep it until `--format eui`. Every CLI command it prints starts with `bunx effect-ui-extra`: the bin has the package's name, so `bunx` cannot resolve it to npm's unrelated `effect-ui` package. An invalid preset exits with status 1 and names the part that failed, such as `Invalid preset "v1-nova-slate-purple-md"` followed by the allowed accents. `prompt` also exits with status 1 for an empty `--dir`, a flag without a value, a `--flag=value` form, a second preset, or any other option, such as the `--style` and `--accent` flags of `preset encode`. `effect-ui-extra prompt --help` prints its usage, and so does `--help` or `-h` after any other command, such as `effect-ui-extra init --help`; it writes nothing. A `--dir` with spaces or shell characters is quoted in the printed commands.

## Presets with Fibre UI

[Fibre UI](https://github.com/tonycastanheira/fibre-ui) is a second source of components for `effect/ui/kit`. Its README counts more than 160, among them page sections, app screens and agent interfaces. It uses shadcn's variable names, so the presets from `--format shadcn` fit it too. It is young: version 0.1.0 came out on 18 December 2026.

1. Set up Fibre UI as its [installation guide](https://tonycastanheira.github.io/fibre-ui/guides/installation.html) says, and keep the `themes.css` that it writes. The preset replaces its colours and radius, but not its fonts, spacing and motion.
2. Write the preset with `bunx effect-ui-extra preset apply <style|v1-code> --format shadcn`, and import the file beside `themes.css`.
3. Add this to your stylesheet. Fibre UI also has colour roles that shadcn doesn't, and without these lines they keep Fibre UI's teal:

```css
:root:root:root:root,
html .dark {
  --brand: var(--primary);
  --brand-foreground: var(--primary-foreground);
  --brand-soft: var(--accent);
  --brand-soft-foreground: var(--accent-foreground);
  --brand-wash: var(--muted);
  --agent-done: var(--success);
}
```

Dark mode needs the `dark` class on `<html>`. Fibre UI doesn't read `data-color-scheme`, and with the class on another element its status colours stay light. With these lines, text reaches 4.5:1 on Fibre UI's surfaces, fills and button hovers in light and dark, for all 8 styles and every preset code. `tests/presets/Shadcn.test.ts` lists the pairs and checks them against Fibre UI's theme at commit `33f34ef`.

An element inside the page that has its own `data-theme` keeps that Fibre UI theme, in light and dark, because Fibre UI uses the attribute to give one panel another theme. Leave the attribute off a panel that should follow the preset. To make such a panel denser, set `--spacing` on it. Fibre UI's guide uses a second theme for that, which would bring its own colours along.

## Fluid hover

`effect-ui-extra/theme/effect-ui.css` includes a fluid hover written in CSS only. One highlight glides to the link under the pointer instead of each link lighting up on its own. With the pointer on no link, the highlight sits on the keyboard-focused link, else on the `aria-current` link, else it fades out. It uses CSS anchor positioning and no script. So it shows from the first paint of server-rendered HTML, survives hydration and re-renders, and adds no event listeners.

The page provides three things:

- **The container** carries `data-fluid-hover`. Its `<a>` descendants are the items.
- **The highlight** is `<span data-fluid-hover-highlight aria-hidden="true"></span>`, rendered as the container's last child, so it does not shift `:first-child` or `:nth-child` selectors on the items. It is a real element because WebKit drops a pseudo-element's transition when a `:has()` rule re-checks the container.
- **A gapless layout.** Move the visual gap between items, and the container's own padding, into the links' padding. Then set `--eui-fluid-hover-inset-inline` and `--eui-fluid-hover-inset-block` to the amount moved, so the highlight is drawn that far inside each link and the pills look as before. The pointer is then never in a gap along the row, so the highlight never falls back to the current link while the pointer crosses between links. A click or tap in the visual gap lands on the nearer link, because that space now belongs to it.

```html
<nav class="site-nav" aria-label="Site" data-fluid-hover>
  <a href="/">Home</a>
  <a href="/blog" aria-current="page">Blog</a>
  <a href="/about">About</a>
  <span data-fluid-hover-highlight aria-hidden="true"></span>
</nav>
```

```css
/* Before: .site-nav { display: flex; gap: 24px; padding: 4px } .site-nav a { padding: 6px 10px } */
/* Links grow by 12px inline (half the gap) and 4px block (the old nav padding).
   The outer links then start 8px outside the old nav box (12px - 4px), so -8px inline margin pulls them back. */
.site-nav {
  display: flex;
  margin: 0 -8px;
  --eui-fluid-hover-inset-inline: 12px;
  --eui-fluid-hover-inset-block: 4px;
}
.site-nav a {
  padding: 10px 22px;
}
```

An "On this page" list works the same way in a column: a scroll spy sets `aria-current="location"` on the section's link, and `--eui-fluid-hover-inset-block` takes half the old row gap. Restyle the highlight with `[data-fluid-hover-highlight]` (it defaults to `--eui-muted` and `--eui-radius-sm`). `--eui-fluid-hover-glide` (376 ms) and `--eui-fluid-hover-ease` set the glide, a critically damped spring from `springLinearEasing({ stiffness: 1200 })`. `--eui-fluid-hover-hold` (150 ms) is how long the highlight stays put when the pointer is in the container but on no link, such as its padding, before it returns to the current link.

Limits:

- **Firefox jumps instead of gliding.** It moves the highlight to the right link but does not animate anchor-positioned insets (MDN marks this `false` for Firefox; caniuse note 4 covers Firefox 147–164). It also drops the highlight at once instead of fading it.
- **Pointer beats keyboard while hovering.** While the pointer rests on a link in the container, the highlight stays there. Keyboard focus on another link in that container shows only its focus ring.
- **No highlight before Safari 26, Chrome 125 or Firefox 147.** The rules sit inside `@supports (anchor-name: --a)`, so older browsers show the links with their own styles.
- **Reduced motion.** Under `prefers-reduced-motion: reduce` the highlight jumps between links and only fades.

## Verification

```bash
bun install
bun run verify
```

`bun run verify` runs `tsc --noEmit`, `tsc -p tsconfig.build.json`, the Vitest tests (`bun run test`), `check:docs` (verifies `AGENTS.md` and `llms.txt` match `src/`), `pack` (writes `artifacts/effect-ui-extra-<version>.tgz` with the published manifest), `check:tarball` (fails when an `exports` or `bin` target is missing from the tarball), `check:consumer` (installs that tarball into a fresh project with `bun add`, and copies the source for the git-install mode, then type-checks and runs all 8 exports and the `effect-ui-extra` bin in each), and `check:size` (enforces per-subpath gzipped budgets in `size-budget.json`).

`bun run pack` exists because `bun pm pack` 1.4.5 and `npm pack` 12.2.3 both keep the source-first `exports` and `bin` and ignore `publishConfig`. A plain `bun publish` would ship a package that fails to import. The pack step builds, writes the published manifest (`publishConfig`'s `exports` and `bin`, no `scripts`, `devDependencies` or `publishConfig`) into a staging folder and packs that folder with Bun.

`bun run check:fluid-hover` drives the fluid hover in Playwright's Chromium and WebKit, because happy-dom does not lay out anchor positioning. It covers the highlight at rest, on hover, after leaving, on Tab, its glide and its reduced-motion jump, the pointer in a visual gap, and taps in a gap. Install the browsers first with `bunx playwright install chromium webkit`. CI installs them itself and runs the check on `main` and for pull requests that can affect it (`scripts/test-ci.ts`).

## Releasing

Every release waits for the maintainer's 2FA approval on npm, and no npm write token is ever stored in this repository.

Wait for the full CI run on `main` to move `tested` to the release commit before you push a tag or start a manual release. The tag or branch you select must still match `tested` when the workflow uploads the tarball and when it stages it on npm. The production playground has a stricter rule. Both automatic and manual deployments require `main` and `tested` to point to the same commit.

1. In a release pull request, bump `version` in `package.json` and run `bun run gen:docs`. Merge it and wait for CI to pass on `main`.
2. Tag the merge commit `v<version>` and push the tag. The **Release** workflow (`.github/workflows/release.yml`) runs `verify`, refuses a tag that differs from `package.json`, packs, checks the tarball, installs it into a fresh project, and uploads the tarball with its SHA-256 as the `npm-tarball` artifact. The SHA-256 is also printed in the "Pack the tarball" step's log. A manual run (**Run workflow**) skips the tag check only if you select a branch.
3. **First releases (no trusted publisher yet):** download the `npm-tarball` artifact, check it with `sha256sum --check effect-ui-extra-<version>.tgz.sha256`, log in with `npm login` (2FA), run `npm stage publish ./effect-ui-extra-<version>.tgz --access public`, then approve it with `npm stage approve <stage-id>` and 2FA. These versions carry no provenance.
4. **One-time step for the second release:** right before tagging it, add a trusted publisher on npmjs.com for this repository and `release.yml`, allowed only `npm stage publish`. Then set the repository variable `NPM_TRUSTED_PUBLISHER` to `true` (`gh variable set NPM_TRUSTED_PUBLISHER --body true`) and push the tag **within 2 days**, because a new trusted publisher expires unless it completes a publish in that time. From then on the workflow's **Stage on npm** job stages the checked tarball through short-lived OIDC credentials with provenance, and the release goes public when the maintainer runs `npm stage approve` with 2FA.

## Upgrading to the first npm release

These changes land before the first npm release (0.6.0), so importers of a 0.5.x commit pin change these lines:

- **Subpath:** the presets subpath is now `effect-ui-extra/presets`. Change the import path, for example `import { VISUAL_PRESETS } from "effect-ui-extra/presets"`. The root namespace `Registry` is now `Presets`.
- **Bin:** the CLI's bin is now `effect-ui-extra`, so run `bunx effect-ui-extra init|info|prompt|preset|mcp` and register `bunx effect-ui-extra mcp` as the MCP server. The MCP server reports its name as `effect-ui-extra`.
- **Library exports:** the CLI and MCP entry points (`runCli`, `runInit`, `runPreset`, `handleMcpRequest`, `runMcpServer` and their types) are no longer exported; use the bin.

## Decisions

- [Registry vs shadcn-effect](docs/adr/registry-vs-shadcn-effect.md) (accepted 2026-12-03): drop the registry's copy-paste components and keep its preset and theme layer, now that `shadcn-labs/shadcn-effect` ports shadcn/ui to the same `effect/ui/kit`. Since 2026-12-28, Fibre UI is the second component source.

## Design principles

[The design principles](https://github.com/MaxFabian25/effect-config/blob/main/PRINCIPLES.md) that it shares with effect-config, effect-ui-agent and effect-visual say what it builds and what it gives up for that.

## License

MIT
