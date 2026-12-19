import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Schema } from "effect"
import { checkTarball } from "./check-tarball.js"
import { packTarball } from "./pack.js"

const ROOT = resolve(import.meta.dirname, "..")
const PackageJsonSchema = Schema.Record(Schema.String, Schema.Unknown)
const BIN_NAME = "effect-ui-extra"
const BinSchema = Schema.Struct({ [BIN_NAME]: Schema.String })
const tmpBase = mkdtempSync(join(tmpdir(), "effect-ui-extra-consumer-"))

const run = (cmd: ReadonlyArray<string>, cwd: string) => {
  const proc = Bun.spawnSync([...cmd], {
    cwd,
    stdout: "pipe",
    stderr: "pipe"
  })
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${cmd.join(" ")}):\n${proc.stdout.toString()}\n${proc.stderr.toString()}`
    )
  }
  return proc.stdout.toString()
}

// oxlint-disable-next-line anti-slop/require-excess-property-error -- package.json carries standard npm fields beyond the subset validated here
const rawPkg = Schema.decodeUnknownSync(PackageJsonSchema)(
  JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"))
)
// oxlint-disable-next-line anti-slop/require-excess-property-error -- devDependencies lists every tool; only effect's pin is read here
const effectVersion = Schema.decodeUnknownSync(
  Schema.Struct({ effect: Schema.String })
)(rawPkg["devDependencies"]).effect

/** The tarball passed as `--tarball <path>`, or a fresh pack of `dist/`. */
const resolveTarball = (): string => {
  const args = process.argv.slice(2)
  const idx = args.indexOf("--tarball")
  if (idx !== -1) {
    const given = args[idx + 1]
    if (given === undefined) throw new Error("--tarball needs a path")
    return resolve(given)
  }
  if (!existsSync(resolve(ROOT, "dist/index.js"))) {
    throw new Error(
      "dist/ is missing. Run 'bun run build' before check:consumer."
    )
  }
  return packTarball({ outDir: join(tmpBase, "pack"), build: false })
}

try {
  // Verify the git-install mode (source-first exports) and the exact tarball
  // a release publishes, installed into a fresh project.
  for (const mode of ["git-source", "tarball"] as const) {
    const dir = join(tmpBase, mode)
    const nm = join(dir, "node_modules")
    const pkgDir = join(nm, "effect-ui-extra")
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "consumer-smoke", type: "module" }, null, 2)
    )

    if (mode === "tarball") {
      const tarball = resolveTarball()
      const problems = checkTarball(tarball)
      if (problems.length > 0) {
        throw new Error(`Tarball check failed:\n${problems.join("\n")}`)
      }
      // A real install: bun reads the packed manifest and links its bin.
      run(["bun", "add", tarball, `effect@${effectVersion}`], dir)
      console.log(`INSTALLED:${tarball}`)
    } else {
      mkdirSync(pkgDir, { recursive: true })
      // Simulate github: install where dist/ is absent
      cpSync(resolve(ROOT, "src"), join(pkgDir, "src"), { recursive: true })
      cpSync(resolve(ROOT, "styles"), join(pkgDir, "styles"), {
        recursive: true
      })
      writeFileSync(
        join(pkgDir, "package.json"),
        JSON.stringify(rawPkg, null, 2)
      )
      // Link the bin the way a package manager does: from the manifest.
      // oxlint-disable-next-line anti-slop/require-excess-property-error -- package.json carries every npm field; only bin is read here
      const installed = Schema.decodeUnknownSync(
        Schema.Struct({ bin: BinSchema })
      )(rawPkg)
      const binTarget = join(pkgDir, installed.bin[BIN_NAME])
      if (!existsSync(binTarget)) {
        throw new Error(
          `bin ${BIN_NAME} points at a missing file: ${binTarget}`
        )
      }
      chmodSync(binTarget, 0o755)
      mkdirSync(join(nm, ".bin"), { recursive: true })
      symlinkSync(binTarget, join(nm, ".bin", BIN_NAME))
    }

    // Share peer and type deps from the repo so tsc and the smoke file run.
    for (const dep of [
      "effect",
      "@effect",
      "typescript",
      "@types",
      "happy-dom"
    ]) {
      const src = resolve(ROOT, "node_modules", dep)
      if (existsSync(src) && !existsSync(join(nm, dep))) {
        symlinkSync(src, join(nm, dep))
      }
    }
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            lib: ["ES2022", "DOM"],
            types: ["bun"],
            strict: true,
            exactOptionalPropertyTypes: true,
            noUncheckedIndexedAccess: true,
            skipLibCheck: true,
            noEmit: true
          },
          include: ["smoke.ts"]
        },
        null,
        2
      )
    )

    writeFileSync(
      join(dir, "smoke.ts"),
      `import { readFileSync } from "node:fs"
