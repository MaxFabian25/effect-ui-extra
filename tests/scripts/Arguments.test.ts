import { expect, test } from "vite-plus/test"
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const ROOT = resolve(import.meta.dirname, "../..")

const runScript = (script: string, args: ReadonlyArray<string>) => {
  const proc = Bun.spawnSync(["bun", join(ROOT, "scripts", script), ...args])
  return { exitCode: proc.exitCode, stderr: proc.stderr.toString() }
}

// The spaced list must get past "webkit" and stop at the unknown name.
test.each([
  ["--engines", "firefox", 'at ["engineNames"][0]'],
  ["--engines", "chromium, webkit, firefox", 'at ["engineNames"][2]'],
  ["--fixture-fault", "gaps", 'Expected "" | "gap" | "listeners"']
])(
  "the fluid hover check refuses %s %s before it starts a browser",
  (flag, value, problem) => {
    const { exitCode, stderr } = runScript("check-fluid-hover.ts", [
      flag,
      value
    ])
    expect(stderr).toContain(problem)
    expect(exitCode).toBe(1)
  }
)

test("the pack script refuses an output folder and leaves its tarballs alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "effect-ui-extra-argtest-"))
  try {
    writeFileSync(join(dir, "unrelated-1.0.0.tgz"), "")
    const { exitCode, stderr } = runScript("pack.ts", [
      "--skip-build",
      "--out-dir",
      dir
    ])
    expect(stderr).toContain('Expected "--skip-build"\n  at [1]')
    expect(exitCode).toBe(1)
    expect(readdirSync(dir)).toEqual(["unrelated-1.0.0.tgz"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
