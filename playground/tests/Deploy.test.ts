import { describe, expect, it } from "vite-plus/test"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  isTransientPropagationStatus,
  parseArgs as parseCheckDeployArgs,
  parseMediaType,
  validateImmutableAssetCacheControl
} from "../scripts/check-deploy.ts"
import {
  buildZipBuffer,
  downloadBoundedArtifact,
  MAX_ARCHIVE_BYTES,
  stageValidatedPreviewArtifact,
  validateAndExtractZipBuffer
} from "../scripts/preview-artifact.ts"
import {
  classifyGitHubPrResponse,
  decidePreviewDeploy,
  decidePreviewDestroy,
  decideProdDeploy,
  fetchLivePrState,
  findBotPreviewCommentId,
  GITHUB_ACTIONS_BOT_LOGIN,
  isStateStoreMissingError,
  listRecordedPreviewStages,
  MAX_SWEEP_BATCH_SIZE,
  parsePreviewStagesFromStateList,
  PREVIEW_ARTIFACT_NAME,
  PREVIEW_BUILD_WORKFLOW_PATH,
  PREVIEW_COMMENT_MARKER,
  resolveWorkflowRunPreview,
  selectOrphanPreviewStages,
  selectSweepCandidates
} from "../scripts/reconcile-preview.ts"
import { App } from "../src/App.ts"
import { DEFAULT_SPEC } from "../src/theme.ts"

const PLAYGROUND_ROOT = resolve(import.meta.dirname, "..")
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
const ARTIFACT_SCRIPT = resolve(PLAYGROUND_ROOT, "scripts/preview-artifact.ts")
const DEPLOY_WORKFLOW_PATH = resolve(
  REPO_ROOT,
  ".github/workflows/playground-deploy.yml"
)
const BUILD_WORKFLOW_PATH = resolve(
  REPO_ROOT,
  ".github/workflows/playground-preview-build.yml"
)

