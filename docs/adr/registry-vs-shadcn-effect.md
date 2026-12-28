# Registry vs shadcn-effect

Decision record, accepted on 2026-12-03. The maintainer chose option C. On 2026-12-04 the maintainer replaced the fallback to option B with a revisit trigger, and on 2026-12-28 replaced that trigger with [a second component source](#update-of-2026-12-28-fibre-ui-is-the-second-source).

## Question

`effect-ui-extra/registry` ships 82 copy-paste blueprints in `src/registry/items/`, built to match shadcn/ui's component names. `shadcn-labs/shadcn-effect` was created on 2026-11-28. It is a community port of shadcn/ui onto the same `effect/ui/kit`. Should this package keep, narrow or drop its blueprints?

## Recommendation

Drop the blueprints and point users at shadcn-effect for components. Keep the preset and theme layer (8 WCAG-audited styles, preset codes, theme CSS), the `effect-ui init` and `preset` commands, and the MCP preset and audit tools.

These findings decide it:

- **Coverage.** shadcn-effect has all 64 shadcn/ui names this registry has. For those 64 names it exports 522 symbols against this registry's 195, and it ships 193 installable examples for them. It also has 12 more components, 11 of them kit-based, and 27 blocks (measured, [C4], [C5]).
- **Behaviour.** Under the same APG audits on 13 shared patterns, the two registries pass and fail the same patterns, with one exception. This registry's hand-written `radio-group` fails the radio-group pattern, and shadcn-effect's kit-based one passes it (measured, [C8]).
- **Use.** No consumer of the blueprints turned up on npm, among forks, or in the maintainer's local clones. The one downstream import found, in `effect-visual`, uses `VISUAL_PRESETS` and no blueprint (measured, [C14], [C15]). Meanwhile, item templates took 514 of the 929 changed lines in the Effect 4.2.0 upgrade (#14) (measured, [C12]).

The preset layer is what this package does better. effect-ui-extra's contrast audit finds 5 of 17 token pairs below WCAG 2.1 AA in shadcn-effect's light theme. The same audit passes all 8 of this package's styles in light and dark (measured, [C9], [C6]).

The main risk is shadcn-effect's age. It is six days old, has one author and 8 stars. If it goes quiet, users can take components from Fibre UI (see the update below).

## Update of 2026-12-28: Fibre UI is the second source

[Fibre UI](https://github.com/tonycastanheira/fibre-ui) appeared on 2026-12-10, and version 0.1.0 reached npm on 2026-12-18. It is an MIT-licensed design system on the same `effect/ui/kit`, installed with the shadcn CLI. Its README counts more than 160 components.

**Decision.** The maintainer kept option C and named Fibre UI as a second place to get components. This replaces the plan to restore option B's 18 items if shadcn-effect had no commits for 60 days. Those items stay in git history.

**Why this package keeps its course.** Fibre UI checks theme contrast too, with `Theme.audit`, but that reads hex colours only. Its README, roadmap and `src/Theme.ts` show no OKLCH, APCA or Display P3 checks, no preset codes, and no ARIA pattern or right-to-left checkers for other people's components (read at `33f34ef`).

**Test of the presets on its components** (measured at `33f34ef`, on 2026-12-28):

- **Dark mode was broken.** Fibre UI's default theme sets its dark colours on `:root.dark:not([data-theme])`, which outranked the `.dark.dark` of `--format shadcn`. Only 8 of the 31 variables took the preset's value. The selectors are now `:root.dark.dark.dark` and `html .dark`, and `bun run check:shadcn-browser` covers them.
- **A panel with its own theme.** Fibre UI's guide gives one panel another theme with `data-theme` on that element. Such a panel keeps its Fibre UI theme beside a preset. The first repair, `.dark.dark.dark.dark`, broke that for a panel with the `dark` class of its own, which got the preset's colours.
- **Text on the component pages.** axe-core's `color-contrast` rule ran in Chromium on the previews of all 162 component pages, in light and dark. Fibre UI's own theme had 0 failures. With each of the 8 styles, and Fibre UI's theme chosen through `data-theme`, one label failed, in 5 light styles: the "done" status of a tool call, at 4.42:1 or more. axe could not decide on 161 text elements in each run. With the new selector and the README's block, and no `data-theme`, the same scan found 0 failures for the 8 styles and 4 preset codes.
- **Colours that no page shows at rest.** The remaining failures are roles that the preset doesn't write, such as `brand` under the pointer. Fibre UI's own theme fails the same pairs. The block in the README's [Presets with Fibre UI](../../README.md#presets-with-fibre-ui) maps these roles to the preset, and then every text pair that the test lists passes for all 8 styles and 1,200 preset codes (`tests/presets/Shadcn.test.ts`).

**Not tested:** the look of the components, their keyboard and screen-reader behaviour, and an install into an app through the shadcn CLI.

## Evidence

Labels: **measured** means a command in [Commands](#commands) showed it. **Inferred** means a reading that no command showed directly. shadcn-effect was read at `3fc495d` (2026-12-03), this repository at `8c398b7`.

### Coverage

| Group                                                  | Count | Names                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same name in both                                      | 64    | See [the item table](#item-table)                                                                                                                                                                                                                                                                                                                  |
| This registry only, close counterpart in shadcn-effect | 12    | `cn` (shadcn-effect's `utils`), `chart-area`, `chart-bar`, `chart-line`, `chart-pie`, `chart-radar`, `chart-radial` (its `chart` item plus 46 chart examples), `block-auth` (`login-01` to `-05`), `block-signup` (`signup-01` to `-05`), `block-dashboard` (`dashboard-01`), `block-sidebar-inset`, `block-sidebar-icons` (`sidebar-01` to `-16`) |
| This registry only, no counterpart                     | 6     | `data-table`, `dialog-card`, `block-otp`, `block-settings`, `block-ai-chat`, `block-calendar-presets`                                                                                                                                                                                                                                              |
| shadcn-effect only, components                         | 12    | `autocomplete`, `checkbox-group`, `date-field`, `date-picker`, `file-drop`, `form`, `meter`, `number-field`, `sortable-list`, `toolbar`, `typography`, `virtual-list`                                                                                                                                                                              |
| shadcn-effect only, blocks                             | 27    | `dashboard-01`, `login-01` to `-05`, `signup-01` to `-05`, `sidebar-01` to `-16`                                                                                                                                                                                                                                                                   |

- This registry has 82 items at runtime (measured, [C1]). The earlier count of 83 came from `rg 'name: "…"'`, which also matched `name: "email"` inside a form template.
- shadcn-effect has 103 item manifests: 76 components and 27 blocks. Its build writes 327 items plus `init`, because every example is an installable item. The live `registry.json` lists 328 entries: 76 components, 27 blocks, 221 examples, 3 helpers and `init` (measured, [C2], [C3]).
- The "close counterpart" column matches by name and description. I did not compare those items' markup (inferred).
- The 6 items with no counterpart depend on 11 shared-name items. Keeping them means keeping 18 items in total (measured, [C13]).

### Behaviour

For 20 of the 64 shared names, both files wrap the same kit parts. For 28 more, neither file imports the kit. For the other 16 they differ, and for 12 of those this registry uses no kit part where shadcn-effect does: `button`, `item`, `button-group`, `input`, `field`, `checkbox`, `radio-group`, `toggle`, `toggle-group`, `command`, `avatar` and `progress` (measured, [C5]). Where a file wraps a kit part, keyboard, focus and ARIA come from the kit (inferred).

The audits below ran effect-ui-extra's own checkers on both registries in `TestHost`, with no DOM and no browser.

**APG patterns** (measured, [C8]). shadcn-effect was tested through its own `*-demo` examples, and this registry through demos I wrote with each item's helper.

| Item            | Pattern       | effect-ui-extra violations | shadcn-effect violations | Rules hit                                                  |
| --------------- | ------------- | -------------------------- | ------------------------ | ---------------------------------------------------------- |
| `switch`        | `switch`      | 0                          | 0                        |                                                            |
| `checkbox`      | `checkbox`    | 0                          | 0                        |                                                            |
| `collapsible`   | `disclosure`  | 0                          | 0                        |                                                            |
| `accordion`     | `accordion`   | 0                          | 0                        |                                                            |
| `tabs`          | `tabs`        | 0                          | 0                        |                                                            |
| `radio-group`   | `radio-group` | 2                          | 0                        | `keyboard-arrow-down`, `keyboard-arrow-horizontal-forward` |
| `toolbar`       | `toolbar`     | no item                    | 0                        |                                                            |
| `slider`        | `slider`      | 0                          | 0                        |                                                            |
| `dialog`        | `dialog`      | 0                          | 0                        |                                                            |
| `alert-dialog`  | `alertdialog` | 0                          | 0                        |                                                            |
| `select`        | `combobox`    | 1                          | 1                        | `combobox-accessible-name`                                 |
| `combobox`      | `combobox`    | 0                          | 0                        |                                                            |
| `dropdown-menu` | `menu`        | 0                          | 0                        |                                                            |
| `menubar`       | `menubar`     | 2                          | 2                        | `menubar-arrow-forward`, `roving-tabindex-count`           |

- **`radio-group`.** This registry's item draws its own `role="radio"` buttons. Its arrow-key handler changes the selection but never moves focus, so focus stays on a button whose `tabindex` turns to `-1`. shadcn-effect's item wraps the kit's `RadioGroup` (measured by the audit; the cause is inferred from reading `styledRadioGroup`).
- **`checkbox`.** This registry's item description says it wraps the kit's `Checkbox`, but its file draws a native `<input type="checkbox">`. It passes the checkbox pattern, so only the description is wrong (measured: `src/registry/items/forms.ts` imports no kit part for it).
- **`select`.** Both demos leave the trigger without a label. This registry's `styledSelect` takes an optional `label`, and my demo did not pass one. shadcn-effect's demo copies shadcn/ui's demo, which has no label either (inferred: a demo gap on both sides).
- **`menubar`.** Both fail with the same two rules. The kit uses the menubar root as the Tab stop until it mounts (kit docs in `effect/ui/kit/Menubar.ts`). Because both registries fail the same way, the cause lies below them, in the kit or in `TestHost` (inferred). I did not check it in a browser.
- **Check of the check.** Each audit reports a missing widget when given the wrong demo, for example `tabs` on the switch demo reports `tablist-missing`. So a result of 0 means the widget was found and driven (measured, [C8]).

**Rendering, markup and names** (measured, [C7]).

| Target                              | Count | Render or mount errors | SSR purity violations | `checkMarkup` flags | `checkAccessibleNames` flags |
| ----------------------------------- | ----- | ---------------------- | --------------------- | ------------------- | ---------------------------- |
| shadcn-effect examples and blocks   | 248   | 0                      | 0                     | 10 targets          | 9 targets                    |
| effect-ui-extra blocks and my demos | 22    | 0                      | 0                     | 0                   | 3 targets                    |

- The 10 flagged shadcn-effect targets hold 20 broken `aria-labelledby` references, all `broken-aria-ref`. 17 come from a documented kit choice. A kit menu group, and a kit progress bar, always point `aria-labelledby` at a label part, and shadcn-effect does not always draw that part. The other 3 are shadcn-effect's own mistake, in `sidebar-07`, `-10` and `-15`, where the "Teams" label sits inside its group without the `group` option (measured: the flagged ids; the cause is inferred from the kit source and `blocks/shared/sidebar.ts`). A missing reference makes the browser skip `aria-labelledby`, so the user-facing effect is small (inferred).
- The name flags on both sides are unlabelled tablists, select triggers, a listbox, a radiogroup and a menubar in demos. Most mirror shadcn/ui's own demos. axe-core does not require a name on a tablist (inferred).

### Styling and theme

|                | effect-ui-extra                                                                                                                   | shadcn-effect                                                                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classes        | Its own Tailwind classes on `--eui-*` tokens, with `motion-reduce` variants and enlarged hit areas                                | shadcn/ui's Nova classes, copied verbatim by project rule (its `AGENTS.md`, "Writing a component")                                                                                                                            |
| Styles         | 8 styles plus `v1-…` preset codes, all passing the contrast audit (measured, [C6])                                                | One style, Nova on neutral. Commit `1543e5a` ("one registry, Nova and Lucide only") deleted 19,931 lines, including the theme and style pages (measured, [C11])                                                               |
| Theme contrast | 0 failures across the 8 styles (measured, [C6])                                                                                   | Light: 5 of 17 pairs fail, including `input` on `background` at 1.26:1 (needs 3:1) and `muted-foreground` on `muted` at 4.34:1 (needs 4.5:1). Dark: 3 of 17 fail, and 1 of those comes from my token mapping (measured, [C9]) |
| `cn`           | Joins strings. `cn("px-4", "px-2")` keeps both                                                                                    | `clsx` + `tailwind-merge`. `cn("px-4", "px-2")` keeps `px-2` (measured, [C10])                                                                                                                                                |
| Icons          | `inline-svg`, `lucide` or `tabler`, switchable                                                                                    | Lucide only                                                                                                                                                                                                                   |
| API shape      | One helper per item, such as `styledSelect(h, { items, … })`                                                                      | shadcn/ui's part names, such as `SelectTrigger`, `SelectContent`, `SelectItem` and `SelectGroup`                                                                                                                              |
| CSS variables  | `--eui-*` and `--color-*`, including `--color-chart-1` to `-6`. There is no `--card`, `--popover`, `--secondary` or `--sidebar-*` | shadcn/ui's variable names (measured, [C3])                                                                                                                                                                                   |

Because the variable names differ, this package's presets cannot theme shadcn-effect components without an adapter (measured from the two variable lists). No such adapter exists yet.

### Install route and tooling

|                           | effect-ui-extra                                                                                                                                                                           | shadcn-effect                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install                   | `effect-ui init`, then `effect-ui add button dialog select`. Exit 0, and strict `tsc` passes (measured, [C16])                                                                            | `shadcn init https://shadcn-effect.com/r/init.json`, then `shadcn add @shadcn-effect/button …`. Exit 0, and strict `tsc` passes. It needs a Vite project with Tailwind first (measured, [C16]) |
| Packages added to the app | `effect`. Seven files also import `effect-ui-extra/widgets` (`command`, `carousel`, `resizable`, `pagination`, `data-table`, two blocks)                                                  | `effect`, `class-variance-authority`, `clsx`, `tailwind-merge`, `tw-animate-css`, `shadcn` (measured, [C16])                                                                                   |
| Agent access              | Its own MCP server with 8 tools: 5 for items, 2 for presets, 1 for the audit checklist                                                                                                    | The shadcn CLI's MCP server, pointed at the `@shadcn-effect` registry (its `src/docs/mcp.md`)                                                                                                  |
| Other CLI commands        | `diff`, `apply`, `icon-pack`, `@org/item` custom registries, `registry validate` and `build`                                                                                              | The shadcn CLI's own commands, which include namespaced registries (inferred)                                                                                                                  |
| Own checks                | Strict `tsc` on all 82 items, `checkServer` on 9 blocks, three play tests, contrast audit of 8 styles. `bun run build && bun test tests/registry` printed 7 pass, 0 fail (measured, [C6]) | `pnpm check` (types of components, examples and site), `pnpm registry:build`, `pnpm build` (86 prerendered pages). All exit 0. It has no behaviour or accessibility tests (measured, [C6])     |

### Effect version, licence, activity

|                  | effect-ui-extra                                                           | shadcn-effect                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Effect           | `effect@4.2.0` (peer `^4.2.0`)                                            | `effect@4.2.0` in the lockfile (measured, [C2])                                                                                                                                                                                                                                                       |
| Licence          | MIT                                                                       | MIT, "Copyright (c) 2026 Shadcn Labs". Classes and theme come from shadcn/ui under MIT (its `DEVELOPMENT.md`)                                                                                                                                                                                         |
| Age and activity | Created 2026-11-27. The registry was built on 2026-11-28 in #3, #4 and #6 | Created 2026-11-28. 9 commits from 2026-11-29 to 2026-12-03, all by one author. 8 stars, 0 forks, 0 issues or PRs (measured, [C11])                                                                                                                                                                   |
| Maintainers      | This repository's owner                                                   | One author. The `shadcn-labs` organisation has 33 public repositories and 1 public member. The same author's earlier ports had mixed runs. `shadcn-lynx` has 30 commits from 2026-05-20 to 2026-06-15 and none since. `shadcn-cssinjs` has 73 commits from 2026-06-11 to 2026-12-02 (measured, [C11]) |
| Contributions    | Pull requests to this repository                                          | Issue first, DCO sign-off, classes copied verbatim from shadcn/ui (its `CONTRIBUTING.md`)                                                                                                                                                                                                             |

### Features unique to each

- **Only effect-ui-extra:** APG pattern, direction, name and markup checkers (`effect-ui-extra/a11y`), `checkServer`, the OKLCH theme engine with WCAG and APCA audits, 8 audited styles with preset codes, switchable icon packs, the 6 items with no counterpart, and a registry with no dependency beyond `effect`.
- **Only shadcn-effect:** shadcn/ui's API and look, 221 installable examples, 27 blocks, 11 more kit-based components (`autocomplete`, `date-picker`, `file-drop`, `form`, `number-field`, `sortable-list`, `toolbar`, `virtual-list` and others), richer parts on shared items, `tailwind-merge` overrides, a docs site, and install through the standard shadcn CLI and its MCP server.

## Options

| Option                                                    | What changes                                                                                                                                                        | For                                                                                                                                       | Against                                                                                                                                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Keep everything**                                    | Nothing                                                                                                                                                             | Owned. All items get the 8 audited styles. Fewer packages to install                                                                      | Duplicates 64 names with a fuller port. Diverges from shadcn/ui's API. Carries the `radio-group` defect. Item templates dominate upgrade churn. No known consumer                           |
| **B. Narrow to what shadcn-effect lacks**                 | Remove 64 items and keep the 18-item closure of the 6 unique items. Keep all machinery                                                                              | Keeps the unique blocks and presets                                                                                                       | Still a second registry with its own `button`, `card` and `cn`, on different tokens. Keeps the whole CLI and custom-registry surface for 18 items                                           |
| **C. Drop the items, keep the theme layer** (recommended) | Remove all 82 items and the item machinery. Keep presets, theme CSS, `init`, `preset`, `info` and the preset and audit MCP tools. Point the README at shadcn-effect | One component source with shadcn/ui's API. This package keeps doing what shadcn-effect lacks. Removes the largest source of upgrade churn | Drops the 6 unique items (they stay in git history). Relies on a six-day-old project for components                                                                                         |
| **D. Contribute upstream**                                | Issues or PRs on shadcn-effect                                                                                                                                      | Could fix the "Teams" label bug and add accessibility checks there                                                                        | Their rule to copy shadcn/ui classes verbatim likely rules out theme or contrast changes (inferred). A public action in the maintainer's name. Complements A to C and does not replace them |

## Recommended change

Option C, as two pull requests. PR 1 starts after #19, which adds a command to `src/registry/cli.ts`, lands. This record changes no code.

**PR 1: remove the blueprints.** Line counts are measured on `8c398b7`. Which parts survive is a design sketch.

- **Delete:** `src/registry/items/*.ts` (7 files, 5,875 lines), `catalog.ts` (147), `customRegistry.ts` (305) and `icons.ts` (155).
- **Shrink:**
  - `cli.ts` (789 lines) keeps `init` (theme CSS and config only), `preset`, `info` and `mcp`.
  - `mcp.ts` (430) keeps `list_presets`, `compose_preset` and `get_audit_checklist`.
  - `schema.ts` (118) drops `RegistryItem`, `RegistryFile`, `installed`, `registries` and `iconPack`.
  - `index.ts` drops the item exports.
- **Behaviour.** `effect-ui add`, `list`, `search`, `view`, `docs`, `apply`, `diff`, `icon-pack` and `registry` go away, along with the 5 item MCP tools. `VISUAL_PRESETS`, `generatePresetCss` and preset codes stay, so `effect-visual` keeps working.
- **Tests.** `tests/registry/Registry.test.ts` (931 lines) keeps the 8-style contrast audit, preset codes, `init` and `preset`, the preset MCP tools and the version test. It drops the item compile, block, custom-registry and item MCP tests. `scripts/check-consumer.ts` line 154 drops its `REGISTRY_ITEMS.length >= 82`, `parseNamespacedItem`, `generateIconModule` and `validateCustomRegistry` checks. `size-budget.json` lowers the `effect-ui-extra/registry` budget (52,736 bytes). `scripts/verify-faults.ts` still targets `schema.ts` (measured), so its planted faults must still apply.
- **Docs.** `README.md` line 15 and `package.json` `description` point to shadcn-effect for components. The summary in `scripts/gen-docs.ts` line 64 changes, then `bun run gen:docs` regenerates `AGENTS.md` and `llms.txt`.
- **Revisit trigger (dropped on 2026-12-28).** It said to restore option B's 18 items from git if shadcn-effect had no commits for 60 days. [Fibre UI as the second source](#update-of-2026-12-28-fibre-ui-is-the-second-source) replaces it.
- **Why the fallback was replaced.** The first version of this record said to take option B if `gh api 'repos/shadcn-labs/shadcn-effect/commits?since=2026-12-04T00:00:00Z' --jq length` printed 0 when PR 1 was ready. Run at 00:16 CET on 2026-12-04, it printed 0. Its start time, 00:00 UTC, is 01:00 CET, so no commit could have counted yet. The newest commit was then `3fc495d` (2026-12-03 07:14 UTC), the one this record compares against. Sixteen quiet hours cannot show that a project has stopped, and the removal can be undone from git. So the maintainer chose C at once, with the 60-day trigger.

**PR 2 (optional): a shadcn variable adapter for presets.** `effect-ui preset --format shadcn` would write `--background`, `--card`, `--popover`, `--secondary`, `--sidebar-*` and `--chart-*`, so the 8 audited styles can theme shadcn-effect components. Its test would run `auditThemeContrast` on the written values. This is untested.

**Outside this repository.** The maintainer's agent guidance for this stack describes the 82 blueprints and needs the same pointer. The "Teams" label bug is reported upstream as [shadcn-labs/shadcn-effect#1](https://github.com/shadcn-labs/shadcn-effect/issues/1) (option D, alongside C).

## Limits

- All behaviour checks ran in `TestHost` with no DOM. I ran no browser and took no screenshots, so this record makes no visual judgement.
- shadcn-effect's demos take no props, so I checked no RTL or vertical variants there.
- I wrote this registry's demos. They may not show each helper at its best, as the missing `label` on `styledSelect` shows.
- Export and line counts come from a regular expression over `export` and kit `import` lines, not from the TypeScript compiler.
- The contrast mapping is mine: `surface` is `card`, `inputBorder` is `input`, and `destructiveForeground` is white. Nova's destructive button draws destructive text on a tinted background, so the dark-mode `destructiveForeground` failure does not apply to it.
- The activity figures describe six days.

## Commands

Scratch setup for [C7] and [C8]: shadcn-effect's `registry/` was copied into a scratch folder, `@/*` was mapped with `tsconfig` paths, and `effect` was linked from this repository's `node_modules`. Both repositories pin `effect@4.2.0`, so both registries ran on one Effect instance. This registry's items were written with `runInit` and `runAdd`, as `tests/registry/Registry.test.ts` does. The harness scripts are attached to the pull request that adds this file.

- **C1** A script that imports `REGISTRY_ITEMS` from `src/registry/catalog.ts` prints 82 items. `rg -o --no-filename 'name: "[a-z0-9-]+"' src/registry/items | sort -u` gives 83, the extra being `email`.
- **C2** In a shadcn-effect clone at `3fc495d`: `jq` over `registry/items/*.json`, `rg 'effect@4' pnpm-lock.yaml`, `pnpm registry:build`.
- **C3** `curl -sL https://shadcn-effect.com/r/registry.json | jq '.items[].type' | sort | uniq -c`, and the same for `r/init.json` (`.cssVars`, `.dependencies`).
- **C4** `comm` over the sorted item names of both registries.
- **C5** For each shared name, a script that counts kit names imported from `effect/ui/kit` and `^export` statements in each file.
- **C6** Here: `bun run build && bun test tests/registry`. In shadcn-effect: `pnpm install --frozen-lockfile && pnpm check && pnpm registry:build && pnpm build`. Its `.github/workflows/ci.yml` runs only those three commands, and `fd -e test.ts -e spec.ts` finds no test files.
- **C7** For every prop-less component, `auditServer` (`effect-ui-extra/page`), then `auditMarkup` on the HTML, then `auditAccessibleNames` on `HtmlPlay.make(component, {})`, all under `TestHost.layer()`, `A11yFocus.layer` and `TestClock.layer()`. `bun test tests/page/CheckServer.test.ts tests/a11y/Markup.test.ts tests/a11y/NameCheck.test.ts` printed 7 pass, so those checkers catch planted defects.
- **C8** `auditPattern(play, pattern)` on 14 shadcn-effect demos and 13 of mine, plus 3 wrong-pattern runs, which reported `tablist-missing`, `menu-missing` and `role-missing`.
- **C9** `themeContrastPairs` and `auditThemeContrast` (`effect-ui-extra/theme`) on `init.json` `cssVars.light` and `cssVars.dark`.
- **C10** `cn("px-4 bg-primary", "px-2 bg-red-500")` with each registry's `cn`.
- **C11** `gh api repos/shadcn-labs/shadcn-effect`, `…/contributors`, `…/issues?state=all`, `orgs/shadcn-labs/repos`, `orgs/shadcn-labs/public_members`, and `…/commits` for `shadcn-lynx`, `shadcn-remix` and `shadcn-cssinjs`. `git show --stat 1543e5a` in the clone.
- **C12** `git show --shortstat --format= b062dff -- src/registry/items` against the same without a path filter.
- **C13** `resolveRegistryTree(["data-table", "dialog-card", "block-otp", "block-settings", "block-ai-chat", "block-calendar-presets"])` returns 18 items.
- **C14** `npm view effect-ui-extra` returns E404. `gh api repos/MaxFabian25/effect-ui-extra` shows `forks_count: 0`.
- **C15** `rg -l 'effect-ui-extra/registry|effect-ui\.json|effect-ui add'` across the maintainer's local clones. Only `effect-visual/src/theme/styles.ts` imports the registry, for `VISUAL_PRESETS`.
- **C16** In a Vite and Tailwind scratch app: `shadcn init https://shadcn-effect.com/r/init.json --yes`, `shadcn add @shadcn-effect/button @shadcn-effect/dialog @shadcn-effect/select @shadcn-effect/dialog-demo --yes`, `tsc --noEmit`. In an empty folder: `bun src/cli/index.ts init`, `bun src/cli/index.ts add button dialog select`, `tsc --noEmit`.

## Item table

The 64 names both registries share. "none" means the file imports nothing from `effect/ui/kit`. The effect-ui-extra versions of `command`, `carousel`, `resizable` and `pagination` import from `effect-ui-extra/widgets` (measured, [C5]).

| Item               | Kit part (effect-ui-extra)   | Kit part (shadcn-effect)                                             | Exports (eux / se) | se examples |
| ------------------ | ---------------------------- | -------------------------------------------------------------------- | ------------------ | ----------- |
| `button`           | none                         | `Button`                                                             | 4 / 4              | 10          |
| `badge`            | none                         | none                                                                 | 3 / 3              | 2           |
| `alert`            | none                         | none                                                                 | 2 / 6              | 2           |
| `card`             | none                         | none                                                                 | 6 / 7              | 1           |
| `empty`            | none                         | none                                                                 | 1 / 7              | 4           |
| `item`             | none                         | `Separator`                                                          | 2 / 13             | 5           |
| `kbd`              | none                         | none                                                                 | 2 / 2              | 3           |
| `skeleton`         | none                         | none                                                                 | 1 / 1              | 2           |
| `spinner`          | none                         | none                                                                 | 1 / 1              | 5           |
| `breadcrumb`       | none                         | none                                                                 | 2 / 7              | 2           |
| `button-group`     | none                         | `Separator`                                                          | 1 / 5              | 6           |
| `input-group`      | none                         | none                                                                 | 3 / 8              | 1           |
| `sheet`            | `Dialog`                     | `Dialog`                                                             | 2 / 11             | 2           |
| `sidebar`          | none                         | none                                                                 | 9 / 31             | 1           |
| `chart`            | none                         | none                                                                 | 4 / 24             | 46          |
| `input`            | none                         | `Input`                                                              | 2 / 2              | 6           |
| `textarea`         | none                         | none                                                                 | 2 / 3              | 5           |
| `label`            | none                         | none                                                                 | 2 / 1              | 1           |
| `field`            | none                         | `Field`, `Fieldset`                                                  | 1 / 19             | 1           |
| `checkbox`         | none                         | `Checkbox`                                                           | 2 / 4              | 4           |
| `switch`           | `Switch`                     | `Switch`                                                             | 3 / 6              | 3           |
| `radio-group`      | none                         | `RadioGroup`                                                         | 3 / 5              | 2           |
| `select`           | `Select`                     | `Select`                                                             | 5 / 11             | 2           |
| `native-select`    | none                         | none                                                                 | 2 / 3              | 2           |
| `combobox`         | `Combobox`                   | `Combobox`                                                           | 7 / 12             | 2           |
| `input-otp`        | `OTPField`                   | `OTPField`                                                           | 3 / 5              | 2           |
| `slider`           | `Slider`                     | `Slider`                                                             | 5 / 7              | 4           |
| `calendar`         | `Calendar`                   | `Calendar`, `CalendarEvents`, `RangeCalendar`, `RangeCalendarEvents` | 5 / 16             | 4           |
| `toggle`           | none                         | `Toggle`                                                             | 2 / 4              | 3           |
| `toggle-group`     | none                         | `ToggleGroup`                                                        | 2 / 4              | 2           |
| `alert-dialog`     | `AlertDialog`                | `AlertDialog`                                                        | 1 / 12             | 2           |
| `drawer`           | `Drawer`                     | `Drawer`, `DrawerProvider`                                           | 4 / 11             | 4           |
| `popover`          | `Popover`                    | `Popover`                                                            | 3 / 8              | 1           |
| `tooltip`          | `Tooltip`                    | `Tooltip`, `TooltipProvider`                                         | 2 / 5              | 2           |
| `hover-card`       | `PreviewCard`                | `PreviewCard`                                                        | 2 / 4              | 1           |
| `dropdown-menu`    | `Menu`                       | `Menu`                                                               | 5 / 19             | 3           |
| `context-menu`     | `ContextMenu`                | `ContextMenu`                                                        | 2 / 15             | 1           |
| `menubar`          | `Menubar`                    | `Menu`, `Menubar`                                                    | 4 / 17             | 1           |
| `navigation-menu`  | `NavigationMenu`             | `NavigationMenu`                                                     | 5 / 9              | 1           |
| `toast`            | `ToastProvider`              | `ToastProvider`                                                      | 3 / 9              | 1           |
| `sonner`           | `ToastProvider`              | `ToastProvider`                                                      | 3 / 9              | 2           |
| `command`          | none                         | `Autocomplete`                                                       | 4 / 11             | 1           |
| `dialog`           | `Dialog`                     | `Dialog`                                                             | 2 / 10             | 4           |
| `accordion`        | `Accordion`, `AccordionItem` | `Accordion`, `AccordionItem`                                         | 5 / 8              | 4           |
| `collapsible`      | `Collapsible`                | `Collapsible`                                                        | 3 / 5              | 1           |
| `tabs`             | `Tabs`                       | `Tabs`                                                               | 5 / 7              | 3           |
| `avatar`           | none                         | `Avatar`                                                             | 1 / 9              | 4           |
| `aspect-ratio`     | none                         | none                                                                 | 1 / 1              | 1           |
| `progress`         | none                         | `Progress`                                                           | 1 / 6              | 2           |
| `separator`        | `Separator`                  | `Separator`                                                          | 1 / 1              | 1           |
| `scroll-area`      | `ScrollArea`                 | `ScrollArea`                                                         | 5 / 6              | 2           |
| `resizable`        | none                         | none                                                                 | 3 / 4              | 1           |
| `pagination`       | none                         | none                                                                 | 3 / 8              | 1           |
| `carousel`         | none                         | none                                                                 | 4 / 9              | 3           |
| `direction`        | none                         | none                                                                 | 1 / 1              | 1           |
| `message-scroller` | none                         | none                                                                 | 1 / 7              | 1           |
| `bubble`           | none                         | none                                                                 | 3 / 7              | 2           |
| `table`            | none                         | none                                                                 | 9 / 8              | 1           |
| `message`          | none                         | none                                                                 | 2 / 6              | 1           |
| `code-block`       | none                         | none                                                                 | 3 / 10             | 1           |
| `trace`            | none                         | none                                                                 | 5 / 11             | 1           |
| `attachment`       | none                         | none                                                                 | 1 / 12             | 1           |
| `questionnaire`    | none                         | none                                                                 | 8 / 20             | 1           |
| `marker`           | none                         | none                                                                 | 1 / 5              | 1           |
