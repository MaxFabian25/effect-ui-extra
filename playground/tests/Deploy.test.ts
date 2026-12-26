import { describe, expect, it } from "vite-plus/test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect, Layer, Schema } from "effect"
import { provideFreshArtifactStore } from "alchemy/Artifacts"
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider"
import { evalStack } from "alchemy/EvalStack"
import { layerNonInteractive } from "alchemy/Interaction"
import { inMemoryState } from "alchemy/State/InMemoryState"
import stack, {
  PRODUCTION_DOMAIN,
  PRODUCTION_STAGE,
  PRODUCTION_STATE_STORE_WORKER_NAME
} from "../alchemy.run.ts"

const PLAYGROUND_ROOT = resolve(import.meta.dirname, "..")
const REPO_ROOT = resolve(PLAYGROUND_ROOT, "..")
const DIST_DIR = resolve(PLAYGROUND_ROOT, "dist")
const DIST_HTML = resolve(DIST_DIR, "index.html")
const DIST_HEADERS = resolve(DIST_DIR, "_headers")
const PUBLIC_HEADERS = resolve(PLAYGROUND_ROOT, "public/_headers")
const DEPLOY_WORKFLOW_PATH = resolve(
  REPO_ROOT,
  ".github/workflows/playground-deploy.yml"
)
// Builds the stack without calling Cloudflare. Alchemy's types ask for the four
// outer services, but the stack brings its own.
const stackResources = (stage: string) =>
  Effect.runPromise(
    evalStack(stack, (built) => Effect.succeed(built.resources), {
      stage
    }).pipe(
      provideFreshArtifactStore,
      Effect.provide(
        Layer.mergeAll(
          inMemoryState(),
          AuthProvidersLive,
          layerNonInteractive()
        )
      )
    )
  )

describe("static asset cache headers and Alchemy stack contract (offline)", () => {
  it("declares immutable /assets/* Cache-Control in public/_headers and copies it into playground/dist/_headers on build", () => {
    expect(existsSync(PUBLIC_HEADERS)).toBe(true)
    const publicHeaders = readFileSync(PUBLIC_HEADERS, "utf8")
    expect(publicHeaders).toContain("/assets/*")
    expect(publicHeaders).toContain(
      "Cache-Control: public, max-age=31536000, immutable"
    )

    if (existsSync(DIST_HTML)) {
      expect(existsSync(DIST_HEADERS)).toBe(true)
      expect(readFileSync(DIST_HEADERS, "utf8")).toBe(publicHeaders)
    }
  })

  it("deploys one protected Worker on the production domain and refuses every other stage", async () => {
    const production = await stackResources(PRODUCTION_STAGE)
    expect(Object.keys(production)).toEqual(["Playground"])
    expect(production["Playground"]).toMatchObject({
      Type: "Cloudflare.Worker",
      RemovalPolicy: "protect",
      Props: {
        name: "effect-ui-extra-playground",
        domain: {
          name: "effect-ui-extra.maximilianfabian.dev",
          zoneName: "maximilianfabian.dev"
        },
        workersDev: false,
        assets: { directory: "./dist" }
      }
    })

    // The record of what is deployed lives in this store.
    expect(PRODUCTION_STATE_STORE_WORKER_NAME).toBe(
      "effect-ui-extra-playground-state"
    )

    for (const stage of ["pr-42", "dev_someone"]) {
      await expect(stackResources(stage)).rejects.toThrow(
        `only the 'prod' stage, not '${stage}'`
      )
    }
  })
})