import * as Root from "effect-ui-extra"
import { auditAccessibleNames, auditMarkup, checkPattern } from "effect-ui-extra/a11y"
import { checkServer, createHistoryStage, createMarkRegistry, cspLayer, getTabbables, preferencesScript, reduceFormValidation, reduceIosTouchGuard } from "effect-ui-extra/page"
import { AreaPicker, buildPaginationRange, Carousel, ColorPicker, DateTimePicker, ImageCropper, ScrollPicker, TimeInput, Timeline, Waterfall } from "effect-ui-extra/widgets"
import { computeAutoScroll, computeVirtualGrid, firstDayOfWeek, moveGridFocus, replaceTextRange, stepMove2D, stepResizeBox, transferItem, valueToRatio } from "effect-ui-extra/direct"
import { auditThemeContrast, DEFAULT_LIGHT_TOKENS, deltaEOK, resolveCssNamedColor, themeContrastPairs } from "effect-ui-extra/theme"
import { isPointInSafePolygon, reduceCarousel, reduceScrollHandoff, sectorOf, solveSpring, springLinearEasing } from "effect-ui-extra/motion"
import * as Presets from "effect-ui-extra/presets"
import { decodePresetCode, encodePresetCode, formatAgentPrompt, generatePresetCss, generateShadcnCss, listVisualPresets, shadcnTheme, VISUAL_PRESETS } from "effect-ui-extra/presets"

const cssPath = Bun.resolveSync("effect-ui-extra/theme/effect-ui.css", import.meta.dir)
const css = readFileSync(cssPath, "utf8")
if (!css.includes("@layer effect-ui")) throw new Error("CSS layer missing")

if (typeof Root.A11y.checkPattern !== "function") throw new Error("Root.A11y missing")
if (typeof Root.Presets.generatePresetCss !== "function") throw new Error("Root.Presets missing")
if ("runCli" in Presets || "handleMcpRequest" in Presets || "runMcpServer" in Presets) throw new Error("presets still exports the CLI or MCP entry points")
if (typeof checkPattern !== "function" || typeof auditAccessibleNames !== "function" || auditMarkup("<div id='a'></div>").length !== 0) throw new Error("a11y missing")
if (typeof checkServer !== "function" || typeof preferencesScript !== "function" || typeof cspLayer !== "function" || typeof reduceIosTouchGuard !== "function" || typeof getTabbables !== "function" || typeof reduceFormValidation !== "function" || typeof createHistoryStage !== "function" || typeof createMarkRegistry !== "function") throw new Error("page missing")
if (typeof TimeInput !== "function" || typeof ColorPicker !== "function" || typeof Carousel !== "function" || typeof ImageCropper !== "function" || typeof Timeline !== "function" || typeof Waterfall !== "function" || typeof AreaPicker !== "function" || typeof ScrollPicker !== "function" || typeof DateTimePicker !== "function") throw new Error("widgets missing")
if (buildPaginationRange({ page: 5, totalPages: 10 }).length === 0) throw new Error("pagination failed")
if (typeof moveGridFocus !== "function" || typeof computeAutoScroll !== "function" || typeof transferItem !== "function" || firstDayOfWeek("da-DK") !== 1 || computeVirtualGrid({ rowCount: 10, columnCount: 4, rowHeight: 40, columnWidth: 100 }, { scrollTop: 0, scrollLeft: 0, height: 200, width: 400 }).cells.length === 0 || valueToRatio(10, 1, 100, "log") <= 0 || stepMove2D({ x: 0, y: 0, width: 10, height: 10 }, 5, 0).x !== 5 || stepResizeBox({ x: 0, y: 0, width: 20, height: 20 }, "se", 10, 10).width !== 30 || replaceTextRange("ab", 1, 2, "c").value !== "ac") throw new Error("direct missing")
if (auditThemeContrast(themeContrastPairs(DEFAULT_LIGHT_TOKENS)).length !== 0 || resolveCssNamedColor("rebeccapurple") === undefined || deltaEOK("#663399", "rebeccapurple") !== 0) throw new Error("theme failed")
if (!springLinearEasing().easing.startsWith("linear(")) throw new Error("motion easing failed")
if (solveSpring(0, 0, 1).position !== 0 || typeof reduceCarousel !== "function" || typeof reduceScrollHandoff !== "function" || sectorOf(40, 0, 4) !== 1 || !isPointInSafePolygon({ x: 150, y: 120 }, { x: 100, y: 100 }, { left: 200, top: 40, right: 300, bottom: 200 })) throw new Error("motion failed")
if (Object.keys(VISUAL_PRESETS).length !== 8 || listVisualPresets().length !== 8 || decodePresetCode(encodePresetCode({ style: "luma", baseColor: "slate", accent: "blue", radius: "md" })).style !== "luma" || !generatePresetCss("luma").includes("@theme inline") || !generateShadcnCss("luma").includes("--popover:") || shadcnTheme("v1-luma-slate-blue-md").preset !== "v1-luma-slate-blue-md" || !formatAgentPrompt({ preset: "luma" }).includes("bunx effect-ui-extra init --preset luma")) throw new Error("presets failed")

