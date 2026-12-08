import { describe, expect, it } from "bun:test"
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
  parseMediaType,
  validateImmutableAssetCacheControl
} from "../scripts/check-deploy.ts"
import {
  buildZipBuffer,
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
  parsePreviewStagesFromStateList,
  PREVIEW_ARTIFACT_NAME,
  PREVIEW_COMMENT_MARKER,
  resolveWorkflowRunPreview,
  selectOrphanPreviewStages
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

    // Unversioned or query-modified asset references must NOT match fingerprinted extractor (R2-5).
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

    // Conflicting, non-public, weak, or duplicate Cache-Control directives fail API + CLI (R2-5).
    const badCacheHeaders = [
      "public, max-age=31536000, immutable, no-store",
      "public, max-age=31536000, immutable, no-cache",
      "private, max-age=31536000, immutable",
      "max-age=31536000, immutable",
      "public, max-age=31536000, max-age=60, immutable",
      "public, max-age=31536000, immutable, s-maxage=0",
      "public, max-age=60, immutable"
    ] as const

    for (const badCache of badCacheHeaders) {
      expect(validateImmutableAssetCacheControl(badCache).ok).toBe(false)
    }

    for (const badCache of [
      "public, max-age=31536000, immutable, no-store",
      "public, max-age=31536000, max-age=60, immutable"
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

  it("resolves trusted PR identity and artifact exclusively from GitHub workflow_run API metadata (R2-1)", () => {
    const repo = "MaxFabian25/effect-ui-extra"
    const ok = resolveWorkflowRunPreview({
      repository: repo,
      run: {
        id: 777,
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
      artifacts: [{ id: 888, name: PREVIEW_ARTIFACT_NAME, expired: false }]
    })
    expect(ok).toEqual({
      shouldProceed: true,
      prNumber: 50,
      headSha: "abc123",
      artifactId: 888,
      reason: "Resolved trusted same-repo PR #50 (sha=abc123, artifact=888)."
    })

    // Fork head repository must be rejected.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 778,
          event: "pull_request",
          conclusion: "success",
          head_sha: "abc123",
          head_branch: "feat/demo",
          head_repository: { full_name: "attacker/effect-ui-extra" },
          pull_requests: [{ number: 51 }]
        },
        pulls: [],
        artifacts: [{ id: 889, name: PREVIEW_ARTIFACT_NAME, expired: false }]
      }).shouldProceed
    ).toBe(false)

    // Expired or missing artifact must not proceed.
    expect(
      resolveWorkflowRunPreview({
        repository: repo,
        run: {
          id: 779,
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
        artifacts: [{ id: 890, name: PREVIEW_ARTIFACT_NAME, expired: true }]
      }).shouldProceed
    ).toBe(false)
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
    concurrency: Schema.optional(
      Schema.Struct({
        group: Schema.String,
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
        schedule: Schema.Array(Schema.Struct({ cron: Schema.String })),
        workflow_run: Schema.Struct({
          workflows: Schema.Array(Schema.String),
          types: Schema.Array(Schema.String)
        }),
        pull_request_target: Schema.Struct({
          types: Schema.Array(Schema.String)
        })
      }),
      permissions: Schema.Record(Schema.String, Schema.String),
      jobs: Schema.Struct({
        "deploy-prod": Job,
        "resolve-preview-pr": Job,
        "deploy-preview": Job,
        "destroy-preview": Job,
        "discover-sweep-previews": Job,
        "sweep-preview-stage": Job
      })
    })
  )(deployYamlRaw)

  it("isolates untrusted PR builds in playground-preview-build.yml with zero secrets and zero pull_request trigger in playground-deploy.yml (R2-1)", () => {
    expect(buildWorkflow.name).toBe("Playground Preview Build")
    expect(buildWorkflow.jobs["build-preview"].environment).toBeUndefined()
    const buildJson = JSON.stringify(buildWorkflow)
    expect(buildJson).not.toContain("CLOUDFLARE_")
    expect(buildJson).not.toContain("secrets.")

    // Credentialed deploy workflow MUST NOT have a pull_request trigger!
    expect(Object.hasOwn(deployWorkflow.on, "pull_request")).toBe(false)
    expect(deployWorkflow.on.workflow_run.workflows).toEqual([
      "Playground Preview Build"
    ])
    expect(deployWorkflow.on.pull_request_target.types).toEqual(["closed"])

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

    // Trusted deploy/destroy/sweep jobs MUST check out refs/heads/main and never call actions/download-artifact (R2-1, R2-2).
    const deployJson = JSON.stringify(deployWorkflow)
    expect(deployJson).not.toContain("actions/download-artifact")

    for (const jobName of [
      "resolve-preview-pr",
      "deploy-preview",
      "destroy-preview",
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
    expect(deployWorkflow.jobs["destroy-preview"].environment).toBe("preview")
    expect(deployWorkflow.jobs["discover-sweep-previews"].environment).toBe(
      "preview"
    )
    expect(deployWorkflow.jobs["sweep-preview-stage"].environment).toBe(
      "preview"
    )

    // Explicit pull-requests: read on close and sweep jobs (R2-4, N4).
    expect(
      deployWorkflow.jobs["destroy-preview"].permissions["pull-requests"]
    ).toBe("read")
    expect(
      deployWorkflow.jobs["discover-sweep-previews"].permissions[
        "pull-requests"
      ]
    ).toBe("read")
    expect(
      deployWorkflow.jobs["sweep-preview-stage"].permissions["pull-requests"]
    ).toBe("read")

    // deploy-preview, destroy-preview, AND sweep-preview-stage all serialize on playground-pr-<number> (R2-4).
    expect(deployWorkflow.jobs["deploy-preview"].concurrency?.group).toBe(
      "playground-pr-${{ needs.resolve-preview-pr.outputs.pr_number }}"
    )
    expect(deployWorkflow.jobs["destroy-preview"].concurrency?.group).toBe(
      "playground-pr-${{ github.event.pull_request.number }}"
    )
    expect(deployWorkflow.jobs["sweep-preview-stage"].concurrency?.group).toBe(
      "playground-pr-${{ matrix.pr_number }}"
    )
    for (const jobName of [
      "deploy-prod",
      "deploy-preview",
      "destroy-preview",
      "discover-sweep-previews",
      "sweep-preview-stage"
    ] as const) {
      expect(
        deployWorkflow.jobs[jobName].concurrency?.["cancel-in-progress"]
      ).toBe(false)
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
  })

  it("replays exact job if-guards across main, branch/tag dispatches, workflow_run, pull_request_target, forks, and flag off (R2-1, B2)", () => {
    interface EventCtx {
      readonly ref: string
      readonly eventName:
        | "push"
        | "workflow_dispatch"
        | "pull_request"
        | "pull_request_target"
        | "workflow_run"
        | "schedule"
      readonly action?: string
      readonly inputMode?: string
      readonly headRepo?: string
      readonly wfRunEvent?: string
      readonly wfRunConclusion?: string
      readonly wfRunHeadRepo?: string
      readonly repo: string
      readonly deployEnabled: string
    }

    const evalJobIf = (expr: string, ctx: EventCtx): boolean => {
      const lookup: Readonly<Record<string, string>> = {
        "github.ref": ctx.ref,
        "github.event_name": ctx.eventName,
        "github.event.action": ctx.action ?? "",
        "github.event.pull_request.head.repo.full_name": ctx.headRepo ?? "",
        "github.event.workflow_run.event": ctx.wfRunEvent ?? "",
        "github.event.workflow_run.conclusion": ctx.wfRunConclusion ?? "",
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

    // Fork workflow_run and fork pull_request_target are both rejected (R2-1).
    expect(
      evalJobIf(deployWorkflow.jobs["resolve-preview-pr"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_run",
        wfRunEvent: "pull_request",
        wfRunConclusion: "success",
        wfRunHeadRepo: "attacker/effect-ui-extra",
        repo,
        deployEnabled: "true"
      })
    ).toBe(false)
    expect(
      evalJobIf(deployWorkflow.jobs["destroy-preview"].if, {
        ref: "refs/heads/main",
        eventName: "pull_request_target",
        action: "closed",
        headRepo: "attacker/effect-ui-extra",
        repo,
        deployEnabled: "true"
      })
    ).toBe(false)

    // Same-repo workflow_run (success) and pull_request_target (closed) on main match cleanly.
    expect(
      evalJobIf(deployWorkflow.jobs["resolve-preview-pr"].if, {
        ref: "refs/heads/main",
        eventName: "workflow_run",
        wfRunEvent: "pull_request",
        wfRunConclusion: "success",
        wfRunHeadRepo: repo,
        repo,
        deployEnabled: "true"
      })
    ).toBe(true)
    expect(
      evalJobIf(deployWorkflow.jobs["destroy-preview"].if, {
        ref: "refs/heads/main",
        eventName: "pull_request_target",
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
