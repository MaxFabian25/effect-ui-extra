import { describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Effect, Schema } from "effect"
import { HtmlServer } from "effect/ui/html"
import stack, {
  PRODUCTION_DOMAIN,
  PRODUCTION_STAGE,
  PRODUCTION_WORKER_NAME,
  PRODUCTION_ZONE,
  STATE_STORE_WORKER_NAME
} from "../alchemy.run.ts"
import {
  checkDeployedPlayground,
  DEFAULT_DEPLOY_MARKERS,
  extractDeployedUrl
} from "../scripts/check-deploy.ts"
import { App } from "../src/App.ts"
import { DEFAULT_SPEC } from "../src/theme.ts"

const PLAYGROUND_ROOT = resolve(import.meta.dir, "..")
const REPO_ROOT = resolve(PLAYGROUND_ROOT, "..")
const DIST_HTML = resolve(PLAYGROUND_ROOT, "dist/index.html")
const DIST_HEADERS = resolve(PLAYGROUND_ROOT, "dist/_headers")
const PUBLIC_HEADERS = resolve(PLAYGROUND_ROOT, "public/_headers")
const CHECK_SCRIPT = resolve(PLAYGROUND_ROOT, "scripts/check-deploy.ts")
const WORKFLOW_PATH = resolve(
  REPO_ROOT,
  ".github/workflows/playground-deploy.yml"
)

const runCheckCli = async (
  args: ReadonlyArray<string>
): Promise<{
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}> => {
  const proc = Bun.spawn(["bun", CHECK_SCRIPT, ...args], {
    cwd: PLAYGROUND_ROOT,
    stdout: "pipe",
    stderr: "pipe"
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text()
  ])
  return { exitCode, stdout, stderr }
}

const withTempServer = async <A>(
  fetchHandler: (req: Request) => Response,
  run: (baseUrl: string) => Promise<A>
): Promise<A> => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: fetchHandler
  })
  try {
    return await run(`http://127.0.0.1:${server.port}`)
  } finally {
    await server.stop(true)
  }
}