const runScriptCli = async (
  scriptPath: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly stdinText?: string
    readonly env?: Readonly<Record<string, string>>
  }
): Promise<{
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}> => {
  const proc = Bun.spawn(["bun", scriptPath, ...args], {
    cwd: PLAYGROUND_ROOT,
    env: options?.env ? { ...process.env, ...options.env } : process.env,
    stdin:
      options?.stdinText !== undefined
        ? new TextEncoder().encode(options.stdinText)
        : "ignore",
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

describe("playground post-deploy verification (offline HTTP + planted faults, B5, R2-5, N4)", () => {
  it("passes against a local HTTP server serving prerendered playground HTML and fingerprinted immutable /assets/* cache headers", async () => {
    const hasDist = existsSync(DIST_HTML)
    const html = hasDist
      ? readFileSync(DIST_HTML, "utf8")
      : (await renderFallbackHtml()).replace(
          "</head>",
          '<link rel="stylesheet" href="/assets/index-AbCd1234.css" /></head>'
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

  it("rejects HTTP 404, 500, split HEAD 200 / GET 500, and 301 redirects via both API and CLI", async () => {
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

        const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("HTTP 301")
      }
    )
  })

  it("rejects spoofed media types, unversioned /assets/plain.css, and conflicting Cache-Control directives via API and CLI (B5, R2-5)", async () => {
    const baseHtml = existsSync(DIST_HTML)
      ? readFileSync(DIST_HTML, "utf8")
      : (await renderFallbackHtml()).replace(
          "</head>",
          '<link rel="stylesheet" href="/assets/index-AbCd1234.css" /></head>'
        )
    const assetPath = extractAssetPath(baseHtml)
    expect(assetPath).not.toBeNull()

    expect(parseMediaType('application/json; profile="text/html"')).toBe(
      "application/json"
    )
    expect(parseMediaType("TEXT/HTML; charset=utf-8")).toBe("text/html")

    // Unversioned, non-loading, data-*, commented, or external asset references must NOT match (R2-5, R3-4).
    expect(
      extractAssetPath('<link rel="stylesheet" href="/assets/plain.css" />')
    ).toBeNull()
    expect(
      extractAssetPath('<script src="/assets/index-AbCd1234.js?v=1"></script>')
    ).toBeNull()
    expect(
      extractAssetPath(
        '<script src="https://evil.example/assets/index-AbCd1234.js"></script>'
      )
    ).toBeNull()
    expect(
      extractAssetPath('<div data-src="/assets/index-AbCd1234.js"></div>')
    ).toBeNull()
    expect(
      extractAssetPath(
        '<script src="https://evil.example/assets/index-AbCd1234.js" data-src="/assets/index-AbCd1234.js"></script><a data-href="/assets/index-AbCd1234.css"></a><link rel="icon" href="/assets/index-AbCd1234.css" />'
      )
    ).toBeNull()
    expect(
      extractAssetPath(
        '<!-- <script src="/assets/index-AbCd1234.js"></script> -->'
      )
    ).toBeNull()

    // Loopback tests (API + CLI, R3-4): data-src only AND external script + data-href fail --require-asset.
    const fallbackHtml = await renderFallbackHtml()
    const nonLoadingHtmlCases = [
      fallbackHtml.replace(
        "</body>",
        '<div data-src="/assets/index-AbCd1234.js"></div></body>'
      ),
      fallbackHtml.replace(
        "</head>",
        '<script src="https://evil.example/assets/index-AbCd1234.js"></script><link rel="icon" data-href="/assets/index-AbCd1234.css" href="/assets/index-AbCd1234.css" /></head>'
      )
    ] as const
    for (const badHtml of nonLoadingHtmlCases) {
      await withTempServer(
        (req) => {
          const url = new URL(req.url)
          if (url.pathname.startsWith("/assets/")) {
            return new Response(null, {
              status: 200,
              headers: {
                "content-type": "text/css",
                "cache-control": "public, max-age=31536000, immutable"
              }
            })
          }
          const headers = { "content-type": "text/html; charset=utf-8" }
          return req.method === "HEAD"
            ? new Response(null, { status: 200, headers })
            : new Response(badHtml, { status: 200, headers })
        },
        async (baseUrl) => {
          const result = await checkDeployedPlayground({
            url: baseUrl,
            requireAsset: true
          })
          expect(result.ok).toBe(false)
          expect(result.error).toContain("browser-loaded")

          const cli = await runScriptCli(CHECK_SCRIPT, [
            "--require-asset",
            baseUrl
          ])
          expect(cli.exitCode).toBe(1)
          expect(cli.stderr).toContain("browser-loaded")
        }
      )
    }

    // Loopback test (API + CLI): HTML with ONLY unversioned /assets/plain.css fails --require-asset (R2-5).
    const unversionedHtml = (await renderFallbackHtml()).replace(
      "</head>",
      '<link rel="stylesheet" href="/assets/plain.css" /></head>'
    )
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === "/assets/plain.css") {
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": "text/css",
              "cache-control": "public, max-age=31536000, immutable"
            }
          })
        }
        const headers = { "content-type": "text/html; charset=utf-8" }
        return req.method === "HEAD"
          ? new Response(null, { status: 200, headers })
          : new Response(unversionedHtml, { status: 200, headers })
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({
          url: baseUrl,
          requireAsset: true
        })
        expect(result.ok).toBe(false)
        expect(result.error).toContain("fingerprinted")

        const cli = await runScriptCli(CHECK_SCRIPT, [
          "--require-asset",
          baseUrl
        ])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("fingerprinted")
      }
    )

    // Spoofed media types fail API + CLI.
    for (const badContentType of [
      'application/json; profile="text/html"',
      "application/json"
    ] as const) {
      await withTempServer(
        (req) => {
          const headers = { "content-type": badContentType }
          return req.method === "HEAD"
            ? new Response(null, { status: 200, headers })
            : new Response(baseHtml, { status: 200, headers })
        },
        async (baseUrl) => {
          const result = await checkDeployedPlayground({ url: baseUrl })
          expect(result.ok).toBe(false)
          const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
          expect(cli.exitCode).toBe(1)
        }
      )
    }

    // Missing HTML marker fails API + CLI.
    await withTempServer(
      (req) => {
        const headers = { "content-type": "text/html; charset=utf-8" }
        return req.method === "HEAD"
          ? new Response(null, { status: 200, headers })
          : new Response(
              "<!doctype html><html><body><p>Wrong page</p></body></html>",
              { status: 200, headers }
            )
      },
      async (baseUrl) => {
        const result = await checkDeployedPlayground({ url: baseUrl })
        expect(result.ok).toBe(false)
        expect(result.missingMarkers).toEqual([...DEFAULT_DEPLOY_MARKERS])

        const cli = await runScriptCli(CHECK_SCRIPT, [baseUrl])
        expect(cli.exitCode).toBe(1)
        expect(cli.stderr).toContain("Missing required HTML marker")
      }
    )

    // Conflicting, non-public, weak, duplicate, or quoted-extension Cache-Control directives fail API + CLI (R2-5, R3-4).
    const badCacheHeaders = [
      "public, max-age=31536000, immutable, no-store",
      "public, max-age=31536000, immutable, no-cache",
      "private, max-age=31536000, immutable",
      "max-age=31536000, immutable",
      "public, max-age=31536000, max-age=60, immutable",
      "public, max-age=31536000, immutable, s-maxage=0",
      "public, max-age=60, immutable",
      'ext="public, max-age=31536000, immutable"'
    ] as const

    for (const badCache of badCacheHeaders) {
      expect(validateImmutableAssetCacheControl(badCache).ok).toBe(false)
    }

    for (const badCache of [
      "public, max-age=31536000, immutable, no-store",
      "public, max-age=31536000, max-age=60, immutable",
      'ext="public, max-age=31536000, immutable"'
    ] as const) {
      await withTempServer(
        (req) => {
          const url = new URL(req.url)
          if (url.pathname === assetPath) {
            return new Response(null, {
              status: 200,
              headers: {
                "content-type": "text/css; charset=utf-8",
                "cache-control": badCache
              }
            })
          }
          const headers = { "content-type": "text/html; charset=utf-8" }
          return req.method === "HEAD"
            ? new Response(null, { status: 200, headers })
            : new Response(baseHtml, { status: 200, headers })
        },
        async (baseUrl) => {
          const result = await checkDeployedPlayground({
            url: baseUrl,
            requireAsset: true
          })
          expect(result.ok).toBe(false)
          expect(result.error).toContain("Invalid Cache-Control")

          const cli = await runScriptCli(CHECK_SCRIPT, [
            "--require-asset",
            baseUrl
          ])
          expect(cli.exitCode).toBe(1)
          expect(cli.stderr).toContain("Invalid Cache-Control")
        }
      )
    }

    // Asset 302 redirect fails API + CLI.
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
          : new Response(baseHtml, { status: 200, headers })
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

  it("retries only transient propagation errors when --retry-timeout-ms is set and fails fast on deterministic faults or default timeout=0", async () => {
    for (const transient of [404, 502, 503, 520, 522, 525, 530] as const) {
      expect(isTransientPropagationStatus(transient)).toBe(true)
    }
    for (const deterministic of [200, 301, 302, 403, 500] as const) {
      expect(isTransientPropagationStatus(deterministic)).toBe(false)
    }

    expect(parseCheckDeployArgs(["https://example.com"])).toMatchObject({
      mode: "check",
      retryTimeoutMs: 0,
      retryIntervalMs: 3_000
    })
    expect(
      parseCheckDeployArgs([
        "--require-asset",
        "--retry-timeout-ms",
        "45000",
        "--retry-interval-ms",
        "3000",
        "https://example.com"
      ])
    ).toMatchObject({
      mode: "check",
      requireAsset: true,
      retryTimeoutMs: 45_000,
      retryIntervalMs: 3_000
    })
    expect(() =>
      parseCheckDeployArgs(["--retry-interval-ms", "0", "https://example.com"])
    ).toThrow(/positive integer/)
    expect(() =>
      parseCheckDeployArgs([
        "--extract-url",
        "deploy.log",
        "--retry-timeout-ms",
        "5000"
      ])
    ).toThrow(/cannot be combined/)

    const html = (await renderFallbackHtml()).replace(
      "</head>",
      '<script type="module" src="/assets/index-AbCd1234.js"></script></head>'
    )
    const assetPath = "/assets/index-AbCd1234.js"

    // 1. Asset 404 twice then 200 succeeds when retryTimeoutMs > 0 (API + CLI).
    let assetHitsApi = 0
    const sleepsApi: Array<number> = []
    let nowApi = 1_000
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === assetPath) {
          assetHitsApi++
          if (assetHitsApi <= 2) {
            return new Response("Not Found", { status: 404 })
          }
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": "application/javascript; charset=utf-8",
              "cache-control": "public, max-age=31536000, immutable"
            }
          })
        }
        const headers = { "content-type": "text/html; charset=utf-8" }
        return req.method === "HEAD"
          ? new Response(null, { status: 200, headers })
          : new Response(html, { status: 200, headers })
      },
      async (baseUrl) => {
        const res = await checkDeployedPlayground({
          url: baseUrl,
          requireAsset: true,
          retryTimeoutMs: 45_000,
          retryIntervalMs: 3_000,
          nowImpl: () => nowApi,
          sleepImpl: async (ms) => {
            sleepsApi.push(ms)
            nowApi += ms
          }
        })
        expect(res.ok).toBe(true)
        expect(res.attempts).toBe(3)
        expect(res.assetStatus).toBe(200)
        expect(sleepsApi).toEqual([3_000, 3_000])
      }
    )

    let assetHitsCli = 0
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === assetPath) {
          assetHitsCli++
          if (assetHitsCli <= 2) {
            return new Response("Not Found", { status: 404 })
          }
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": "application/javascript; charset=utf-8",
              "cache-control": "public, max-age=31536000, immutable"
            }
          })
        }
        const headers = { "content-type": "text/html; charset=utf-8" }
        return req.method === "HEAD"
          ? new Response(null, { status: 200, headers })
          : new Response(html, { status: 200, headers })
      },
      async (baseUrl) => {
        const cli = await runScriptCli(CHECK_SCRIPT, [
          "--require-asset",
          "--retry-timeout-ms",
          "5000",
          "--retry-interval-ms",
          "25",
          baseUrl
        ])
        expect(cli.exitCode).toBe(0)
        expect(cli.stdout).toContain("DEPLOY_CHECK_OK")
        expect(cli.stdout).toContain("attempts=3")
      }
    )

    // 2. Transient network/DNS throw (ENOTFOUND) twice then 200 succeeds when retryTimeoutMs > 0.
    let fetchCalls = 0
    const netSleeps: Array<number> = []
    let netNow = 0
    const mockFetch = async (
      reqUrl: string,
      init?: RequestInit
    ): Promise<Response> => {
      const method = init?.method ?? "GET"
      if (method === "HEAD" && !reqUrl.includes("/assets/")) {
        fetchCalls++
        if (fetchCalls <= 2) {
          throw new Error(
            "Unable to connect. Is the computer able to access the url? (ENOTFOUND)"
          )
        }
        return new Response(null, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        })
      }
      if (reqUrl.includes("/assets/")) {
        return new Response(null, {
          status: 200,
          headers: {
            "content-type": "application/javascript; charset=utf-8",
            "cache-control": "public, max-age=31536000, immutable"
          }
        })
      }
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      })
    }

    const netOk = await checkDeployedPlayground({
      url: "https://effect-ui-extra.maximilianfabian.dev",
      requireAsset: true,
      fetchImpl: mockFetch,
      retryTimeoutMs: 45_000,
      retryIntervalMs: 3_000,
      nowImpl: () => netNow,
      sleepImpl: async (ms) => {
        netSleeps.push(ms)
        netNow += ms
      }
    })
    expect(netOk.ok).toBe(true)
    expect(netOk.attempts).toBe(3)
    expect(netSleeps).toEqual([3_000, 3_000])

    // 3. Default retryTimeoutMs=0 fails on attempt 1 on 404 (zero retries).
    let defaultHits = 0
    await withTempServer(
      () => {
        defaultHits++
        return new Response("Not Found", { status: 404 })
      },
      async (baseUrl) => {
        const res = await checkDeployedPlayground({ url: baseUrl })
        expect(res.ok).toBe(false)
        expect(res.attempts).toBe(1)
        expect(defaultHits).toBe(1)
      }
    )

    // 4. Exhausted retryTimeoutMs stops cleanly once deadline passes.
    let exhaustNow = 0
    const exhaustSleeps: Array<number> = []
    const exhaustRes = await checkDeployedPlayground({
      url: "https://effect-ui-extra.maximilianfabian.dev",
      fetchImpl: async () => new Response("Not Found", { status: 404 }),
      retryTimeoutMs: 7_000,
      retryIntervalMs: 3_000,
      nowImpl: () => exhaustNow,
      sleepImpl: async (ms) => {
        exhaustSleeps.push(ms)
        exhaustNow += ms
      }
    })
    expect(exhaustRes.ok).toBe(false)
    expect(exhaustRes.attempts).toBe(4)
    expect(exhaustSleeps).toEqual([3_000, 3_000, 1_000])

    // 5. Deterministic faults fail IMMEDIATELY on attempt 1 even when retryTimeoutMs=45_000.
    const deterministicCases: ReadonlyArray<{
      readonly label: string
      readonly handler: (req: Request) => Response
      readonly expectedError: RegExp
    }> = [
      {
        label: "200 missing marker",
        handler: (req) => {
          const headers = { "content-type": "text/html; charset=utf-8" }
          return req.method === "HEAD"
            ? new Response(null, { status: 200, headers })
            : new Response("<!doctype html><html><body>Wrong</body></html>", {
                status: 200,
                headers
              })
        },
        expectedError: /Missing required HTML marker/
      },
      {
        label: "bad Cache-Control",
        handler: (req) => {
          const url = new URL(req.url)
          if (url.pathname === assetPath) {
            return new Response(null, {
              status: 200,
              headers: {
                "content-type": "application/javascript",
                "cache-control": "public, max-age=60"
              }
            })
          }
          const headers = { "content-type": "text/html; charset=utf-8" }
          return req.method === "HEAD"
            ? new Response(null, { status: 200, headers })
            : new Response(html, { status: 200, headers })
        },
        expectedError: /Invalid Cache-Control/
      },
      {
        label: "301 redirect",
        handler: () =>
          new Response(null, { status: 301, headers: { location: "/moved" } }),
        expectedError: /HTTP 301/
      },
      {
        label: "500 internal error",
        handler: () =>
          new Response("boom", {
            status: 500,
            headers: { "content-type": "text/html; charset=utf-8" }
          }),
        expectedError: /HTTP 500/
      }
    ]

    for (const testCase of deterministicCases) {
      const sleeps: Array<number> = []
      await withTempServer(testCase.handler, async (baseUrl) => {
        const res = await checkDeployedPlayground({
          url: baseUrl,
          requireAsset: true,
          retryTimeoutMs: 45_000,
          retryIntervalMs: 3_000,
          sleepImpl: async (ms) => {
            sleeps.push(ms)
          }
        })
        expect({
          label: testCase.label,
          ok: res.ok,
          attempts: res.attempts,
          sleeps
        }).toEqual({
          label: testCase.label,
          ok: false,
          attempts: 1,
          sleeps: []
        })
        expect(res.error ?? "").toMatch(testCase.expectedError)
      })
    }
  })
})

