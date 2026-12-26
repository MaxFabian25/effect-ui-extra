#!/usr/bin/env bun
/**
 * Fails when the packed tarball's manifest points outside the tarball: every
 * `exports` and `bin` target must be a file inside it. Also fails when the
 * manifest still carries `publishConfig`, lifecycle scripts or dev
 * dependencies, which means the manifest rewrite was skipped.
 *
 * Usage: bun scripts/check-tarball.ts <tarball>
 */
import { posix } from "node:path"
import { Schema } from "effect"

const ManifestSchema = Schema.Record(Schema.String, Schema.Unknown)

const tar = (args: ReadonlyArray<string>): string => {
  const proc = Bun.spawnSync(["tar", ...args], {
    stdout: "pipe",
    stderr: "pipe"
  })
  if (proc.exitCode !== 0) {
    throw new Error(`tar ${args.join(" ")} failed:\n${proc.stderr.toString()}`)
  }
  return proc.stdout.toString()
}

/** Every string leaf of an `exports` or `bin` value. */
export const targets = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") return [value]
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(targets)
  }
  return []
}

/** Problems with the tarball's manifest; empty when it ships cleanly. */
export const checkTarball = (tarball: string): ReadonlyArray<string> => {
  const entries = new Set(
    tar(["-tzf", tarball])
      .split("\n")
      .filter((entry) => entry.length > 0)
  )
  const manifest = Schema.decodeUnknownSync(ManifestSchema, {
    onExcessProperty: "error"
  })(JSON.parse(tar(["-xzOf", tarball, "package/package.json"])))
  const problems: Array<string> = []
  for (const field of ["exports", "bin"] as const) {
    const found = targets(manifest[field])
    if (found.length === 0) problems.push(`${field}: no targets`)
    for (const target of found) {
      const entry = posix.join("package", target)
      if (!entries.has(entry)) {
        problems.push(`${field}: ${target} is not in the tarball`)
      }
    }
  }
  for (const field of [
    "publishConfig",
    "scripts",
    "devDependencies",
    "workspaces"
  ]) {
    if (manifest[field] !== undefined) {
      problems.push(`manifest still has ${field}`)
    }
  }
  return problems
}

if (import.meta.main) {
  const tarball = process.argv[2]
  if (tarball === undefined) {
    console.error("Usage: bun scripts/check-tarball.ts <tarball>")
    process.exit(2)
  }
  const problems = checkTarball(tarball)
  if (problems.length > 0) {
    console.error(`TARBALL CHECK FAILED (${tarball}):\n${problems.join("\n")}`)
    process.exit(1)
  }
  console.log(`tarball check passed: ${tarball}`)
}