console.log("CONSUMER_OK:${mode}")
`
    )

    run([resolve(ROOT, "node_modules/.bin/tsc"), "--noEmit"], dir)
    const out = run(["bun", "smoke.ts"], dir).trim()
    console.log(out)

    // Browser-only Vite-style consumer: no @types/node, DOM + ES2022 only.
    const browserDir = join(tmpBase, `${mode}-browser`)
    const browserNm = join(browserDir, "node_modules")
    mkdirSync(browserNm, { recursive: true })
    symlinkSync(pkgDir, join(browserNm, "effect-ui-extra"))
    symlinkSync(resolve(ROOT, "node_modules/effect"), join(browserNm, "effect"))
    writeFileSync(
      join(browserDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            lib: ["ES2022", "DOM", "DOM.Iterable"],
            types: [],
            strict: true,
            exactOptionalPropertyTypes: true,
            noUncheckedIndexedAccess: true,
            skipLibCheck: true,
            noEmit: true
          },
          include: ["browser.ts"]
        },
        null,
        2
      )
    )
    writeFileSync(
      join(browserDir, "browser.ts"),
      `import {
  generateShadcnCss,
  SHADCN_COLOR_VARIABLES,
  shadcnContrastPairs,
  shadcnTheme
} from "effect-ui-extra/presets"

const theme = shadcnTheme("mira")
const css = generateShadcnCss("mira")
const pairs = shadcnContrastPairs(theme.light)
if (SHADCN_COLOR_VARIABLES.length !== 31 || !css.includes(".dark.dark") || pairs.length === 0) {
  throw new Error("browser presets import failed")
}
document.documentElement.style.setProperty("--radius", theme.radius)
`
    )
    run([resolve(ROOT, "node_modules/.bin/tsc"), "--noEmit"], browserDir)
    const builtBrowser = await Bun.build({
      entrypoints: [join(browserDir, "browser.ts")],
      target: "browser",
      format: "esm",
      minify: true
    })
    if (!builtBrowser.success) {
      throw new Error(
        `Browser bundle failed (${mode}): ${builtBrowser.logs.map((l) => l.message).join("\n")}`
      )
    }
    console.log(`BROWSER_OK:${mode}`)

    const bin = join(nm, ".bin", BIN_NAME)
    const help = run([bin, "--help"], dir)
    if (!help.startsWith(`${BIN_NAME} — `)) {
      throw new Error(`${BIN_NAME} --help printed:\n${help}`)
    }
    run([bin, "init", "--preset", "luma", "--format", "shadcn"], dir)
    if (
      !readFileSync(join(dir, "src/ui/theme.css"), "utf8").includes(
        "--popover:"
      )
    ) {
      throw new Error(`${BIN_NAME} init --format shadcn wrote no shadcn theme`)
    }
    console.log(`BIN_OK:${mode}`)
  }
} finally {
  rmSync(tmpBase, { recursive: true, force: true })
}
