import { describe, expect, it } from "vite-plus/test"
import { Schema } from "effect"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { releaseTagProblem } from "../../scripts/check-release-tag.js"

const ROOT = resolve(import.meta.dirname, "../..")

const Step = Schema.Struct({
  name: Schema.optional(Schema.String),
  uses: Schema.optional(Schema.String),
  run: Schema.optional(Schema.String),
  if: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  with: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Boolean, Schema.Finite])
    )
  )
})
const Job = Schema.Struct({
  name: Schema.String,
  needs: Schema.optional(Schema.String),
  if: Schema.optional(Schema.String),
  permissions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  steps: Schema.Array(Step)
})
// oxlint-disable-next-line anti-slop/require-excess-property-error -- workflow jobs carry runs-on, timeouts and outputs that this test does not check
const workflow = Schema.decodeUnknownSync(
  Schema.Struct({
    on: Schema.Struct({
      push: Schema.Struct({ tags: Schema.Array(Schema.String) }),
      workflow_dispatch: Schema.Null
    }),
    permissions: Schema.Record(Schema.String, Schema.String),
    jobs: Schema.Struct({ pack: Job, stage: Job })
  })
)(
  Bun.YAML.parse(
    readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8")
  )
)

// oxlint-disable-next-line anti-slop/require-excess-property-error -- package.json carries every npm field; only these are read here
const { scripts, version } = Schema.decodeUnknownSync(
  Schema.Struct({
    version: Schema.String,
    scripts: Schema.Struct({
      verify: Schema.String,
      "check:package": Schema.String
    })
  })
)(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")))

const versionAtLeast = (actual: string, minimum: string): boolean =>
  Bun.semver.order(actual, minimum) >= 0

describe("release tag check", () => {
  it("accepts v<version> and refuses any other tag", () => {
    expect(releaseTagProblem("v0.6.0", "0.6.0")).toBeUndefined()
    expect(releaseTagProblem("v0.6.1", "0.6.0")).toBe(
      "Tag v0.6.1 does not match package.json version 0.6.0; tag v0.6.0 instead."
    )
    expect(releaseTagProblem("0.6.0", "0.6.0")).toBeDefined()
  })

  it("exits 0 for this package.json's tag and 1 for any other", () => {
    const exitFor = (tag: string) =>
      Bun.spawnSync(["bun", join(ROOT, "scripts/check-release-tag.ts"), tag], {
        cwd: ROOT
      }).exitCode
    expect(exitFor(`v${version}`)).toBe(0)
    expect(exitFor(`v${version}.1`)).toBe(1)
  })
})

describe("release workflow", () => {
  const { pack, stage } = workflow.jobs
  const runs = pack.steps.map((step) => step.run ?? step.uses ?? "")

  it("runs on v* tags and on manual dispatch, with read-only default permissions", () => {
    expect(workflow.on.push.tags).toEqual(["v*"])
    expect(workflow.permissions).toEqual({ contents: "read" })
  })

  it("packs the tarball in verify, checks it and installs it, in that order", () => {
    expect(scripts.verify.split(" && ")).toContain("bun run check:package")
    expect(scripts["check:package"].split(" && ").slice(0, 4)).toEqual([
      "bun run build",
      "bun run pack --skip-build",
      "bun run check:tarball artifacts/*.tgz",
      "bun run check:consumer --tarball artifacts/*.tgz"
    ])
    // A second pack in the workflow would upload a tarball that nothing checked.
    expect(runs.filter((run) => /\bpack\b/.test(run))).toEqual([])
  })

  it("verifies, refuses a mismatched tag, records the SHA-256, then uploads, in that order", () => {
    const at = (pattern: RegExp) => runs.findIndex((run) => pattern.test(run))
    const order = [
      at(/^bun run verify$/),
      at(/check-release-tag\.ts "\$TAG"/),
      at(/sha256sum "\$tarball"/),
      at(/^actions\/upload-artifact@[0-9a-f]{40}$/)
    ]
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(runs[order[2] ?? -1]).toContain(
      'test "$(git rev-parse --verify HEAD)" = "$GITHUB_SHA"'
    )
    const tagStep = pack.steps.find((s) => s.run?.includes("check-release-tag"))
    expect(tagStep?.if).toBe("github.ref_type == 'tag'")
    const upload = pack.steps.find((s) =>
      s.uses?.startsWith("actions/upload-artifact@")
    )
    expect(upload?.with?.["path"]).toContain(".sha256")
  })

  it("checks the live release immediately before upload and staging without a staging checkout", () => {
    const upload = pack.steps.findIndex((s) =>
      s.uses?.startsWith("actions/upload-artifact@")
    )
    const publish = stage.steps.findIndex((s) =>
      s.run?.startsWith("npm stage publish ")
    )
    const gate = pack.steps[upload - 1]
    expect(gate?.uses).toMatch(/^actions\/github-script@[0-9a-f]{40}$/)
    expect(gate?.if).toBeUndefined()
    expect(gate?.with?.["script"]).toContain("heads/tested")
    expect(stage.steps[publish - 1]).toEqual(gate)
    expect(
      stage.steps.some((s) => s.uses?.startsWith("actions/checkout@"))
    ).toBe(false)
  })

  it("prints the SHA-256 in the pack step's log", () => {
    const packStep = pack.steps.find((s) => s.id === "pack")
    expect(packStep?.run).toContain("sha256sum")
    expect(packStep?.run).toContain('echo "SHA-256:')
  })

  it("gives id-token: write only to the staging job, which runs only when a trusted publisher is configured", () => {
    expect(pack.permissions).toBeUndefined()
    expect(stage.permissions).toEqual({ contents: "read", "id-token": "write" })
    expect(stage.needs).toBe("pack")
    expect(stage.if).toBe("vars.NPM_TRUSTED_PUBLISHER == 'true'")
  })

  it("stages with npm 11.15.0+ on Node 22.14.0+ after confirming the checksum", () => {
    const node = stage.steps.find((s) =>
      s.uses?.startsWith("actions/setup-node@")
    )
    const nodeVersion = String(node?.with?.["node-version"] ?? "")
    expect({ nodeVersion, ok: versionAtLeast(nodeVersion, "22.14.0") }).toEqual(
      {
        nodeVersion,
        ok: true
      }
    )
    const npmStep = stage.steps.find((s) =>
      s.run?.startsWith("npm install --global npm@")
    )
    const npmVersion = npmStep?.run?.split("npm@")[1] ?? ""
    expect({ npmVersion, ok: versionAtLeast(npmVersion, "11.15.0") }).toEqual({
      npmVersion,
      ok: true
    })
    const stageRuns = stage.steps.map((s) => s.run ?? s.uses ?? "")
    const check = stageRuns.findIndex((r) => r.startsWith("sha256sum --check"))
    const publish = stageRuns.findIndex((r) =>
      r.startsWith("npm stage publish ")
    )
    expect(check).toBeGreaterThanOrEqual(0)
    expect(publish).toBeGreaterThan(check)
    for (const step of [...pack.steps, ...stage.steps]) {
      if (step.uses !== undefined) expect(step.uses).toMatch(/@[0-9a-f]{40}$/)
    }
  })
})
