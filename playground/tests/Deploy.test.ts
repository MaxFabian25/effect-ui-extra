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
import { HtmlServer } from "effect/ui/html"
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
import {
  checkDeployedPlayground,
  DEFAULT_DEPLOY_MARKERS,
  extractAssetPath,
  hasImmutableAssetCacheControl,
  isTransientPropagationStatus,
  parseArgs as parseCheckDeployArgs,
  parseMediaType,
  validateImmutableAssetCacheControl
} from "../scripts/check-deploy.ts"
import { App } from "../src/App.ts"
import { DEFAULT_SPEC } from "../src/theme.ts"

const PLAYGROUND_ROOT = resolve(import.meta.dirname, "..")
const REPO_ROOT = resolve(PLAYGROUND_ROOT, "..")
const DIST_DIR = resolve(PLAYGROUND_ROOT, "dist")
const DIST_HTML = resolve(DIST_DIR, "index.html")
const DIST_HEADERS = resolve(DIST_DIR, "_headers")
const PUBLIC_HEADERS = resolve(PLAYGROUND_ROOT, "public/_headers")
const CHECK_SCRIPT = resolve(PLAYGROUND_ROOT, "scripts/check-deploy.ts")
const DEPLOY_WORKFLOW_PATH = resolve(
  REPO_ROOT,
  ".github/workflows/playground-deploy.yml"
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

  it("retries only transient propagation errors when --retry-timeout-ms is set and fails fast on deterministic faults or default timeout=0", async () => {
    for (const transient of [404, 502, 503, 520, 522, 525, 530] as const) {
      expect(isTransientPropagationStatus(transient)).toBe(true)
    }
    for (const deterministic of [200, 301, 302, 403, 500] as const) {
      expect(isTransientPropagationStatus(deterministic)).toBe(false)
    }

    expect(parseCheckDeployArgs(["https://example.com"])).toMatchObject({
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
      requireAsset: true,
      retryTimeoutMs: 45_000,
      retryIntervalMs: 3_000
    })
    expect(() =>
      parseCheckDeployArgs(["--retry-interval-ms", "0", "https://example.com"])
    ).toThrow(/positive integer/)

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
      `bun scripts/check-deploy.ts --require-asset --retry-timeout-ms 45000 --retry-interval-ms 3000 "https://${PRODUCTION_DOMAIN}"`
    )
  })

  // Runs a step's own shell text the way GitHub does, with gh and git replaced.
  const runStep = async (
    script: string,
    github: { readonly ref?: string; readonly main?: string }
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "eui-deploy-step-"))
    try {
      const output = join(dir, "output")
      writeFileSync(output, "")
      for (const [name, text] of [
        ["git", "sha-built"],
        ["gh", github.main ?? "sha-built"]
      ] as const) {
        writeFileSync(join(dir, name), `#!/bin/sh\necho "${text}"\n`, {
          mode: 0o755
        })
      }
      const proc = Bun.spawn(["bash", "-e", "-c", script], {
        env: {
          PATH: `${dir}:${process.env["PATH"]}`,
          GITHUB_OUTPUT: output,
          GITHUB_REF: github.ref ?? "refs/heads/main",
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_SHA: "sha-built",
          GH_REPO: "owner/repo"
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