describe("playground post-deploy verification (offline HTTP + planted faults)", () => {
  it("passes against a local HTTP server serving prerendered playground HTML (built dist when present, SSR fallback before build)", async () => {
    const html = existsSync(DIST_HTML)
      ? readFileSync(DIST_HTML, "utf8")
      : await Effect.runPromise(
          HtmlServer.renderToHtml(
            App,
            { spec: DEFAULT_SPEC, mode: "light", notice: null },
            { static: true }
          )
        ).then((rendered) =>
          readFileSync(resolve(PLAYGROUND_ROOT, "index.html"), "utf8").replace(
            "<!--ssr-outlet-->",
            rendered.html
          )
        )

    await withTempServer(
      (req) => {
        const headers = { "content-type": "text/html; charset=utf-8" }
        if (req.method === "HEAD") {
          return new Response(null, { status: 200, headers })
        }
        return new Response(html, { status: 200, headers })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({ url: baseUrl })
        expect(result.ok).toBe(true)
        expect(result.headStatus).toBe(200)
        expect(result.status).toBe(200)
        expect(result.missingMarkers).toEqual([])

        const cli = await runCheckCli([baseUrl])
        expect(cli.exitCode).toBe(0)
        expect(cli.stdout).toContain("DEPLOY_CHECK_OK")
      }
    )
  })

  it("fails on planted HTTP 404 and HTTP 500 faults (API and CLI exit non-zero)", async () => {
    for (const status of [404, 500] as const) {
      await withTempServer(
        () =>
          new Response("not ok", {
            status,
            headers: { "content-type": "text/html; charset=utf-8" }
          }),
        async (baseUrl) => {
          const result = await checkDeployedPlayground({ url: baseUrl })
          expect(result.ok).toBe(false)
          expect(result.headStatus).toBe(status)
          expect(result.error).toContain(`HTTP ${status}`)

          const cli = await runCheckCli([baseUrl])
          expect(cli.exitCode).toBe(1)
          expect(cli.stderr).toContain(`HTTP ${status}`)
        }
      )
    }

    // Planted fault: HEAD returns 200 while GET returns 500.
    await withTempServer(
      (req) =>
        req.method === "HEAD"
          ? new Response(null, {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" }
            })
          : new Response("server error", {
              status: 500,
              headers: { "content-type": "text/html; charset=utf-8" }
            }),
      async (baseUrl) => {
        const result = await checkDeployedPlayground({ url: baseUrl })
        expect(result.ok).toBe(false)
        expect(result.headStatus).toBe(200)
        expect(result.status).toBe(500)
      }
    )
  })

  it("fails on planted missing-marker and non-HTML faults (API and CLI exit non-zero)", async () => {
    await withTempServer(
      (req) => {
        const headers = { "content-type": "text/html; charset=utf-8" }
        if (req.method === "HEAD") {
          return new Response(null, { status: 200, headers })
        }
        return new Response(
          "<!doctype html><html><body><p>Wrong page</p></body></html>",
          { status: 200, headers }
        )
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({ url: baseUrl })
        expect(result.ok).toBe(false)
        expect(result.status).toBe(200)
        expect(result.missingMarkers).toEqual([...DEFAULT_DEPLOY_MARKERS])
        expect(result.error).toContain("Missing required HTML marker")

        const cli = await runCheckCli([baseUrl])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("Missing required HTML marker")
      }
    )

    await withTempServer(
      (req) => {
        const headers = { "content-type": "application/json" }
        if (req.method === "HEAD") {
          return new Response(null, { status: 200, headers })
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers
        })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({ url: baseUrl })
        expect(result.ok).toBe(false)
        expect(result.error).toContain("Expected text/html content-type")
      }
    )
  })

  it("extracts the deployed HTTPS URL from Alchemy output and fails when missing", () => {
    const plain = [
      "Deploying EffectUiExtraPlayground (pr-42)...",
      "{",
      "  stage: 'pr-42',",
      "  url: 'https://effect-ui-extra-playground-pr-42.example.workers.dev/'",
      "}"
    ].join("\n")
    expect(extractDeployedUrl(plain)).toBe(
      "https://effect-ui-extra-playground-pr-42.example.workers.dev"
    )

    const ansi = `\u001b[32m{ stage: 'pr-7', url: 'https://preview-7.example.workers.dev' }\u001b[0m`
    expect(extractDeployedUrl(ansi)).toBe(
      "https://preview-7.example.workers.dev"
    )

    expect(() =>
      extractDeployedUrl("{ stage: 'pr-7', url: undefined }")
    ).toThrow(/Could not find a deployed HTTPS/)

    const dir = mkdtempSync(join(tmpdir(), "eui-deploy-log-"))
    try {
      const okLog = join(dir, "ok.log")
      const badLog = join(dir, "bad.log")
      writeFileSync(okLog, plain, "utf8")
      writeFileSync(badLog, "{ stage: 'pr-7', url: undefined }\n", "utf8")

      const okRun = Bun.spawnSync(
        ["bun", CHECK_SCRIPT, "--extract-url", okLog],
        { cwd: PLAYGROUND_ROOT }
      )
      expect(okRun.exitCode).toBe(0)
      expect(okRun.stdout.toString().trim()).toBe(
        "https://effect-ui-extra-playground-pr-42.example.workers.dev"
      )

      const badRun = Bun.spawnSync(
        ["bun", CHECK_SCRIPT, "--extract-url", badLog],
        { cwd: PLAYGROUND_ROOT }
      )
      expect(badRun.exitCode).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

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
      const distHeaders = readFileSync(DIST_HEADERS, "utf8")
      expect(distHeaders).toBe(publicHeaders)
    }
  })

  it("defines an isolated Cloudflare remote state store and stage-gated prod worker", () => {
    expect(PRODUCTION_STAGE).toBe("prod")
    expect(PRODUCTION_WORKER_NAME).toBe("effect-ui-extra-playground")
    expect(PRODUCTION_DOMAIN).toBe("effect-ui-extra.maximilianfabian.dev")
    expect(PRODUCTION_ZONE).toBe("maximilianfabian.dev")
    expect(STATE_STORE_WORKER_NAME).toBe("effect-ui-extra-playground-state")
    expect(stack.stackName).toBe("EffectUiExtraPlayground")

    const source = readFileSync(
      resolve(PLAYGROUND_ROOT, "alchemy.run.ts"),
      "utf8"
    )
    expect(source).toContain("Cloudflare.state(")
    expect(source).not.toContain("localState")
    expect(source).toContain("Alchemy.RemovalPolicy.protect(isProd)")
    expect(source).toContain('directory: "./dist"')
  })
})