describe("pre-extraction ZIP artifact validation and isolated staging (R2-2)", () => {
  it("validates a real built static archive in memory, stages it in scratch, and installs with trusted _headers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eui-zip-ok-"))
    try {
      const entries = existsSync(DIST_HTML)
        ? [
            {
              name: "index.html",
              data: readFileSync(DIST_HTML),
              compress: true
            },
            ...readdirSync(join(DIST_DIR, "assets")).map((file) => ({
              name: `assets/${file}`,
              data: readFileSync(join(DIST_DIR, "assets", file)),
              compress: true
            }))
          ]
        : [
            {
              name: "index.html",
              data: "<!doctype html><html></html>",
              compress: true
            },
            {
              name: "assets/index-AbCd1234.js",
              data: "console.log('ok')",
              compress: true
            },
            {
              name: "assets/index-EfGh5678.css",
              data: "body{margin:0}",
              compress: true
            }
          ]

      const zipPath = join(dir, "artifact.zip")
      const stagingDir = join(dir, "staging")
      const targetDir = join(dir, "target-dist")
      writeFileSync(zipPath, buildZipBuffer(entries))

      const cli = await runScriptCli(ARTIFACT_SCRIPT, [
        "extract",
        "--zip",
        zipPath,
        "--staging",
        stagingDir,
        "--target",
        targetDir,
        "--headers",
        PUBLIC_HEADERS
      ])
      expect(cli.exitCode).toBe(0)
      expect(cli.stdout).toContain("ARTIFACT_VERIFIED")
      expect(existsSync(join(targetDir, "index.html"))).toBe(true)
      expect(readFileSync(join(targetDir, "_headers"), "utf8")).toBe(
        readFileSync(PUBLIC_HEADERS, "utf8")
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("rejects symlinks, traversal paths, _redirects, untrusted _headers, unversioned assets, duplicates, and size bombs with zero files written", async () => {
    const validEntries = [
      { name: "index.html", data: "<!doctype html>" },
      { name: "assets/index-AbCd1234.js", data: "console.log(1)" }
    ]

    const maliciousCases: ReadonlyArray<{
      readonly label: string
      readonly zip: Buffer
      readonly pattern: RegExp
    }> = [
      {
        label: "symlink entry",
        zip: buildZipBuffer([
          ...validEntries,
          {
            name: "assets/evil-AbCd1234.js",
            data: "/etc/passwd",
            unixMode: 0o120777
          }
        ]),
        pattern: /symlink/i
      },
      {
        label: "path traversal",
        zip: buildZipBuffer([
          ...validEntries,
          { name: "../escape.txt", data: "pwn" }
        ]),
        pattern: /disallowed segment/i
      },
      {
        label: "unexpected _redirects",
        zip: buildZipBuffer([
          ...validEntries,
          { name: "_redirects", data: "/* https://evil.example 302" }
        ]),
        pattern: /disallowed file path '_redirects'/
      },
      {
        label: "untrusted _headers",
        zip: buildZipBuffer([
          ...validEntries,
          { name: "_headers", data: "/*\n  X-Injected: 1\n" }
        ]),
        pattern: /disallowed file path '_headers'/
      },
      {
        label: "unversioned assets/plain.css",
        zip: buildZipBuffer([
          ...validEntries,
          { name: "assets/plain.css", data: "body{}" }
        ]),
        pattern: /disallowed file path 'assets\/plain\.css'/
      },
      {
        label: "duplicate path",
        zip: buildZipBuffer([
          ...validEntries,
          { name: "assets/index-AbCd1234.js", data: "console.log(2)" }
        ]),
        pattern: /Duplicate entry path/
      }
    ]

    const dir = mkdtempSync(join(tmpdir(), "eui-zip-bad-"))
    try {
      for (const [idx, testCase] of maliciousCases.entries()) {
        const zipPath = join(dir, `bad-${idx}.zip`)
        const stagingDir = join(dir, `staging-${idx}`)
        const targetDir = join(dir, `target-${idx}`)
        writeFileSync(zipPath, testCase.zip)

        expect(() =>
          stageValidatedPreviewArtifact({
            zipPath,
            stagingDir,
            targetDistDir: targetDir,
            trustedHeadersPath: PUBLIC_HEADERS
          })
        ).toThrow(testCase.pattern)
        // Crucial R2-2 guarantee: zero files written to staging or target on rejection!
        expect(existsSync(stagingDir)).toBe(false)
        expect(existsSync(targetDir)).toBe(false)

        const cli = await runScriptCli(ARTIFACT_SCRIPT, [
          "extract",
          "--zip",
          zipPath,
          "--staging",
          stagingDir,
          "--target",
          targetDir,
          "--headers",
          PUBLIC_HEADERS
        ])
        expect({ label: testCase.label, exitCode: cli.exitCode }).toEqual({
          label: testCase.label,
          exitCode: 1
        })
        expect(existsSync(stagingDir)).toBe(false)
        expect(existsSync(targetDir)).toBe(false)
      }

      // Streaming ZIP using bit-3 data descriptors must pass (R3-2).
      const streamingZip = buildZipBuffer([
        {
          name: "index.html",
          data: "<!doctype html><html>streaming</html>",
          compress: true,
          useDataDescriptor: true
        },
        {
          name: "assets/index-AbCd1234.js",
          data: "console.log('stream')",
          compress: true,
          useDataDescriptor: true
        }
      ])
      const streamZipPath = join(dir, "stream.zip")
      const streamStaging = join(dir, "stream-staging")
      const streamTarget = join(dir, "stream-target")
      writeFileSync(streamZipPath, streamingZip)
      expect(() =>
        stageValidatedPreviewArtifact({
          zipPath: streamZipPath,
          stagingDir: streamStaging,
          targetDistDir: streamTarget,
          trustedHeadersPath: PUBLIC_HEADERS
        })
      ).not.toThrow()
      expect(readFileSync(join(streamTarget, "index.html"), "utf8")).toContain(
        "streaming"
      )

      // Contradictory local header CRC with bit 3 unset MUST fail with zero writes (R3-2).
      const badLocalCrcZip = buildZipBuffer([
        {
          name: "index.html",
          data: "<!doctype html>",
          localCrcOverride: 0xdeadbeef
        },
        { name: "assets/index-AbCd1234.js", data: "console.log(1)" }
      ])
      const badLocalZipPath = join(dir, "bad-local-crc.zip")
      const badLocalStaging = join(dir, "bad-local-staging")
      const badLocalTarget = join(dir, "bad-local-target")
      writeFileSync(badLocalZipPath, badLocalCrcZip)
      expect(() =>
        stageValidatedPreviewArtifact({
          zipPath: badLocalZipPath,
          stagingDir: badLocalStaging,
          targetDistDir: badLocalTarget,
          trustedHeadersPath: PUBLIC_HEADERS
        })
      ).toThrow(/Local\/central CRC-32 mismatch/)
      expect(existsSync(badLocalStaging)).toBe(false)
      expect(existsSync(badLocalTarget)).toBe(false)

      // On-disk statSync size check rejects an over-limit file before reading into memory (R3-2).
      const overLimitPath = join(dir, "over-limit.zip")
      writeFileSync(overLimitPath, Buffer.alloc(MAX_ARCHIVE_BYTES + 1))
      const overStaging = join(dir, "over-staging")
      const overTarget = join(dir, "over-target")
      expect(() =>
        stageValidatedPreviewArtifact({
          zipPath: overLimitPath,
          stagingDir: overStaging,
          targetDistDir: overTarget,
          trustedHeadersPath: PUBLIC_HEADERS
        })
      ).toThrow(/refused before reading into memory/)
      expect(existsSync(overStaging)).toBe(false)
      expect(existsSync(overTarget)).toBe(false)

      // Bounded streaming downloader enforces transfer cap and strips Authorization on 302 redirect (R3-2).
      let blobSawAuth = false
      const validSmallZip = buildZipBuffer([
        { name: "index.html", data: "<!doctype html>" },
        { name: "assets/index-AbCd1234.js", data: "console.log('ok')" }
      ])
      await withTempServer(
        (req) => {
          const url = new URL(req.url)
          if (url.pathname === "/api/ok") {
            return new Response(null, {
              status: 302,
              headers: { location: "/blob/ok.zip" }
            })
          }
          if (url.pathname === "/blob/ok.zip") {
            blobSawAuth = req.headers.has("authorization")
            return new Response(new Uint8Array(validSmallZip), { status: 200 })
          }
          if (url.pathname === "/api/oversize-stream") {
            // Chunked stream without Content-Length exceeding MAX_ARCHIVE_BYTES by 1 byte.
            const chunk = new Uint8Array(1024 * 1024)
            let sent = 0
            const total = MAX_ARCHIVE_BYTES + 1
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (sent >= total) {
                  controller.close()
                  return
                }
                const remaining = total - sent
                const slice =
                  remaining >= chunk.length
                    ? chunk
                    : chunk.subarray(0, remaining)
                sent += slice.length
                controller.enqueue(slice)
              }
            })
            return new Response(stream, { status: 200 })
          }
          return new Response("not found", { status: 404 })
        },
        async (baseUrl) => {
          const okDest = join(dir, "downloaded-ok.zip")
          const dl = await downloadBoundedArtifact({
            url: `${baseUrl}/api/ok`,
            destPath: okDest,
            token: "secret-gh-token"
          })
          expect(dl.bytesWritten).toBe(validSmallZip.length)
          expect(blobSawAuth).toBe(false)

          const oversizeDest = join(dir, "downloaded-oversize.zip")
          let oversizeErr: unknown = null
          try {
            await downloadBoundedArtifact({
              url: `${baseUrl}/api/oversize-stream`,
              destPath: oversizeDest,
              token: "secret-gh-token"
            })
          } catch (error) {
            oversizeErr = error
          }
          expect(oversizeErr).toBeInstanceOf(Error)
          expect(String(oversizeErr)).toMatch(/exceeded maximum allowed/)
          expect(existsSync(oversizeDest)).toBe(false)
        }
      )

      // Size-limit enforcement (in-memory check before any disk write).
      const bigZip = buildZipBuffer([
        { name: "index.html", data: "x".repeat(2048), compress: true },
        { name: "assets/index-AbCd1234.js", data: "y", compress: true }
      ])
      expect(() =>
        validateAndExtractZipBuffer(bigZip, { maxEntryBytes: 1024 })
      ).toThrow(/limit/)
      expect(() =>
        validateAndExtractZipBuffer(bigZip, { maxEntries: 1 })
      ).toThrow(/exceeding limit/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("reconciliation, root-first state listing, reopen-race safety, and workflow_run resolution (R2-1, R2-3, R2-4, N1, N4)", () => {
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

  it("handles missing-store, empty freshly-bootstrapped store (absent-stack), path-does-not-exist race, populated stages, and auth errors separately (R2-3)", async () => {
    // 1. Store not bootstrapped yet -> clean missing-store no-op (never runs stack list).
    const calls1: Array<ReadonlyArray<string>> = []
    const resMissing = await listRecordedPreviewStages({
      storeWorkerName: PREVIEW_STATE_STORE_WORKER_NAME,
      runCommand: async (args) => {
        calls1.push(args)
        return {
          exitCode: 1,
          stdout: "",
          stderr: `StateStoreError: Cloudflare State Store '${PREVIEW_STATE_STORE_WORKER_NAME}' not found. Run 'alchemy state bootstrap --backend cloudflare --name ${PREVIEW_STATE_STORE_WORKER_NAME} --profile <your-ci-profile>' first, or pass --yes.`
        }
      }
    })
    expect(resMissing).toEqual({ status: "missing-store", stages: [] })
    expect(calls1.length).toBe(1)

    // 2. Freshly bootstrapped empty store with zero previews -> root list exits 0 with empty stdout -> clean absent-stack no-op!
    const calls2: Array<ReadonlyArray<string>> = []
    const resEmpty = await listRecordedPreviewStages({
      storeWorkerName: PREVIEW_STATE_STORE_WORKER_NAME,
      runCommand: async (args) => {
        calls2.push(args)
        return { exitCode: 0, stdout: "", stderr: "" }
      }
    })
    expect(resEmpty).toEqual({ status: "absent-stack", stages: [] })
    expect(calls2.length).toBe(1)

    // 3. Stack disappears between root list and stack list -> exact beta.88 'error: EffectUiExtraPlayground: path does not exist' -> clean absent-stack no-op!
    let step = 0
    const resRace = await listRecordedPreviewStages({
      storeWorkerName: PREVIEW_STATE_STORE_WORKER_NAME,
      runCommand: async () => {
        step++
        return step === 1
          ? { exitCode: 0, stdout: "EffectUiExtraPlayground/\n", stderr: "" }
          : {
              exitCode: 1,
              stdout: "",
              stderr: "error: EffectUiExtraPlayground: path does not exist\n"
            }
      }
    })
    expect(resRace).toEqual({ status: "absent-stack", stages: [] })

    // 4. Populated preview store -> lists and parses pr-<number> stages cleanly.
    let step4 = 0
    const resPopulated = await listRecordedPreviewStages({
      storeWorkerName: PREVIEW_STATE_STORE_WORKER_NAME,
      runCommand: async () => {
        step4++
        return step4 === 1
          ? { exitCode: 0, stdout: "EffectUiExtraPlayground/\n", stderr: "" }
          : {
              exitCode: 0,
              stdout:
                "EffectUiExtraPlayground/pr-50/\nEffectUiExtraPlayground/pr-12/\n",
              stderr: ""
            }
      }
    })
    expect(resPopulated).toEqual({
      status: "stack-present",
      stages: [
        { stage: "pr-12", prNumber: 12 },
        { stage: "pr-50", prNumber: 50 }
      ]
    })

    // 5. Auth/permission error MUST fail loudly (status: "error"), never silently skip!
    const resAuthErr = await listRecordedPreviewStages({
      storeWorkerName: PREVIEW_STATE_STORE_WORKER_NAME,
      runCommand: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "Unauthorized: HTTP 401 Invalid API Token"
      })
    })
    expect(resAuthErr.status).toBe("error")
  })

  it("strictly separates HTTP 401/403/500 from genuine HTTP 404 and prevents reopen-race deletion during sweep (R2-4, N4)", async () => {
    expect(
      classifyGitHubPrResponse({
        statusCode: 404,
        body: '{"message":"Not Found"}'
      })
    ).toEqual({
      ok: true,
      status: "not_found",
      closedAt: null,
      headSha: "",
      headRepoFullName: ""
    })

    for (const errStatus of [401, 403, 429, 500] as const) {
      const classified = classifyGitHubPrResponse({
        statusCode: errStatus,
        body: '{"message":"Resource not accessible by integration"}'
      })
      expect(classified.ok).toBe(false)
      if (!classified.ok) {
        expect(classified.httpStatus).toBe(errStatus)
      }
    }

    // Loopback test for fetchLivePrState + reopen race replay (R2-4).
    let pr50State: "closed" | "open" = "closed"
    await withTempServer(
      (req) => {
        const url = new URL(req.url)
        if (url.pathname === "/repos/MaxFabian25/effect-ui-extra/pulls/50") {
          return new Response(
            JSON.stringify({
              state: pr50State,
              head: {
                sha: "deadbeef",
                repo: { full_name: "MaxFabian25/effect-ui-extra" }
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.pathname === "/repos/MaxFabian25/effect-ui-extra/pulls/999") {
          return new Response(JSON.stringify({ message: "Forbidden" }), {
            status: 403,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({ message: "Not Found" }), {
          status: 404,
          headers: { "content-type": "application/json" }
        })
      },
      async (apiBaseUrl) => {
        // Step A (discovery): PR #50 looks closed, so discovery schedules matrix item 50.
        const discovered = await fetchLivePrState({
          repo: "MaxFabian25/effect-ui-extra",
          prNumber: 50,
          token: "test-token",
          apiBaseUrl
        })
        expect(discovered.ok && discovered.status).toBe("closed")

        // Step B (interleaving while sweep waits for playground-pr-50 lock): PR #50 reopens and deploys!
        pr50State = "open"

        // Step C (sweep-preview-stage acquires playground-pr-50 lock and re-queries live state):
        const insideLock = await fetchLivePrState({
          repo: "MaxFabian25/effect-ui-extra",
          prNumber: 50,
          token: "test-token",
          apiBaseUrl
        })
        expect(insideLock.ok).toBe(true)
        if (insideLock.ok) {
          const decision = decidePreviewDestroy({
            isSameRepo:
              insideLock.headRepoFullName === "MaxFabian25/effect-ui-extra",
            prState: insideLock.status,
            stageExistsInState: true
          })
          expect(decision.action).toBe("skip-open")
        }

        // Step D: HTTP 403 permission error fails loudly instead of destroying!
        const forbidden = await fetchLivePrState({
          repo: "MaxFabian25/effect-ui-extra",
          prNumber: 999,
          token: "test-token",
          apiBaseUrl
        })
        expect(forbidden.ok).toBe(false)
      }
    )
  })

  it("binds allowed upstream workflow path, requires exactly one associated PR without fallback guessing, and enforces artifact size_in_bytes cap (R3-1, R3-2)", () => {
    const repo = "MaxFabian25/effect-ui-extra"
    const ok = resolveWorkflowRunPreview({
      repository: repo,
      run: {
        id: 777,
        path: PREVIEW_BUILD_WORKFLOW_PATH,
        event: "pull_request",
        conclusion: "success",
        head_sha: "abc123",
        head_branch: "feat/demo",
        head_repository: { full_name: repo },
        pull_requests: [{ number: 50 }]
      },
      pulls: [
        {
          number: 50,
          state: "open",
          head: {
            sha: "abc123",
            ref: "feat/demo",
            repo: { full_name: repo }
          }
        }
      ],
      artifacts: [
        {
          id: 888,
          name: PREVIEW_ARTIFACT_NAME,
          expired: false,
          size_in_bytes: 250_000
        }
      ]
    })
    expect(ok).toEqual({
      shouldProceed: true,
      intent: "deploy",
      prNumber: 50,
      headSha: "abc123",
      artifactId: 888,
      artifactSizeBytes: 250_000,
      reason:
        "Resolved trusted same-repo PR #50 (sha=abc123, artifact=888, size=250000)."
    })

    // Closed same-repo PR resolves to intent: "destroy" with zero artifacts and regardless of head SHA.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 785,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "closed-run-sha",
          head_branch: "feat/closed-demo",
          head_repository: { full_name: repo },
          pull_requests: [{ number: 52 }]
        },
        pulls: [
          {
            number: 52,
            state: "closed",
            head: {
              sha: "different-sha",
              ref: "feat/closed-demo",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: []
      })
    ).toEqual({
      shouldProceed: true,
      intent: "destroy",
      prNumber: 52,
      headSha: "closed-run-sha",
      artifactId: "",
      reason: "Resolved closed same-repo PR #52 for immediate preview teardown."
    })

    // Closed fork PR MUST still be rejected.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 786,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "closed-fork-sha",
          head_branch: "feat/fork",
          head_repository: { full_name: "attacker/effect-ui-extra" },
          pull_requests: [{ number: 53 }]
        },
        pulls: [
          {
            number: 53,
            state: "closed",
            head: {
              sha: "closed-fork-sha",
              ref: "feat/fork",
              repo: { full_name: "attacker/effect-ui-extra" }
            }
          }
        ],
        artifacts: []
      }).shouldProceed
    ).toBe(false)

    // R3-1: run associated with #42 whose head moved MUST skip (never route to #2 sharing old SHA!).
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 780,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "old-sha",
          head_branch: "feat/shared",
          head_repository: { full_name: repo },
          pull_requests: [{ number: 42 }]
        },
        pulls: [
          {
            number: 2,
            state: "open",
            head: {
              sha: "old-sha",
              ref: "feat/shared",
              repo: { full_name: repo }
            }
          },
          {
            number: 42,
            state: "open",
            head: {
              sha: "new-sha",
              ref: "feat/shared",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: [
          {
            id: 891,
            name: PREVIEW_ARTIFACT_NAME,
            expired: false,
            size_in_bytes: 1000
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // R3-1: pull_requests: [] with two same-head PRs MUST skip instead of guessing.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 781,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "same-sha",
          head_branch: "feat/shared",
          head_repository: { full_name: repo },
          pull_requests: []
        },
        pulls: [
          {
            number: 2,
            state: "open",
            head: {
              sha: "same-sha",
              ref: "feat/shared",
              repo: { full_name: repo }
            }
          },
          {
            number: 3,
            state: "open",
            head: {
              sha: "same-sha",
              ref: "feat/shared",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: [
          {
            id: 892,
            name: PREVIEW_ARTIFACT_NAME,
            expired: false,
            size_in_bytes: 1000
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // R3-1: unexpected upstream workflow path MUST be rejected.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 782,
          path: ".github/workflows/other.yml",
          event: "pull_request",
          conclusion: "success",
          head_sha: "abc123",
          head_branch: "feat/demo",
          head_repository: { full_name: repo },
          pull_requests: [{ number: 50 }]
        },
        pulls: [
          {
            number: 50,
            state: "open",
            head: {
              sha: "abc123",
              ref: "feat/demo",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: [
          {
            id: 893,
            name: PREVIEW_ARTIFACT_NAME,
            expired: false,
            size_in_bytes: 1000
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // R3-2: over-limit artifact metadata (10 MiB + 1 byte) MUST be rejected before download.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 783,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "abc123",
          head_branch: "feat/demo",
          head_repository: { full_name: repo },
          pull_requests: [{ number: 50 }]
        },
        pulls: [
          {
            number: 50,
            state: "open",
            head: {
              sha: "abc123",
              ref: "feat/demo",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: [
          {
            id: 894,
            name: PREVIEW_ARTIFACT_NAME,
            expired: false,
            size_in_bytes: MAX_ARCHIVE_BYTES + 1
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // Fork head repository must be rejected.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 778,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "abc123",
          head_branch: "feat/demo",
          head_repository: { full_name: "attacker/effect-ui-extra" },
          pull_requests: [{ number: 51 }]
        },
        pulls: [],
        artifacts: [
          {
            id: 889,
            name: PREVIEW_ARTIFACT_NAME,
            expired: false,
            size_in_bytes: 1000
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // Expired artifact must not proceed.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 779,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "abc123",
          head_branch: "feat/demo",
          head_repository: { full_name: repo },
          pull_requests: [{ number: 50 }]
        },
        pulls: [
          {
            number: 50,
            state: "open",
            head: {
              sha: "abc123",
              ref: "feat/demo",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: [
          {
            id: 890,
            name: PREVIEW_ARTIFACT_NAME,
            expired: true,
            size_in_bytes: 1000
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // Closed PR on real GitHub REST API clears workflow_run.pull_requests to []:
    // unique closed same-repo PR matching run.head_sha resolves to intent: "destroy" with zero artifacts.
    const closedFromCommit = resolveWorkflowRunPreview({
      repository: repo,
      run: {
        id: 784,
        path: PREVIEW_BUILD_WORKFLOW_PATH,
        event: "pull_request",
        conclusion: "success",
        head_sha: "closed-sha-52",
        head_branch: "fix/35-workflow-run-teardown-and-retry",
        head_repository: { full_name: repo },
        pull_requests: []
      },
      pulls: [
        {
          number: 52,
          state: "closed",
          head: {
            sha: "closed-sha-52",
            ref: "fix/35-workflow-run-teardown-and-retry",
            repo: { full_name: repo }
          }
        }
      ],
      artifacts: []
    })
    expect(closedFromCommit.shouldProceed).toBe(true)
    if (closedFromCommit.shouldProceed) {
      expect(closedFromCommit.intent).toBe("destroy")
      expect(closedFromCommit.prNumber).toBe(52)
      expect(closedFromCommit.artifactId).toBe("")
    }

    // pull_requests: [] MUST NEVER deploy an open PR (even if unique by head_sha).
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 785,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "open-only-sha",
          head_branch: "feat/open",
          head_repository: { full_name: repo },
          pull_requests: []
        },
        pulls: [
          {
            number: 53,
            state: "open",
            head: {
              sha: "open-only-sha",
              ref: "feat/open",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: [
          {
            id: 895,
            name: PREVIEW_ARTIFACT_NAME,
            expired: false,
            size_in_bytes: 1000
          }
        ]
      }).shouldProceed
    ).toBe(false)

    // pull_requests: [] with two matching closed PRs MUST skip instead of guessing.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 786,
          path: PREVIEW_BUILD_WORKFLOW_PATH,
          event: "pull_request",
          conclusion: "success",
          head_sha: "dup-closed-sha",
          head_branch: "feat/dup",
          head_repository: { full_name: repo },
          pull_requests: []
        },
        pulls: [
          {
            number: 54,
            state: "closed",
            head: {
              sha: "dup-closed-sha",
              ref: "feat/dup",
              repo: { full_name: repo }
            }
          },
          {
            number: 55,
            state: "closed",
            head: {
              sha: "dup-closed-sha",
              ref: "feat/dup",
              repo: { full_name: repo }
            }
          }
        ],
        artifacts: []
      }).shouldProceed
    ).toBe(false)
  })

  it("bounds sweep discovery to 250 sorted candidates and enforces the 15-minute closed_at grace window on scheduled runs (R3-3)", () => {
    const nowMs = Date.parse("2026-12-08T16:00:00Z")
    const twentyMinAgo = new Date(nowMs - 20 * 60_000).toISOString()
    const fiveMinAgo = new Date(nowMs - 5 * 60_000).toISOString()

    // 257 closed PRs (unsorted) -> emits exactly 250 ascending candidates.
    const manyStages = Array.from({ length: 257 }, (_, i) => ({
      stage: `pr-${300 - i}`,
      prNumber: 300 - i
    }))
    const manyLookups = new Map(
      manyStages.map((s) => [
        s.prNumber,
        { status: "closed" as const, closedAt: twentyMinAgo }
      ])
    )
    const batch = selectSweepCandidates({
      stages: manyStages,
      lookups: manyLookups,
      minClosedAgeMinutes: 15,
      nowMs
    })
    expect(batch.candidates.length).toBe(MAX_SWEEP_BATCH_SIZE)
    expect(batch.totalEligible).toBe(257)
    expect(batch.truncated).toBe(true)
    expect(batch.candidates[0]).toBe(44)
    expect(batch.candidates.at(-1)).toBe(293)

    // Grace window skips a PR closed 5 minutes ago on scheduled sweeps, while including a PR closed 20 minutes ago.
    const graceStages = [
      { stage: "pr-10", prNumber: 10 },
      { stage: "pr-11", prNumber: 11 },
      { stage: "pr-12", prNumber: 12 }
    ]
    const graceLookups = new Map([
      [10, { status: "closed" as const, closedAt: fiveMinAgo }],
      [11, { status: "closed" as const, closedAt: twentyMinAgo }],
      [12, { status: "open" as const, closedAt: null }]
    ])
    const scheduled = selectSweepCandidates({
      stages: graceStages,
      lookups: graceLookups,
      minClosedAgeMinutes: 15,
      nowMs
    })
    expect(scheduled.candidates).toEqual([11])
    expect(scheduled.skippedGraceCount).toBe(1)

    const manual = selectSweepCandidates({
      stages: graceStages,
      lookups: graceLookups,
      minClosedAgeMinutes: 0,
      nowMs
    })
    expect(manual.candidates).toEqual([10, 11])
    expect(manual.skippedGraceCount).toBe(0)
  })

  it("reconciles PR close during build, stale commits, repeat closes, forks, orphan lists, and bot-only comments", async () => {
    expect(
      decidePreviewDeploy({
        isSameRepo: true,
        prState: "closed",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-1"
      }).action
    ).toBe("destroy")
    expect(
      decidePreviewDeploy({
        isSameRepo: true,
        prState: "open",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-2"
      }).action
    ).toBe("skip-stale")
    expect(
      decidePreviewDeploy({
        isSameRepo: true,
        prState: "open",
        builtHeadSha: "sha-1",
        liveHeadSha: "sha-1",
        intent: "destroy"
      }).action
    ).toBe("skip-reopened")
    const reopenedCli = await runScriptCli(RECONCILE_SCRIPT, [
      "preview-deploy",
      "--same-repo",
      "true",
      "--pr-state",
      "open",
      "--built-head-sha",
      "sha-1",
      "--live-head-sha",
      "sha-1",
      "--intent",
      "destroy"
    ])
    expect(reopenedCli.exitCode).toBe(0)
    // oxlint-disable-next-line anti-slop/require-excess-property-error -- preview-deploy decision JSON also includes reason
    const reopenedParsed = Schema.decodeUnknownSync(
      Schema.Struct({ action: Schema.String })
    )(JSON.parse(reopenedCli.stdout))
    expect(reopenedParsed.action).toBe("skip-reopened")
    expect(
      decidePreviewDestroy({
        isSameRepo: true,
        prState: "closed",
        stageExistsInState: false
      }).action
    ).toBe("skip-absent")

    const stages = parsePreviewStagesFromStateList(
      "EffectUiExtraPlayground/prod/\nEffectUiExtraPlayground/pr-50/\nEffectUiExtraPlayground/pr-12/\n"
    )
    expect(
      selectOrphanPreviewStages(
        stages,
        new Map([
          [12, "closed"],
          [50, "open"]
        ])
      )
    ).toEqual([{ stage: "pr-12", prNumber: 12 }])

    const missingMsg = `StateStoreError: Cloudflare State Store '${PREVIEW_STATE_STORE_WORKER_NAME}' not found. Run 'alchemy state bootstrap --backend cloudflare --name ${PREVIEW_STATE_STORE_WORKER_NAME}' first.`
    expect(
      isStateStoreMissingError(missingMsg, PREVIEW_STATE_STORE_WORKER_NAME)
    ).toBe(true)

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
    const cli = await runScriptCli(RECONCILE_SCRIPT, ["find-comment"], {
      stdinText: JSON.stringify(comments)
    })
    expect(cli.exitCode).toBe(0)
    expect(cli.stdout.trim()).toBe("202")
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
      expect(readFileSync(DIST_HEADERS, "utf8")).toBe(publicHeaders)
    }
  })

  it("uses distinct remote Cloudflare state stores per environment, disables workersDev on prod, and never uses localState (B1, N2)", () => {
    expect(STACK_NAME).toBe("EffectUiExtraPlayground")
    expect(PRODUCTION_STAGE).toBe("prod")
    expect(PRODUCTION_WORKER_NAME).toBe("effect-ui-extra-playground")
    expect(PRODUCTION_DOMAIN).toBe("effect-ui-extra.maximilianfabian.dev")
    expect(PRODUCTION_ZONE).toBe("maximilianfabian.dev")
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
  })
})

describe("two-workflow zero-trust contract (R2-1, R2-2, R2-4, N2, N4)", () => {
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
    outputs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    concurrency: Schema.optional(
      Schema.Struct({
        group: Schema.String,
        queue: Schema.optional(Schema.String),
        "cancel-in-progress": Schema.Boolean
      })
    ),
    steps: Schema.Array(Step)
  })

  // oxlint-disable-next-line anti-slop/require-excess-property-error -- workflow jobs include runs-on and timeout-minutes
  const buildWorkflow = Schema.decodeUnknownSync(
    Schema.Struct({
      name: Schema.String,
      on: Schema.Struct({
        pull_request: Schema.Struct({ types: Schema.Array(Schema.String) })
      }),
      permissions: Schema.Record(Schema.String, Schema.String),
      jobs: Schema.Struct({
        "build-preview": Job
      })
    })
  )(Bun.YAML.parse(readFileSync(BUILD_WORKFLOW_PATH, "utf8")))

  const deployYamlRaw = Bun.YAML.parse(
    readFileSync(DEPLOY_WORKFLOW_PATH, "utf8")
  )
  // oxlint-disable-next-line anti-slop/require-excess-property-error -- workflow jobs include runs-on, strategy, outputs, and timeout-minutes
  const deployWorkflow = Schema.decodeUnknownSync(
    Schema.Struct({
      name: Schema.String,
      on: Schema.Struct({
        push: Schema.optional(Schema.Unknown),
        workflow_dispatch: Schema.Struct({
          inputs: Schema.Struct({
            mode: Schema.Struct({
              type: Schema.String,
              default: Schema.String,
              options: Schema.Array(Schema.String)
            })
          })
        }),
        schedule: Schema.Array(Schema.Struct({ cron: Schema.String })),
        workflow_run: Schema.Struct({
          workflows: Schema.Array(Schema.String),
          types: Schema.Array(Schema.String)
        })
      }),
      permissions: Schema.Record(Schema.String, Schema.String),
      jobs: Schema.Struct({
        "deploy-prod": Job,
        "resolve-preview-pr": Job,
        "deploy-preview": Job,
        "discover-sweep-previews": Job,
        "sweep-preview-stage": Job
      })
    })
  )(deployYamlRaw)

  it("isolates untrusted PR builds in playground-preview-build.yml with zero secrets, handles PR close via workflow_run without pull_request_target, and passes bounded edge retry flags on both verify steps", () => {
    expect(buildWorkflow.name).toBe("Playground Preview Build")
    expect(buildWorkflow.on.pull_request.types).toEqual([
      "opened",
      "synchronize",
      "reopened",
      "closed"
    ])
    expect(buildWorkflow.jobs["build-preview"].environment).toBeUndefined()
    const buildJson = JSON.stringify(buildWorkflow)
    expect(buildJson).not.toContain("CLOUDFLARE_")
    expect(buildJson).not.toContain("secrets.")

    // Closed PRs run only the lightweight no-op signal step; all build/upload steps are gated on != 'closed'.
    const buildSteps = buildWorkflow.jobs["build-preview"].steps
    const closeSignalSteps = buildSteps.filter(
      (step) => step.if === "github.event.action == 'closed'"
    )
    expect(closeSignalSteps.length).toBe(1)
    const nonCloseSteps = buildSteps.filter(
      (step) => step.if !== "github.event.action == 'closed'"
    )
    expect(nonCloseSteps.length).toBeGreaterThan(0)
    for (const step of nonCloseSteps) {
      expect(step.if).toBe("github.event.action != 'closed'")
    }

    // Credentialed deploy workflow MUST NOT have pull_request or pull_request_target triggers or a separate destroy-preview job.
    expect(Object.hasOwn(deployWorkflow.on, "pull_request")).toBe(false)
    expect(Object.hasOwn(deployWorkflow.on, "pull_request_target")).toBe(false)
    expect(Object.hasOwn(deployWorkflow.jobs, "destroy-preview")).toBe(false)
    expect(deployWorkflow.on.push).toBeUndefined()
    expect(deployWorkflow.on.workflow_run.workflows).toEqual([
      "CI",
      "Playground Preview Build"
    ])
    expect(deployWorkflow.on.workflow_run.types).toEqual(["completed"])
    expect(deployWorkflow.jobs["resolve-preview-pr"].outputs?.intent).toBe(
      "${{ steps.resolve.outputs.intent }}"
    )

    // Pin all actions across both workflows by 40-char SHA and enforce persist-credentials: false.
    const allJobs = {
      ...buildWorkflow.jobs,
      ...deployWorkflow.jobs
    }
    for (const [jobName, job] of Object.entries(allJobs)) {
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

    // Trusted deploy/sweep jobs MUST check out refs/heads/main, never call actions/download-artifact,
    // use bounded preview-artifact download, pass --intent to preview-deploy, and pass bounded edge retry flags.
    const deployJson = JSON.stringify(deployWorkflow)
    expect(deployJson).not.toContain("actions/download-artifact")
    expect(deployJson).toContain("preview-artifact.ts download")
    expect(deployJson).not.toContain("--slurp --jq")
    expect(deployJson).toContain("gh api --paginate --slurp")
    expect(deployJson).toContain("reconcile-preview.ts discover-sweep")
    const reconcileStep = deployWorkflow.jobs["deploy-preview"].steps.find(
      (s) => s.id === "reconcile"
    )
    expect(reconcileStep?.run).toContain('--intent "$INTENT"')

    const prodVerifyStep = deployWorkflow.jobs["deploy-prod"].steps.find(
      (s) => s.name === "Verify deployed production playground"
    )
    expect(prodVerifyStep?.run).toContain(
      "--retry-timeout-ms 45000 --retry-interval-ms 3000"
    )
    const previewVerifyStep = deployWorkflow.jobs["deploy-preview"].steps.find(
      (s) => s.name === "Verify deployed PR preview"
    )
    expect(previewVerifyStep?.run).toContain(
      "--retry-timeout-ms 45000 --retry-interval-ms 3000"
    )

    for (const jobName of [
      "resolve-preview-pr",
      "deploy-preview",
      "discover-sweep-previews",
      "sweep-preview-stage"
    ] as const) {
      const checkout = deployWorkflow.jobs[jobName].steps.find((s) =>
        s.uses?.startsWith("actions/checkout@")
      )
      expect({ jobName, ref: checkout?.with?.["ref"] }).toEqual({
        jobName,
        ref: "refs/heads/main"
      })
    }

    // Separate production vs preview Environments; resolve-preview-pr carries zero secrets.
    expect(deployWorkflow.jobs["deploy-prod"].environment).toBe("production")
    expect(
      deployWorkflow.jobs["resolve-preview-pr"].environment
    ).toBeUndefined()
    expect(
      JSON.stringify(deployWorkflow.jobs["resolve-preview-pr"])
    ).not.toContain("CLOUDFLARE_")
    expect(deployWorkflow.jobs["deploy-preview"].environment).toBe("preview")
    expect(deployWorkflow.jobs["discover-sweep-previews"].environment).toBe(
      "preview"
    )
    expect(deployWorkflow.jobs["sweep-preview-stage"].environment).toBe(
      "preview"
    )

    // Explicit pull-requests: read on sweep jobs (R2-4, N4).
    expect(
      deployWorkflow.jobs["discover-sweep-previews"].permissions[
        "pull-requests"
      ]
    ).toBe("read")
    expect(
      deployWorkflow.jobs["sweep-preview-stage"].permissions["pull-requests"]
    ).toBe("read")

    // deploy-preview AND sweep-preview-stage both serialize on playground-pr-<number> (R2-4).
    expect(deployWorkflow.jobs["deploy-preview"].concurrency?.group).toBe(
      "playground-pr-${{ needs.resolve-preview-pr.outputs.pr_number }}"
    )
    expect(deployWorkflow.jobs["sweep-preview-stage"].concurrency?.group).toBe(
      "playground-pr-${{ matrix.pr_number }}"
    )
    for (const jobName of [
      "deploy-prod",
      "deploy-preview",
      "discover-sweep-previews",
      "sweep-preview-stage"
    ] as const) {
      expect(
        deployWorkflow.jobs[jobName].concurrency?.["cancel-in-progress"]
      ).toBe(false)
      expect(deployWorkflow.jobs[jobName].concurrency?.queue).toBe("max")
    }

    // deploy-prod runs live git rev-parse HEAD check AFTER build and immediately BEFORE deploy (N2).
    const prodSteps = deployWorkflow.jobs["deploy-prod"].steps
    const buildIdx = prodSteps.findIndex((s) => s.run === "bun run build")
    const guardIdx = prodSteps.findIndex((s) => s.id === "guard")
    const applyIdx = prodSteps.findIndex((s) =>
      s.run?.includes("alchemy deploy --stage prod")
    )
    expect(buildIdx).toBeGreaterThanOrEqual(0)
    expect(guardIdx).toBeGreaterThan(buildIdx)
    expect(applyIdx).toBeGreaterThan(guardIdx)
    expect(prodSteps[guardIdx]?.run).toContain("git rev-parse HEAD")
    expect(prodSteps[0]?.run).toContain("git/ref/heads/tested")
    expect(prodSteps[1]?.with?.["ref"]).toBe("${{ github.sha }}")
    expect(prodSteps[applyIdx - 1]?.uses).toMatch(
      /^MaxFabian25\/effect-config\/\.github\/actions\/require-tested@[0-9a-f]{40}$/
    )
    expect(prodSteps[applyIdx - 1]?.if).toBe(prodSteps[applyIdx]?.if)
  })

  it("replays exact job if-guards across main, branch/tag dispatches, workflow_run, pull_request close, forks, and flag off (R2-1, B2)", () => {
    interface EventCtx {
      readonly ref: string
      readonly eventName:
        | "push"
        | "workflow_dispatch"
        | "pull_request"
        | "workflow_run"
        | "schedule"
      readonly action?: string
      readonly inputMode?: string
      readonly headRepo?: string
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
        "github.event.action": ctx.action ?? "",
        "github.event.pull_request.head.repo.full_name": ctx.headRepo ?? "",
        "github.event.workflow_run.event": ctx.wfRunEvent ?? "",
        "github.event.workflow_run.conclusion": ctx.wfRunConclusion ?? "",
        "github.event.workflow_run.path": ctx.wfRunPath ?? "",
        "github.event.workflow_run.head_branch": ctx.wfRunHeadBranch ?? "",
        "github.event.workflow_run.head_sha": ctx.wfRunHeadSha ?? "",
        "github.event.workflow_run.head_repository.full_name":
          ctx.wfRunHeadRepo ?? "",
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
    const production = deployWorkflow.jobs["deploy-prod"].if
    expect(evalJobIf(production, ci)).toBe(true)
    expect(
      evalJobIf(production, {
        ...ci,
        eventName: "workflow_dispatch",
        inputMode: "deploy-prod"
      })
    ).toBe(true)
    for (const change of [
      { eventName: "push" },
      { eventName: "workflow_dispatch", inputMode: "sweep-previews" },
      { wfRunEvent: "pull_request" },
      { wfRunEvent: "workflow_dispatch" },
      { wfRunConclusion: "failure" },
      { wfRunConclusion: "cancelled" },
      { wfRunHeadRepo: "other/fork" },
      { wfRunPath: PREVIEW_BUILD_WORKFLOW_PATH },
      { wfRunHeadBranch: "other" },
      { wfRunHeadSha: "old-sha" },
      { deployEnabled: "false" }
    ] as const) {
      expect(
        evalJobIf(production, { ...ci, ...change }),
        JSON.stringify(change)
      ).toBe(false)
    }
    expect(
      evalJobIf(deployWorkflow.jobs["resolve-preview-pr"].if, {
        ...ci,
        wfRunEvent: "pull_request"
      })
    ).toBe(false)

    // Non-main workflow_dispatch MUST NOT trigger deploy-prod or discover-sweep-previews (B2).
    for (const badRef of ["refs/heads/feat/foo", "refs/tags/v0.7.0"] as const) {
      for (const mode of ["deploy-prod", "sweep-previews"] as const) {
        const ctx: EventCtx = {
          ref: badRef,
          eventName: "workflow_dispatch",
          inputMode: mode,
          repo,
          deployEnabled: "true"
        }
        expect(evalJobIf(deployWorkflow.jobs["deploy-prod"].if, ctx)).toBe(
          false
        )
        expect(
          evalJobIf(deployWorkflow.jobs["discover-sweep-previews"].if, ctx)
        ).toBe(false)
      }
    }

    // Fork workflow_run and fork pull_request close are both rejected (R2-1).
    expect(
      evalJobIf(deployWorkflow.jobs["resolve-preview-pr"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_run",
        wfRunEvent: "pull_request",
        wfRunPath: PREVIEW_BUILD_WORKFLOW_PATH,
        wfRunConclusion: "success",
        wfRunHeadRepo: "attacker/effect-ui-extra",
        repo,
        deployEnabled: "true"
      })
    ).toBe(false)
    expect(
      evalJobIf(buildWorkflow.jobs["build-preview"].if, {
        ref: "refs/pull/99/merge",
        eventName: "pull_request",
        action: "closed",
        headRepo: "attacker/effect-ui-extra",
        repo,
        deployEnabled: "true"
      })
    ).toBe(false)

    // Same-repo workflow_run (success) on main and same-repo pull_request (closed) match cleanly.
    expect(
      evalJobIf(deployWorkflow.jobs["resolve-preview-pr"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_run",
        wfRunEvent: "pull_request",
        wfRunPath: PREVIEW_BUILD_WORKFLOW_PATH,
        wfRunConclusion: "success",
        wfRunHeadRepo: repo,
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)
    expect(
      evalJobIf(buildWorkflow.jobs["build-preview"].if, {
        ref: "refs/pull/52/merge",
        eventName: "pull_request",
        action: "closed",
        headRepo: repo,
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)
  })

  it("links the production playground URL in README.md", () => {
    const readme = readFileSync(resolve(REPO_ROOT, "README.md"), "utf8")
    expect(readme).toContain(`https://${PRODUCTION_DOMAIN}`)
  })
})
