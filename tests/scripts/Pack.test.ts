import { describe, expect, it } from "vite-plus/test"
import { Schema } from "effect"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { checkTarball } from "../../scripts/check-tarball.js"
import { publishedManifest } from "../../scripts/pack.js"

const ROOT = resolve(import.meta.dirname, "../..")
const repoManifest = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown),
  { onExcessProperty: "error" }
)(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")))

/** Every string leaf of an exports or bin value. */
const leaves = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(leaves)
      : []

const withTmp = <A>(f: (dir: string) => A): A => {
  const dir = mkdtempSync(join(tmpdir(), "effect-ui-extra-packtest-"))
  try {
    return f(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Packs `files` and `manifest` with `bun pm pack`, as the pack step does. */
const packFolder = (
  dir: string,
  manifest: Record<string, unknown>,
  files: Readonly<Record<string, string>>
): string => {
  const stage = join(dir, "stage")
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(stage, path, ".."), { recursive: true })
    writeFileSync(join(stage, path), content)
  }
  writeFileSync(join(stage, "package.json"), JSON.stringify(manifest))
  const proc = Bun.spawnSync(
    ["bun", "pm", "pack", "--ignore-scripts", "--quiet", "--destination", dir],
    { cwd: stage }
  )
  expect(proc.exitCode).toBe(0)
  return join(dir, proc.stdout.toString().trim().split("/").pop() ?? "")
}

describe("published manifest", () => {
  it("points every exports and bin target at dist/ or styles/, and drops repository-only fields", () => {
    const published = publishedManifest(repoManifest)
    const targets = [
      ...leaves(published["exports"]),
      ...leaves(published["bin"])
    ]
    expect(targets.length).toBeGreaterThan(10)
    for (const target of targets) {
      expect({ target, shipped: /^\.\/(dist|styles)\//.test(target) }).toEqual({
        target,
        shipped: true
      })
    }
    expect(published["bin"]).toEqual({
      "effect-ui-extra": "./dist/cli/index.js"
    })
    for (const field of [
      "publishConfig",
      "scripts",
      "devDependencies",
      "overrides",
      "packageManager",
      "workspaces"
    ]) {
      expect({ field, value: published[field] }).toEqual({
        field,
        value: undefined
      })
    }
    expect(published["peerDependencies"]).toEqual(
      repoManifest["peerDependencies"]
    )
    expect(published["version"]).toBe(repoManifest["version"])
  })
})

describe("tarball check", () => {
  const files = {
    "dist/index.js": "export {}\n",
    "dist/index.d.ts": "export {}\n",
    "dist/cli/index.js": "#!/usr/bin/env bun\n"
  }
  const base = {
    name: "probe-pkg",
    version: "1.0.0",
    files: ["dist"]
  }

  it("passes a tarball whose manifest points only at files inside it", () => {
    withTmp((dir) => {
      const tarball = packFolder(
        dir,
        {
          ...base,
          exports: {
            ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }
          },
          bin: { probe: "./dist/cli/index.js" }
        },
        files
      )
      expect(checkTarball(tarball)).toEqual([])
    })
  })

  it("fails a tarball packed without the manifest rewrite, naming each missing target", () => {
    withTmp((dir) => {
      // The repository's own shape: source-first exports and bin, dist/ in publishConfig.
      const tarball = packFolder(
        dir,
        {
          ...base,
          exports: {
            ".": { types: "./src/index.ts", default: "./dist/index.js" }
          },
          bin: { probe: "./src/cli/index.ts" },
          scripts: { prepare: "echo prepare" },
          publishConfig: {
            exports: { ".": { import: "./dist/index.js" } },
            bin: { probe: "./dist/cli/index.js" }
          }
        },
        files
      )
      expect(checkTarball(tarball)).toEqual([
        "exports: ./src/index.ts is not in the tarball",
        "bin: ./src/cli/index.ts is not in the tarball",
        "manifest still has publishConfig",
        "manifest still has scripts"
      ])
    })
  })
})