describe("playground-deploy workflow contract (offline)", () => {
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
    permissions: Schema.Record(Schema.String, Schema.String),
    concurrency: Schema.Struct({
      group: Schema.String,
      "cancel-in-progress": Schema.Boolean
    }),
    steps: Schema.Array(Step)
  })
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- workflow jobs carry runs-on and timeout-minutes that this test does not assert
  const workflow = Schema.decodeUnknownSync(
    Schema.Struct({
      on: Schema.Struct({
        push: Schema.Struct({ branches: Schema.Array(Schema.String) }),
        workflow_dispatch: Schema.Null,
        pull_request: Schema.Struct({ types: Schema.Array(Schema.String) })
      }),
      permissions: Schema.Record(Schema.String, Schema.String),
      jobs: Schema.Struct({
        "deploy-prod": Job,
        "deploy-preview": Job,
        "destroy-preview": Job
      })
    })
  )(Bun.YAML.parse(readFileSync(WORKFLOW_PATH, "utf8")))

  it("pins every action by 40-char commit SHA and enforces least-privilege permissions", () => {
    expect(workflow.permissions).toEqual({ contents: "read" })
    expect(workflow.jobs["deploy-prod"].permissions).toEqual({
      contents: "read"
    })
    expect(workflow.jobs["deploy-preview"].permissions).toEqual({
      contents: "read",
      "pull-requests": "write"
    })
    expect(workflow.jobs["destroy-preview"].permissions).toEqual({
      contents: "read"
    })

    const allSteps = [
      ...workflow.jobs["deploy-prod"].steps,
      ...workflow.jobs["deploy-preview"].steps,
      ...workflow.jobs["destroy-preview"].steps
    ]
    for (const step of allSteps) {
      if (step.uses !== undefined) {
        expect(step.uses).toMatch(/@[0-9a-f]{40}$/)
      }
    }
  })

  it("gates live deploys on PLAYGROUND_DEPLOY_ENABLED, blocks fork PRs, and fails fast on missing secrets", () => {
    expect(workflow.on.push.branches).toEqual(["main"])
    expect(workflow.on.pull_request.types).toEqual([
      "opened",
      "synchronize",
      "reopened",
      "closed"
    ])

    for (const [name, job] of Object.entries(workflow.jobs)) {
      expect({
        name,
        gated: job.if.includes("vars.PLAYGROUND_DEPLOY_ENABLED == 'true'")
      }).toEqual({
        name,
        gated: true
      })
      expect({
        name,
        cancelInProgress: job.concurrency["cancel-in-progress"]
      }).toEqual({
        name,
        cancelInProgress: false
      })
      const credStep = job.steps.find((s) =>
        s.name?.includes("Verify Cloudflare credentials")
      )
      expect(credStep?.run).toContain("CLOUDFLARE_API_TOKEN")
      expect(credStep?.run).toContain("CLOUDFLARE_ACCOUNT_ID")
      expect(credStep?.run).toContain("exit 1")
    }

    expect(workflow.jobs["deploy-preview"].if).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository"
    )
    expect(workflow.jobs["destroy-preview"].if).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository"
    )
    expect(workflow.jobs["destroy-preview"].if).toContain(
      "github.event.action == 'closed'"
    )
    expect(workflow.jobs["deploy-preview"].concurrency.group).toBe(
      workflow.jobs["destroy-preview"].concurrency.group
    )
  })

  it("runs Alchemy non-interactively with telemetry disabled and verifies deployed prod and preview URLs", () => {
    const prodDeploy = workflow.jobs["deploy-prod"].steps.find((s) =>
      s.run?.includes("alchemy deploy")
    )
    expect(prodDeploy?.env?.["CI"]).toBe("1")
    expect(prodDeploy?.env?.["ALCHEMY_TELEMETRY_DISABLED"]).toBe("1")
    expect(prodDeploy?.run).toContain(
      "bun alchemy deploy --stage prod --yes --no-input"
    )

    const prodCheck = workflow.jobs["deploy-prod"].steps.find((s) =>
      s.run?.includes("scripts/check-deploy.ts")
    )
    expect(prodCheck?.run).toContain(`https://${PRODUCTION_DOMAIN}`)

    const previewDeploy = workflow.jobs["deploy-preview"].steps.find((s) =>
      s.run?.includes("alchemy deploy")
    )
    expect(previewDeploy?.env?.["CI"]).toBe("1")
    expect(previewDeploy?.env?.["ALCHEMY_TELEMETRY_DISABLED"]).toBe("1")
    expect(previewDeploy?.run).toContain(
      'bun alchemy deploy --stage "pr-${PR_NUMBER}" --yes --no-input'
    )

    const previewCheck = workflow.jobs["deploy-preview"].steps.find((s) =>
      s.run?.includes('bun scripts/check-deploy.ts "$PREVIEW_URL"')
    )
    expect(previewCheck).toBeDefined()

    const previewDestroy = workflow.jobs["destroy-preview"].steps.find((s) =>
      s.run?.includes("alchemy destroy")
    )
    expect(previewDestroy?.env?.["CI"]).toBe("1")
    expect(previewDestroy?.env?.["ALCHEMY_TELEMETRY_DISABLED"]).toBe("1")
    expect(previewDestroy?.run).toContain(
      'bun alchemy destroy --stage "pr-${PR_NUMBER}" --yes --no-input'
    )
  })

  it("links the production playground URL in README.md", () => {
    const readme = readFileSync(resolve(REPO_ROOT, "README.md"), "utf8")
    expect(readme).toContain(`https://${PRODUCTION_DOMAIN}`)
  })
})
