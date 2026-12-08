import { describe, expect, it } from "bun:test"
import {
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
import { Effect, Schema } from "effect"
import { HtmlServer } from "effect/ui/html"
import stack, {
  PREVIEW_STATE_STORE_WORKER_NAME,
  PRODUCTION_DOMAIN,
  PRODUCTION_STAGE,
  PRODUCTION_STATE_STORE_WORKER_NAME,
  PRODUCTION_WORKER_NAME,
  PRODUCTION_ZONE,
  STACK_NAME,
  stateStoreWorkerNameForStage
} from "../alchemy.run.ts"
import {
  checkDeployedPlayground,
  DEFAULT_DEPLOY_MARKERS,
  extractAssetPath,
  extractDeployedUrl,
  hasImmutableAssetCacheControl,
  parseMediaType
} from "../scripts/check-deploy.ts"
import {
  decidePreviewDeploy,
  decidePreviewDestroy,
  decideProdDeploy,
  findBotPreviewCommentId,
  GITHUB_ACTIONS_BOT_LOGIN,
  isStateStoreMissingError,
  parsePreviewStagesFromStateList,
  PREVIEW_COMMENT_MARKER,
  selectOrphanPreviewStages,
  verifyStaticDistDirectory
} from "../scripts/reconcile-preview.ts"
import { App } from "../src/App.ts"
import { DEFAULT_SPEC } from "../src/theme.ts"

const PLAYGROUND_ROOT = resolve(import.meta.dir, "..")
const REPO_ROOT = resolve(PLAYGROUND_ROOT, "..")
const DIST_DIR = resolve(PLAYGROUND_ROOT, "dist")
const DIST_HTML = resolve(DIST_DIR, "index.html")
const DIST_HEADERS = resolve(DIST_DIR, "_headers")
const PUBLIC_HEADERS = resolve(PLAYGROUND_ROOT, "public/_headers")
const CHECK_SCRIPT = resolve(PLAYGROUND_ROOT, "scripts/check-deploy.ts")
const RECONCILE_SCRIPT = resolve(
  PLAYGROUND_ROOT,
  "scripts/reconcile-preview.ts"
)
const WORKFLOW_PATH = resolve(
  REPO_ROOT,
  ".github/workflows/playground-deploy.yml"
)

const runScriptCli = async (
  scriptPath: string,
  args: ReadonlyArray<string>,
  stdinText?: string
): Promise<{
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}> => {
  const proc = Bun.spawn(["bun", scriptPath, ...args], {
    cwd: PLAYGROUND_ROOT,
    stdin:
      stdinText !== undefined ? new TextEncoder().encode(stdinText) : "ignore",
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

const renderFallbackHtml = async (): Promise<string> => {
  const rendered = await Effect.runPromise(
    HtmlServer.renderToHtml(
      App,
      { spec: DEFAULT_SPEC, mode: "light", notice: null },
      { static: true }
    )
  )
  return readFileSync(resolve(PLAYGROUND_ROOT, "index.html"), "utf8").replace(
    "<!--ssr-outlet-->",
    rendered.html
  )
}

describe("playground post-deploy verification (offline HTTP + planted faults)", () => {
  it("passes against a local HTTP server serving prerendered playground HTML and immutable /assets/* cache headers", async () => {
    const hasDist = existsSync(DIST_HTML)
    const html = hasDist
      ? readFileSync(DIST_HTML, "utf8")
      : (await renderFallbackHtml()).replace(
          "</head>",
          '<link rel="stylesheet" href="/assets/index-test123.css" /></head>'
        )
    const assetPath = extractAssetPath(html)
    expect(assetPath).not.toBeNull()

    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === assetPath) {
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": "text/css; charset=utf-8",
              "cache-control": "public, max-age=31536000, immutable"
            }
          })
        }
        const headers = { "content-type": "text/html; charset=utf-8" }
        if (req.method === "HEAD") {
          return new Response(null, { status: 200, headers })
        }
        return new Response(html, { status: 200, headers })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({
          url: baseUrl,
          requireAsset: true
        })
        expect(result.ok).toBe(true)
        expect(result.headStatus).toBe(200)
        expect(result.status).toBe(200)
        expect(result.mediaType).toBe("text/html")
        expect(result.missingMarkers).toEqual([])
        expect(result.assetPath).toBe(assetPath)
        expect(result.assetStatus).toBe(200)
        expect(hasImmutableAssetCacheControl(result.assetCacheControl)).toBe(
          true
        )

        const cli = await runScriptCli(CHECK_SCRIPT, [
          "--require-asset",
          baseUrl
        ])
        expect(cli.exitCode).toBe(0)
        expect(cli.stdout).toContain("DEPLOY_CHECK_OK")
        expect(cli.stdout).toContain(`asset=${assetPath}`)
      }
    )
  })

  it("rejects HTTP 404, 500, split HEAD 200 / GET 500, and 301 redirects via both API and CLI (B5, N4)", async () => {
    const validHtml = existsSync(DIST_HTML)
      ? readFileSync(DIST_HTML, "utf8")
      : await renderFallbackHtml()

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

          const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
          expect(cli.exitCode).toBe(1)
          expect(cli.stderr).toContain(`HTTP ${status}`)
        }
      )
    }

    // Planted fault: HEAD returns 200 while GET returns 500 (API + CLI).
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

        const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("HTTP 500")
      }
    )

    // Planted fault (B5): 301 redirect pointing at a valid 200 HTML target must FAIL.
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === "/final") {
          const headers = { "content-type": "text/html; charset=utf-8" }
          return req.method === "HEAD"
            ? new Response(null, { status: 200, headers })
            : new Response(validHtml, { status: 200, headers })
        }
        return new Response(null, {
          status: 301,
          headers: { location: "/final" }
        })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({ url: baseUrl })
        expect(result.ok).toBe(false)
        expect(result.headStatus).toBe(301)
        expect(result.error).toContain("HTTP 301")

        const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("HTTP 301")
      }
    )
  })

  it("rejects spoofed media types, non-HTML, missing markers, and weak/redirected asset Cache-Control via API and CLI (B5, N4)", async () => {
    const validHtml = (
      existsSync(DIST_HTML)
        ? readFileSync(DIST_HTML, "utf8")
        : await renderFallbackHtml()
    ).replace(
      "</head>",
      '<link rel="stylesheet" href="/assets/index-fault123.css" /></head>'
    )
    const assetPath = extractAssetPath(validHtml)
    expect(assetPath).not.toBeNull()

    expect(parseMediaType('application/json; profile="text/html"')).toBe(
      "application/json"
    )
    expect(parseMediaType("TEXT/HTML; charset=utf-8")).toBe("text/html")

    // Planted fault (B5): non-HTML media type with "text/html" embedded in parameter.
    for (const badContentType of [
      'application/json; profile="text/html"',
      "application/json"
    ] as const) {
      await withTempServer(
        (req) => {
          const headers = { "content-type": badContentType }
          if (req.method === "HEAD") {
            return new Response(null, { status: 200, headers })
          }
          return new Response(validHtml, { status: 200, headers })
        },
        async (baseUrl) => {
          const result = await checkDeployedPlayground({ url: baseUrl })
          expect(result.ok).toBe(false)
          expect(result.error).toContain("text/html")

          const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
          expect(cli.exitCode).toBe(1)
          expect(cli.stderr).toContain("text/html")
        }
      )
    }

    // Planted fault: missing HTML marker (API + CLI).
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

        const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("Missing required HTML marker")
      }
    )

    // Planted fault (B5): hashed /assets/* missing immutable Cache-Control (API + CLI).
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === assetPath) {
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": "text/css; charset=utf-8",
              "cache-control": "public, max-age=60"
            }
          })
        }
        const headers = { "content-type": "text/html; charset=utf-8" }
        return req.method === "HEAD"
          ? new Response(null, { status: 200, headers })
          : new Response(validHtml, { status: 200, headers })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({
          url: baseUrl,
          requireAsset: true
        })
        expect(result.ok).toBe(false)
        expect(result.error).toContain("immutable max-age=31536000")

        const cli = await runScriptCli(CHECK_SCRIPT, [
          "--require-asset",
          baseUrl
        ])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("immutable max-age=31536000")
      }
    )

    // Planted fault (B5): hashed /assets/* returns 302 redirect (API + CLI).
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === assetPath) {
          return new Response(null, {
            status: 302,
            headers: { location: "/other.css" }
          })
        }
        const headers = { "content-type": "text/html; charset=utf-8" }
        return req.method === "HEAD"
          ? new Response(null, { status: 200, headers })
          : new Response(validHtml, { status: 200, headers })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({
          url: baseUrl,
          requireAsset: true
        })
        expect(result.ok).toBe(false)
        expect(result.assetStatus).toBe(302)

        const cli = await runScriptCli(CHECK_SCRIPT, [
          "--require-asset",
          baseUrl
        ])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("HTTP 302")
      }
    )
  })

  it("extracts the deployed HTTPS URL from Alchemy default text output and fails when missing", async () => {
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

      const okRun = await runScriptCli(CHECK_SCRIPT, ["--extract-url", okLog])
      expect(okRun.exitCode).toBe(0)
      expect(okRun.stdout.trim()).toBe(
        "https://effect-ui-extra-playground-pr-42.example.workers.dev"
      )

      const badRun = await runScriptCli(CHECK_SCRIPT, ["--extract-url", badLog])
      expect(badRun.exitCode).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("reconciliation, orphan sweep, bot comment targeting, and dist integrity (B2, B3, B4, N1)", () => {
  it("guards production deploys strictly to refs/heads/main and live main SHA (B2)", async () => {
    expect(
      decideProdDeploy({
        ref: "refs/heads/main",
        checkedOutSha: "aaaa1111",
        liveMainSha: "aaaa1111"
      }).action
    ).toBe("deploy")

    expect(
      decideProdDeploy({
        ref: "refs/heads/main",
        checkedOutSha: "aaaa1111",
        liveMainSha: "bbbb2222"
      }).action
    ).toBe("skip-stale")

    for (const badRef of ["refs/heads/feat/foo", "refs/tags/v0.7.0"] as const) {
      expect(
        decideProdDeploy({
          ref: badRef,
          checkedOutSha: "aaaa1111",
          liveMainSha: "aaaa1111"
        }).action
      ).toBe("reject")

      const cli = await runScriptCli(RECONCILE_SCRIPT, [
        "prod",
        "--ref",
        badRef,
        "--checked-out-sha",
        "aaaa1111",
        "--live-main-sha",
        "aaaa1111"
      ])
      expect(cli.exitCode).toBe(1)
      expect(cli.stderr).toContain("non-main ref")
    }
  })

  it("reconciles PR close during preview build, stale commits, reopened PRs, repeat closes, and forks (B3, B4)", () => {
    // Open same-repo PR with matching SHA deploys.
    expect(
      decidePreviewDeploy({
        isSameRepo: true,
        prState: "open",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-1"
      }).action
    ).toBe("deploy")

    // PR closed while build-preview ran -> reconcile by destroying instead of deploying!
    expect(
      decidePreviewDeploy({
        isSameRepo: true,
        prState: "closed",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-1"
      }).action
    ).toBe("destroy")

    // PR head advanced while building -> skip stale build.
    expect(
      decidePreviewDeploy({
        isSameRepo: true,
        prState: "open",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-2"
      }).action
    ).toBe("skip-stale")

    // Fork PR always skipped.
    expect(
      decidePreviewDeploy({
        isSameRepo: false,
        prState: "open",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-1"
      }).action
    ).toBe("skip-fork")

    // Delayed close arriving after reopen -> skip destroy!
    expect(
      decidePreviewDestroy({
        isSameRepo: true,
        prState: "open",
        stageExistsInState: true
      }).action
    ).toBe("skip-open")

    // Repeat close or uninitialized preview store -> skip without bootstrapping!
    expect(
      decidePreviewDestroy({
        isSameRepo: true,
        prState: "closed",
        stageExistsInState: false
      }).action
    ).toBe("skip-absent")

    // Closed same-repo PR with recorded stage -> destroy.
    expect(
      decidePreviewDestroy({
        isSameRepo: true,
        prState: "closed",
        stageExistsInState: true
      }).action
    ).toBe("destroy")

    // Fork PR close -> skip.
    expect(
      decidePreviewDestroy({
        isSameRepo: false,
        prState: "closed",
        stageExistsInState: true
      }).action
    ).toBe("skip-fork")
  })

  it("parses recorded preview stages, selects closed/missing orphans, and recognizes missing state store without masking auth errors (B3, B4)", () => {
    const rawList = [
      "EffectUiExtraPlayground/prod/",
      "EffectUiExtraPlayground/pr-50/",
      "EffectUiExtraPlayground/pr-12/",
      "EffectUiExtraPlayground/pr-12/",
      "EffectUiExtraPlayground/pr-bad/",
      "EffectUiExtraPlayground/pr-0/"
    ].join("\n")

    const stages = parsePreviewStagesFromStateList(rawList)
    expect(stages).toEqual([
      { stage: "pr-12", prNumber: 12 },
      { stage: "pr-50", prNumber: 50 }
    ])

    const orphans = selectOrphanPreviewStages(
      stages,
      new Map([
        [12, "closed"],
        [50, "open"]
      ])
    )
    expect(orphans).toEqual([{ stage: "pr-12", prNumber: 12 }])

    const missingMsg = `StateStoreError: Cloudflare State Store '${PREVIEW_STATE_STORE_WORKER_NAME}' not found. Run 'alchemy state bootstrap --backend cloudflare --name ${PREVIEW_STATE_STORE_WORKER_NAME} --profile <your-ci-profile>' first, or pass --yes.`
    expect(
      isStateStoreMissingError(missingMsg, PREVIEW_STATE_STORE_WORKER_NAME)
    ).toBe(true)
    expect(
      isStateStoreMissingError(
        "Unauthorized: HTTP 401 Invalid API Token",
        PREVIEW_STATE_STORE_WORKER_NAME
      )
    ).toBe(false)
    expect(
      isStateStoreMissingError(missingMsg, PRODUCTION_STATE_STORE_WORKER_NAME)
    ).toBe(false)
  })

  it("matches only GitHub Actions bot comments when upserting preview links (N1)", async () => {
    const comments = [
      {
        id: 101,
        body: `${PREVIEW_COMMENT_MARKER}\nSpoofed by human`,
        user: { login: "someone", type: "User" }
      },
      {
        id: 202,
        body: `${PREVIEW_COMMENT_MARKER}\n**Playground preview:** https://preview.workers.dev`,
        user: { login: GITHUB_ACTIONS_BOT_LOGIN, type: "Bot" }
      }
    ] as const

    expect(findBotPreviewCommentId(comments)).toBe(202)
    expect(findBotPreviewCommentId([comments[0]])).toBeNull()

    const cli = await runScriptCli(
      RECONCILE_SCRIPT,
      ["find-comment"],
      JSON.stringify(comments)
    )
    expect(cli.exitCode).toBe(0)
    expect(cli.stdout.trim()).toBe("202")
  })

  it("rejects symlinks or missing _headers in static dist artifacts (B1)", () => {
    if (existsSync(DIST_HTML)) {
      expect(() => verifyStaticDistDirectory(DIST_DIR)).not.toThrow()
    }

    const dir = mkdtempSync(join(tmpdir(), "eui-dist-check-"))
    try {
      const okDir = join(dir, "ok")
      mkdirSync(join(okDir, "assets"), { recursive: true })
      writeFileSync(join(okDir, "index.html"), "<!doctype html>", "utf8")
      writeFileSync(
        join(okDir, "_headers"),
        "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n",
        "utf8"
      )
      expect(() => verifyStaticDistDirectory(okDir)).not.toThrow()

      // Planted symlink fault must fail!
      symlinkSync("/etc/passwd", join(okDir, "assets/evil.txt"))
      expect(() => verifyStaticDistDirectory(okDir)).toThrow(/symlink/)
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

  it("uses distinct remote Cloudflare state stores per environment, disables workersDev on prod, and never uses localState (B1, N2)", () => {
    expect(STACK_NAME).toBe("EffectUiExtraPlayground")
    expect(PRODUCTION_STAGE).toBe("prod")
    expect(PRODUCTION_WORKER_NAME).toBe("effect-ui-extra-playground")
    expect(PRODUCTION_DOMAIN).toBe("effect-ui-extra.maximilianfabian.dev")
    expect(PRODUCTION_ZONE).toBe("maximilianfabian.dev")
    expect(PRODUCTION_STATE_STORE_WORKER_NAME).toBe(
      "effect-ui-extra-playground-state"
    )
    expect(PREVIEW_STATE_STORE_WORKER_NAME).toBe(
      "effect-ui-extra-playground-preview-state"
    )
    expect(stateStoreWorkerNameForStage("prod")).toBe(
      PRODUCTION_STATE_STORE_WORKER_NAME
    )
    expect(stateStoreWorkerNameForStage("pr-42")).toBe(
      PREVIEW_STATE_STORE_WORKER_NAME
    )
    expect(stack.stackName).toBe(STACK_NAME)

    const source = readFileSync(
      resolve(PLAYGROUND_ROOT, "alchemy.run.ts"),
      "utf8"
    )
    expect(source).toContain("Cloudflare.state(")
    expect(source).not.toContain("localState")
    expect(source).toContain("workersDev: false")
    expect(source).toContain("workersDev: true")
    expect(source).toContain("Alchemy.RemovalPolicy.protect(isProd)")
    expect(source).toContain('directory: "./dist"')
  })
})

describe("playground-deploy workflow contract (offline, B1–B4, N1)", () => {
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
    needs: Schema.optional(
      Schema.Union([Schema.String, Schema.Array(Schema.String)])
    ),
    environment: Schema.optional(Schema.String),
    permissions: Schema.Record(Schema.String, Schema.String),
    concurrency: Schema.optional(
      Schema.Struct({
        group: Schema.String,
        "cancel-in-progress": Schema.Boolean
      })
    ),
    steps: Schema.Array(Step)
  })
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- workflow jobs carry runs-on, outputs, and timeout-minutes that this test does not assert
  const workflow = Schema.decodeUnknownSync(
    Schema.Struct({
      on: Schema.Struct({
        push: Schema.Struct({ branches: Schema.Array(Schema.String) }),
        workflow_dispatch: Schema.Struct({
          inputs: Schema.Struct({
            mode: Schema.Struct({
              type: Schema.String,
              default: Schema.String,
              options: Schema.Array(Schema.String)
            })
          })
        }),
        pull_request: Schema.Struct({ types: Schema.Array(Schema.String) }),
        schedule: Schema.Array(Schema.Struct({ cron: Schema.String }))
      }),
      permissions: Schema.Record(Schema.String, Schema.String),
      jobs: Schema.Struct({
        "deploy-prod": Job,
        "build-preview": Job,
        "deploy-preview": Job,
        "destroy-preview": Job,
        "sweep-previews": Job
      })
    })
  )(Bun.YAML.parse(readFileSync(WORKFLOW_PATH, "utf8")))

  it("pins every action by 40-char SHA, sets persist-credentials: false on every checkout, and enforces least-privilege permissions", () => {
    expect(workflow.permissions).toEqual({ contents: "read" })
    expect(workflow.jobs["deploy-prod"].permissions).toEqual({
      contents: "read"
    })
    expect(workflow.jobs["build-preview"].permissions).toEqual({
      contents: "read"
    })
    expect(workflow.jobs["deploy-preview"].permissions).toEqual({
      contents: "read",
      "pull-requests": "write"
    })
    expect(workflow.jobs["destroy-preview"].permissions).toEqual({
      contents: "read"
    })
    expect(workflow.jobs["sweep-previews"].permissions).toEqual({
      contents: "read"
    })

    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      for (const step of job.steps) {
        if (step.uses !== undefined) {
          expect(step.uses).toMatch(/@[0-9a-f]{40}$/)
          if (step.uses.startsWith("actions/checkout@")) {
            expect({
              jobName,
              persistCredentials: step.with?.["persist-credentials"]
            }).toEqual({
              jobName,
              persistCredentials: false
            })
          }
        }
      }
    }
  })

  it("enforces the zero-trust untrusted-build / trusted-main split and separate production vs preview GitHub Environments (B1)", () => {
    const buildJob = workflow.jobs["build-preview"]
    expect(buildJob.environment).toBeUndefined()
    const buildSerialized = JSON.stringify(buildJob)
    expect(buildSerialized).not.toContain("CLOUDFLARE_")
    expect(buildSerialized).not.toContain("secrets.")

    expect(workflow.jobs["deploy-prod"].environment).toBe("production")
    expect(workflow.jobs["deploy-preview"].environment).toBe("preview")
    expect(workflow.jobs["destroy-preview"].environment).toBe("preview")
    expect(workflow.jobs["sweep-previews"].environment).toBe("preview")

    // Trusted preview deploy/destroy/sweep jobs MUST check out refs/heads/main.
    for (const trustedJobName of [
      "deploy-preview",
      "destroy-preview",
      "sweep-previews"
    ] as const) {
      const checkout = workflow.jobs[trustedJobName].steps.find((s) =>
        s.uses?.startsWith("actions/checkout@")
      )
      expect({ trustedJobName, ref: checkout?.with?.["ref"] }).toEqual({
        trustedJobName,
        ref: "refs/heads/main"
      })
    }

    // deploy-preview depends on build-preview and shares the per-PR concurrency group with destroy-preview.
    expect(workflow.jobs["deploy-preview"].needs).toEqual(["build-preview"])
    expect(workflow.jobs["deploy-preview"].concurrency?.group).toBe(
      workflow.jobs["destroy-preview"].concurrency?.group
    )
    expect(
      workflow.jobs["deploy-preview"].concurrency?.["cancel-in-progress"]
    ).toBe(false)
    expect(
      workflow.jobs["deploy-prod"].concurrency?.["cancel-in-progress"]
    ).toBe(false)
    expect(
      workflow.jobs["sweep-previews"].concurrency?.["cancel-in-progress"]
    ).toBe(false)

    // Every credentialed job fails fast on missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID.
    for (const name of [
      "deploy-prod",
      "deploy-preview",
      "destroy-preview",
      "sweep-previews"
    ] as const) {
      const credStep = workflow.jobs[name].steps.find((s) =>
        s.name?.includes("Cloudflare credentials")
      )
      expect(credStep?.run).toContain("CLOUDFLARE_API_TOKEN")
      expect(credStep?.run).toContain("CLOUDFLARE_ACCOUNT_ID")
      expect(credStep?.run).toContain("exit 1")
    }
  })

  it("replays exact job if-guards: blocks feature/tag dispatches, fork PRs, and disabled flag (B1, B2, B4)", () => {
    interface EventCtx {
      readonly ref: string
      readonly eventName:
        "push" | "workflow_dispatch" | "pull_request" | "schedule"
      readonly action?: "opened" | "synchronize" | "reopened" | "closed"
      readonly inputMode?: "deploy-prod" | "sweep-previews"
      readonly headRepo?: string
      readonly repo: string
      readonly deployEnabled: string
    }

    const evalJobIf = (expr: string, ctx: EventCtx): boolean => {
      const lookup: Readonly<Record<string, string>> = {
        "github.ref": ctx.ref,
        "github.event_name": ctx.eventName,
        "github.event.action": ctx.action ?? "",
        "github.event.pull_request.head.repo.full_name": ctx.headRepo ?? "",
        "github.repository": ctx.repo,
        "inputs.mode": ctx.inputMode ?? "",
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
        if (tok.startsWith("'") && tok.endsWith("'")) {
          return tok.slice(1, -1)
        }
        if (Object.hasOwn(lookup, tok)) {
          return lookup[tok] ?? ""
        }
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

    // Feature-branch and tag workflow_dispatch MUST NOT trigger deploy-prod or sweep-previews (B2).
    for (const nonMainRef of [
      "refs/heads/feat/foo",
      "refs/tags/v0.7.0"
    ] as const) {
      for (const inputMode of ["deploy-prod", "sweep-previews"] as const) {
        const ctx: EventCtx = {
          ref: nonMainRef,
          eventName: "workflow_dispatch",
          inputMode,
          repo,
          deployEnabled: "true"
        }
        expect(evalJobIf(workflow.jobs["deploy-prod"].if, ctx)).toBe(false)
        expect(evalJobIf(workflow.jobs["sweep-previews"].if, ctx)).toBe(false)
      }
    }

    // Main push + main dispatch select only the intended job.
    expect(
      evalJobIf(workflow.jobs["deploy-prod"].if, {
        ref: "refs/heads/main",
        eventName: "push",
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)
    expect(
      evalJobIf(workflow.jobs["deploy-prod"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        inputMode: "deploy-prod",
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)
    expect(
      evalJobIf(workflow.jobs["sweep-previews"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        inputMode: "deploy-prod",
        repo,
        deployEnabled: "true"
      })
    ).toBe(false)
    expect(
      evalJobIf(workflow.jobs["sweep-previews"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        inputMode: "sweep-previews",
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)
    expect(
      evalJobIf(workflow.jobs["deploy-prod"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_dispatch",
        inputMode: "sweep-previews",
        repo,
        deployEnabled: "true"
      })
    ).toBe(false)
    expect(
      evalJobIf(workflow.jobs["sweep-previews"].if, {
        ref: "refs/heads/main",
        eventName: "schedule",
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)

    // Fork PRs never trigger any preview build, deploy, or destroy job.
    for (const action of ["opened", "closed"] as const) {
      const forkCtx: EventCtx = {
        ref: "refs/pull/99/merge",
        eventName: "pull_request",
        action,
        headRepo: "attacker/effect-ui-extra",
        repo,
        deployEnabled: "true"
      }
      expect(evalJobIf(workflow.jobs["build-preview"].if, forkCtx)).toBe(false)
      expect(evalJobIf(workflow.jobs["deploy-preview"].if, forkCtx)).toBe(false)
      expect(evalJobIf(workflow.jobs["destroy-preview"].if, forkCtx)).toBe(
        false
      )
    }

    // Opt-in flag off disables all 5 jobs.
    for (const job of Object.values(workflow.jobs)) {
      expect(
        evalJobIf(job.if, {
          ref: "refs/heads/main",
          eventName: "push",
          repo,
          deployEnabled: "false"
        })
      ).toBe(false)
    }
  })

  it("verifies deployed URLs with --require-asset and publishes preview summary/comment only after verification succeeds (B5, N1)", () => {
    const prodCheck = workflow.jobs["deploy-prod"].steps.find((s) =>
      s.run?.includes("scripts/check-deploy.ts")
    )
    expect(prodCheck?.run).toContain(
      `--require-asset "https://${PRODUCTION_DOMAIN}"`
    )

    const previewSteps = workflow.jobs["deploy-preview"].steps
    const deployIdx = previewSteps.findIndex((s) => s.id === "deploy")
    const verifyIdx = previewSteps.findIndex((s) =>
      s.run?.includes('scripts/check-deploy.ts --require-asset "$PREVIEW_URL"')
    )
    const publishIdx = previewSteps.findIndex((s) =>
      s.run?.includes("GITHUB_STEP_SUMMARY")
    )
    expect(deployIdx).toBeGreaterThanOrEqual(0)
    expect(verifyIdx).toBeGreaterThan(deployIdx)
    expect(publishIdx).toBeGreaterThan(verifyIdx)
    expect(previewSteps[publishIdx]?.run).toContain(
      "reconcile-preview.ts find-comment"
    )
  })

  it("links the production playground URL in README.md", () => {
    const readme = readFileSync(resolve(REPO_ROOT, "README.md"), "utf8")
    expect(readme).toContain(`https://${PRODUCTION_DOMAIN}`)
  })
})
