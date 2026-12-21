import { $ } from "bun"
import { execFileSync } from "node:child_process"

export const changedFiles = (base: string | undefined) => {
  if (!base || !/^[0-9a-f]{40}$/.test(base)) return
  try {
    const diff = execFileSync(
      "git",
      ["diff", "--name-status", "-z", "--no-renames", base, "HEAD", "--"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
    const fields = diff.split("\0")
    if (fields.pop() !== "" || fields.length === 0) return
    const files: string[] = []
    for (let i = 0; i < fields.length; i += 2) {
      const file = fields[i + 1]
      if (!file || fields[i] !== "M") return
      files.push(file)
    }
    return files
  } catch {
    return
  }
}

export const affectedTests = (files: readonly string[] | undefined) => {
  if (!files?.length) return
  // These tests read files from disk rather than importing them.
  const related = new Set([
    "tests/Docs.test.ts",
    "tests/scripts/Toolchain.test.ts"
  ])
  const checks = new Set<"playground" | "smoke" | "hover" | "shadcn">()
  for (const path of files) {
    if (
      /^src\/(a11y|direct|motion|page|widgets)\/[A-Za-z0-9]+\.ts$/.test(path)
    ) {
      related.add(path)
      checks.add("smoke")
    } else if (path === "styles/effect-ui.css") {
      related.add("tests/theme/Theme.test.ts")
      checks.add("smoke")
      checks.add("hover")
    } else if (
      /^tests\/(?:[A-Za-z0-9]+\/)?[A-Za-z0-9]+\.test\.ts$/.test(path)
    ) {
      related.add(path)
    } else if (
      /^playground\/(?:(?:src|tests|scripts)\/[A-Za-z0-9./-]+\.(?:ts|css)|index\.html)$/.test(
        path
      )
    ) {
      checks.add("smoke")
    } else if (/^(?:README\.md|AGENTS\.md|llms\.txt|LICENSE)$/.test(path)) {
      checks.add("playground")
    } else if (path === "tests/presets/fixtures/shadcn-effect-init.json") {
      related.add("tests/presets/Shadcn.test.ts")
      checks.add("shadcn")
    } else {
      return
    }
  }
  return { related: [...related], checks }
}

if (import.meta.main) {
  const tests = affectedTests(changedFiles(Bun.argv[2]))
  await $`bun run build`
  if (tests) {
    const mode = process.env["NODE_ENV"] ?? "test"
    const inheritedOptions =
      process.env["BUN_TEST_OPTIONS"] || process.env["BUN_OPTIONS"]
    const env: Record<string, string | undefined> = {
      ...process.env,
      BUN_TEST_CALLER_MODE: mode,
      BUN_OPTIONS: "--no-env-file",
      NODE_ENV: mode
    }
    if (inheritedOptions === undefined) delete env["BUN_TEST_OPTIONS"]
    else env["BUN_TEST_OPTIONS"] = inheritedOptions
    await $`bun --no-env-file --bun vp test related --run ${tests.related}`.env(
      env
    )
  } else {
    await $`bun run test`
  }
  await $`bun run check:docs`
  await $`bun run pack --skip-build`
  await $`bun run check:tarball artifacts/*.tgz`
  await $`bun run check:consumer --tarball artifacts/*.tgz`
  await $`bun run check:size`
  await $`bun run --cwd playground check`
  if (!tests || tests.checks.has("playground") || tests.checks.has("smoke")) {
    await $`bun run --cwd playground build`
    await $`bun run --cwd playground test`
  }
  if (!tests || tests.checks.has("smoke") || tests.checks.has("shadcn")) {
    await $`bun run ./node_modules/.bin/playwright install --with-deps chromium webkit`
    if (!tests || tests.checks.has("hover")) await $`bun run check:fluid-hover`
    if (!tests || tests.checks.has("shadcn"))
      await $`bun run check:shadcn-browser`
    if (!tests || tests.checks.has("smoke"))
      await $`bun run --cwd playground smoke`
  }
}