describe("production deploy workflow", () => {
  const Step = Schema.Struct({
    name: Schema.optional(Schema.String),
    uses: Schema.optional(Schema.String),
    run: Schema.optional(Schema.String),
    if: Schema.optional(Schema.String),
    id: Schema.optional(Schema.String),
    shell: Schema.optional(Schema.String),
    "working-directory": Schema.optional(Schema.String),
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
    if: Schema.String,
    "runs-on": Schema.String,
    "timeout-minutes": Schema.Finite,
    environment: Schema.String,
    permissions: Schema.Record(Schema.String, Schema.String),
    concurrency: Schema.optional(
      Schema.Struct({
        group: Schema.String,
        queue: Schema.optional(Schema.String),
        "cancel-in-progress": Schema.Boolean
      })
    ),
    steps: Schema.Array(Step)
  })

  // Strict, so another trigger or job fails here.
  const deployWorkflow = Schema.decodeUnknownSync(
    Schema.Struct({
      name: Schema.String,
      on: Schema.Struct({
        workflow_dispatch: Schema.Null,
        workflow_run: Schema.Struct({
          workflows: Schema.Array(Schema.String),
          types: Schema.Array(Schema.String)
        })
      }),
      permissions: Schema.Record(Schema.String, Schema.String),
      jobs: Schema.Struct({ "deploy-prod": Job })
    }),
    { onExcessProperty: "error" }
  )(Bun.YAML.parse(readFileSync(DEPLOY_WORKFLOW_PATH, "utf8")))

  const production = deployWorkflow.jobs["deploy-prod"]

  it("runs only after CI or by hand, with the production secrets and pinned actions", () => {
    expect(deployWorkflow.on.workflow_run).toEqual({
      workflows: ["CI"],
      types: ["completed"]
    })
    expect(production.environment).toBe("production")
    expect(production.permissions).toEqual({ contents: "read" })
    expect(production.concurrency).toEqual({
      group: "playground-prod",
      queue: "max",
      "cancel-in-progress": false
    })
    for (const step of production.steps) {
      if (step.uses === undefined) continue
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/)
      if (step.uses.startsWith("actions/checkout@")) {
        expect(step.with).toEqual({
          ref: "${{ github.sha }}",
          "persist-credentials": false
        })
      }
    }
  })

  it("checks main after the build, then deploys and verifies the live page", () => {
    const steps = production.steps
    const buildIdx = steps.findIndex((s) => s.run === "bun run build")
    const guardIdx = steps.findIndex((s) => s.id === "guard")
    const applyIdx = steps.findIndex((s) =>
      s.run?.includes("alchemy deploy --stage prod")
    )
    expect(buildIdx).toBeGreaterThanOrEqual(0)
    expect(guardIdx).toBeGreaterThan(buildIdx)
    expect(applyIdx).toBeGreaterThan(guardIdx)
    expect(steps[applyIdx - 1]?.uses).toMatch(
      /^MaxFabian25\/effect-config\/\.github\/actions\/require-tested@[0-9a-f]{40}$/
    )
    for (const step of steps.slice(guardIdx + 1)) {
      expect(step.if).toBe("steps.guard.outputs.action == 'deploy'")
    }
    expect(steps[applyIdx + 1]?.run).toBe(
      `bun scripts/check-deploy.ts "https://${PRODUCTION_DOMAIN}"`
    )
  })

  // Runs a step's own shell text the way GitHub does, with gh and git replaced.
  // The gh here answers only for a branch of this repository.
  const runStep = async (
    script: string,
    github: { readonly ref?: string; readonly main?: string }
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "eui-deploy-step-"))
    try {
      const output = join(dir, "output")
      writeFileSync(output, "")
      for (const [name, body] of [
        ["git", 'echo "sha-built"'],
        [
          "gh",
          `case "$2" in repos/owner/repo/git/ref/heads/main|repos/owner/repo/git/ref/heads/tested) echo "${github.main ?? "sha-built"}" ;; *) exit 1 ;; esac`
        ]
      ] as const) {
        writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, {
          mode: 0o755
        })
      }
      const proc = Bun.spawn(["bash", "-e", "-c", script], {
        env: {
          PATH: `${dir}:${process.env["PATH"]}`,
          GITHUB_OUTPUT: output,
          GITHUB_REF: github.ref ?? "refs/heads/main",
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_SHA: "sha-built"
        },
        stdout: "ignore",
        stderr: "ignore"
      })
      const exitCode = await proc.exited
      return { exitCode, output: readFileSync(output, "utf8") }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it("deploys only the commit that main points at", async () => {
    const guard = production.steps.find((s) => s.id === "guard")?.run ?? ""
    expect(await runStep(guard, {})).toEqual({
      exitCode: 0,
      output: "action=deploy\n"
    })
    expect(await runStep(guard, { main: "sha-newer" })).toEqual({
      exitCode: 0,
      output: "action=skip-stale\n"
    })
    expect(await runStep(guard, { main: "" })).toEqual({
      exitCode: 1,
      output: ""
    })
  })

  it("refuses a branch, a tag and a commit that CI has not passed before checkout", async () => {
    const gate = production.steps[0]?.run ?? ""
    expect((await runStep(gate, {})).exitCode).toBe(0)
    for (const github of [
      { ref: "refs/heads/feat/foo" },
      { ref: "refs/tags/v0.7.0" },
      { main: "sha-other" },
      { main: "" }
    ]) {
      expect((await runStep(gate, github)).exitCode).toBe(1)
    }
  })

  it("starts for a passed CI run on main or a dispatch on main, and for nothing else", () => {
    interface EventCtx {
      readonly ref: string
      readonly eventName: "push" | "workflow_dispatch" | "workflow_run"
      readonly wfRunEvent?: string
      readonly wfRunConclusion?: string
      readonly wfRunHeadRepo?: string
      readonly wfRunPath?: string
      readonly wfRunHeadBranch?: string
      readonly wfRunHeadSha?: string
      readonly repo: string
      readonly deployEnabled: string
    }

    const evalJobIf = (expr: string, ctx: EventCtx): boolean => {
      const lookup: Readonly<Record<string, string>> = {
        "github.ref": ctx.ref,
        "github.sha": "main-sha",
        "github.event_name": ctx.eventName,
        "github.event.workflow_run.event": ctx.wfRunEvent ?? "",
        "github.event.workflow_run.conclusion": ctx.wfRunConclusion ?? "",
        "github.event.workflow_run.path": ctx.wfRunPath ?? "",
        "github.event.workflow_run.head_branch": ctx.wfRunHeadBranch ?? "",
        "github.event.workflow_run.head_sha": ctx.wfRunHeadSha ?? "",
        "github.event.workflow_run.head_repository.full_name":
          ctx.wfRunHeadRepo ?? "",
        "github.repository": ctx.repo,
        "vars.PLAYGROUND_DEPLOY_ENABLED": ctx.deployEnabled
      }
      const tokens =
        expr.match(/&&|\|\||==|!=|\(|\)|'[^']*'|[A-Za-z_][A-Za-z0-9_.]*/g) ?? []
      let pos = 0
      const peek = () => tokens[pos]
      const consume = (expected?: string): string => {
        const tok = tokens[pos++]
        if (tok === undefined || (expected !== undefined && tok !== expected)) {
          throw new Error(
            `Unexpected token '${tok ?? "<eof>"}' in expression: ${expr}`
          )
        }
        return tok
      }
      const parseAtom = (): string => {
        const tok = consume()
        if (tok.startsWith("'") && tok.endsWith("'")) return tok.slice(1, -1)
        if (Object.hasOwn(lookup, tok)) return lookup[tok] ?? ""
        throw new Error(`Unknown identifier '${tok}' in expression: ${expr}`)
      }
      const parsePrimary = (): boolean => {
        if (peek() === "(") {
          consume("(")
          const value = parseOr()
          consume(")")
          return value
        }
        const left = parseAtom()
        const op = consume()
        const right = parseAtom()
        if (op === "==") return left === right
        if (op === "!=") return left !== right
        throw new Error(`Unsupported operator '${op}' in expression: ${expr}`)
      }
      const parseAnd = (): boolean => {
        let value = parsePrimary()
        while (peek() === "&&") {
          consume("&&")
          const rhs = parsePrimary()
          value = value && rhs
        }
        return value
      }
      const parseOr = (): boolean => {
        let value = parseAnd()
        while (peek() === "||") {
          consume("||")
          const rhs = parseAnd()
          value = value || rhs
        }
        return value
      }
      const result = parseOr()
      if (pos !== tokens.length) {
        throw new Error(
          `Trailing token '${tokens[pos]}' in expression: ${expr}`
        )
      }
      return result
    }

    const repo = "MaxFabian25/effect-ui-extra"

    const ci: EventCtx = {
      ref: "refs/heads/main",
      eventName: "workflow_run",
      wfRunEvent: "push",
      wfRunConclusion: "success",
      wfRunPath: ".github/workflows/ci.yml",
      wfRunHeadBranch: "main",
      wfRunHeadSha: "main-sha",
      wfRunHeadRepo: repo,
      repo,
      deployEnabled: "true"
    }
    expect(evalJobIf(production.if, ci)).toBe(true)
    const dispatch: EventCtx = {
      ref: "refs/heads/main",
      eventName: "workflow_dispatch",
      repo,
      deployEnabled: "true"
    }
    expect(evalJobIf(production.if, dispatch)).toBe(true)
    for (const change of [
      { eventName: "push" },
      { ref: "refs/heads/feat/foo" },
      { wfRunEvent: "pull_request" },
      { wfRunEvent: "workflow_dispatch" },
      { wfRunConclusion: "failure" },
      { wfRunConclusion: "cancelled" },
      { wfRunHeadRepo: "other/fork" },
      { wfRunPath: ".github/workflows/release.yml" },
      { wfRunHeadBranch: "other" },
      { wfRunHeadSha: "old-sha" },
      { deployEnabled: "false" }
    ] as const) {
      expect(
        evalJobIf(production.if, { ...ci, ...change }),
        JSON.stringify(change)
      ).toBe(false)
    }
    for (const change of [
      { ref: "refs/heads/feat/foo" },
      { ref: "refs/tags/v0.7.0" },
      { deployEnabled: "false" }
    ]) {
      expect(
        evalJobIf(production.if, { ...dispatch, ...change }),
        JSON.stringify(change)
      ).toBe(false)
    }
  })

  it("links the production playground URL in README.md", () => {
    const readme = readFileSync(resolve(REPO_ROOT, "README.md"), "utf8")
    expect(readme).toContain(`https://${PRODUCTION_DOMAIN}`)
  })
})
