import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { readProjectUiConfig, runCli } from "../../src/registry/index.js"

const withTmp = <A>(f: (dir: string) => A): A => {
  const dir = mkdtempSync(join(tmpdir(), "effect-ui-prompt-"))
  try {
    return f(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const cliCommands = (prompt: string): ReadonlyArray<ReadonlyArray<string>> =>
  prompt
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("bunx effect-ui "))
    .map((line) => line.slice("bunx effect-ui ".length).split(" "))

describe("effect-ui prompt", () => {
  it("prints an agent prompt whose setup commands install the chosen preset code and icon pack", () => {
    withTmp((dir) => {
      const res = runCli(
        ["prompt", "V1-Sera-Slate-Emerald-LG", "--icon-pack", "lucide"],
        dir
      )
      expect(res.exitCode).toBe(0)
      expect(res.stderr).toBe("")
      expect(res.stdout).toContain(
        "with the preset v1-sera-slate-emerald-lg (style sera, base color slate, accent emerald, radius lg) and the lucide icon pack"
      )
      expect(res.stdout).toContain(
        "bunx effect-ui init --preset sera --icon-pack lucide --dir src/ui"
      )
      expect(res.stdout).toContain(
        "bunx effect-ui preset apply v1-sera-slate-emerald-lg"
      )

      const commands = cliCommands(res.stdout)
      expect(commands.map((c) => c.slice(0, 2).join(" "))).toEqual([
        "init --preset",
        "preset apply"
      ])
      for (const args of commands) {
        expect(runCli(args, dir).exitCode).toBe(0)
      }
      const config = readProjectUiConfig(dir)
      expect(config.presetCode).toBe("v1-sera-slate-emerald-lg")
      expect(config.iconPack).toBe("lucide")
      expect(readFileSync(join(dir, "src/ui/theme.css"), "utf8")).toContain(
        "v1-sera-slate-emerald-lg"
      )
    })
  })

  it("installs the Effect peer range the package declares", () => {
    // oxlint-disable-next-line anti-slop/require-excess-property-error -- package.json carries many fields; the test reads only the effect peer range
    const pkg = Schema.decodeUnknownSync(
      Schema.Struct({
        peerDependencies: Schema.Struct({ effect: Schema.String })
      })
    )(
      JSON.parse(
        readFileSync(resolve(import.meta.dir, "../../package.json"), "utf8")
      )
    )
    const res = runCli(["prompt"], tmpdir())
    expect(res.stdout).toContain(
      `bun add effect@${pkg.peerDependencies.effect} github:MaxFabian25/effect-ui-extra#`
    )
  })

  it("uses a plain style name and custom directory without a preset apply step", () => {
    const res = runCli(["prompt", "--dir", "app/ui", "lyra"], tmpdir())
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain(
      "with the lyra style and the inline-svg icon pack"
    )
    expect(res.stdout).toContain(
      "bunx effect-ui init --preset lyra --icon-pack inline-svg --dir app/ui"
    )
    expect(res.stdout).toContain("Import app/ui/theme.css")
    expect(res.stdout).not.toContain("preset apply v1-")
  })

  it("defaults to the init defaults when no preset is given", () => {
    const res = runCli(["prompt"], tmpdir())
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain(
      "bunx effect-ui init --preset nova --icon-pack inline-svg --dir src/ui"
    )
  })

  it.each([
    ["v1-nova-slate-purple-md", 'at ["accent"]'],
    ["v1-nova", "Expected format: v1-<style>-<baseColor>-<accent>-<radius>"],
    ["neon", '"vega" | "nova"']
  ])(
    "rejects the invalid preset %s with a message naming it",
    (preset, detail) => {
      const res = runCli(["prompt", preset], tmpdir())
      expect(res.exitCode).toBe(1)
      expect(res.stdout).toBe("")
      expect(res.stderr).toContain(`Invalid preset "${preset}".`)
      expect(res.stderr).toContain("Pass a style (vega, nova")
      expect(res.stderr).toContain(detail)
    }
  )
})
