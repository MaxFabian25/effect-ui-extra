#!/usr/bin/env bun
/**
 * Packs effect-ui-extra the way npm will ship it.
 *
 * `bun pm pack` 1.4.5 and `npm pack` 12.2.3 keep the source-first `exports`
 * and `bin` and ignore `publishConfig` (spec #22, Further Notes). This script
 * builds, copies the `files` list into a staging folder, writes the published
 * manifest there (publishConfig's `exports` and `bin`, no lifecycle scripts,
 * no dev dependencies), and packs that folder with Bun.
 *
 * Usage: bun scripts/pack.ts [--skip-build]
 * Prints the tarball path and its SHA-256.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect, Schema } from "effect"

const ROOT = resolve(import.meta.dirname, "..")

const ManifestSchema = Schema.Record(Schema.String, Schema.Unknown)
type Manifest = typeof ManifestSchema.Type

const PublishConfigSchema = Schema.Struct({
  exports: Schema.Unknown,
  bin: Schema.Record(Schema.String, Schema.String)
})

const FilesSchema = Schema.Array(Schema.String)
const strict = { onExcessProperty: "error" } as const

// Fields that only matter inside this repository.
const DROPPED_FIELDS = [
  "publishConfig",
  "scripts",
  "devDependencies",
  "overrides",
  "packageManager",
  "workspaces"
] as const

/**
 * The manifest npm should see: publishConfig's `exports` and `bin` replace the
 * source-first ones, and repository-only fields are dropped.
 */
export const publishedManifest = (pkg: Manifest): Manifest => {
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- publishConfig may carry npm fields (access, provenance) beyond the two rewritten here
  const publishConfig = Schema.decodeUnknownSync(PublishConfigSchema)(
    pkg["publishConfig"]
  )
  const published: Record<string, unknown> = {
    ...pkg,
    exports: publishConfig.exports,
    bin: publishConfig.bin
  }
  for (const field of DROPPED_FIELDS) delete published[field]
  return published
}

export const run = (cmd: ReadonlyArray<string>, cwd: string): string => {
  const proc = Bun.spawnSync([...cmd], { cwd, stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) {
    throw new Error(
      `Command failed (${cmd.join(" ")}):\n${proc.stdout.toString()}\n${proc.stderr.toString()}`
    )
  }
  return proc.stdout.toString()
}

export const sha256File = (path: string): string =>
  new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex")

/** Builds (unless told not to), stages and packs; returns the tarball path. */
export const packTarball = (options: {
  readonly outDir: string
  readonly build: boolean
}): string => {
  if (options.build) run(["bun", "run", "build"], ROOT)
  const pkg = Schema.decodeUnknownSync(
    ManifestSchema,
    strict
  )(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")))
  const files = Schema.decodeUnknownSync(FilesSchema, strict)(pkg["files"])
  const stage = mkdtempSync(join(tmpdir(), "effect-ui-extra-pack-"))
  try {
    for (const entry of files) {
      cpSync(join(ROOT, entry), join(stage, entry), { recursive: true })
    }
    writeFileSync(
      join(stage, "package.json"),
      `${JSON.stringify(publishedManifest(pkg), null, 2)}\n`
    )
    mkdirSync(options.outDir, { recursive: true })
    // Keep one tarball per folder, so `artifacts/*.tgz` names the fresh one.
    for (const old of readdirSync(options.outDir)) {
      if (old.endsWith(".tgz")) rmSync(join(options.outDir, old))
    }
    const name = run(
      [
        "bun",
        "pm",
        "pack",
        "--ignore-scripts",
        "--quiet",
        "--destination",
        options.outDir
      ],
      stage
    ).trim()
    return resolve(options.outDir, name.split("/").pop() ?? name)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const args = await Effect.runPromise(
    Schema.decodeUnknownEffect(
      Schema.Array(Schema.Literal("--skip-build")),
      strict
    )(process.argv.slice(2))
  )
  const tarball = packTarball({
    outDir: join(ROOT, "artifacts"),
    build: !args.includes("--skip-build")
  })
  console.log(tarball)
  console.log(`sha256 ${sha256File(tarball)}`)
}
