import { readFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"

export const DEFAULT_DEPLOY_MARKERS = [
  "Preset playground — effect-ui-extra",
  'data-preset="v1-vega-neutral-default-md"'
] as const

export const FINGERPRINTED_ASSET_PATH_RE =
  /^\/assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/

export const MIN_IMMUTABLE_MAX_AGE_SECONDS = 31_536_000
export const DEFAULT_RETRY_INTERVAL_MS = 3_000

/**
 * Returns true strictly for transient Cloudflare edge / DNS / asset
 * propagation HTTP statuses observed immediately after creating or updating a
 * Worker or custom domain (`404`, `502`, `503`, and Cloudflare `520`–`530`).
 * Deterministic faults (`301`/`302` redirects, `500`, `403`, etc.) return
 * `false` so verification fails fast without retrying.
 */
export const isTransientPropagationStatus = (status: number): boolean =>
  status === 404 ||
  status === 502 ||
  status === 503 ||
  (status >= 520 && status <= 530)

const FORBIDDEN_CACHE_DIRECTIVES = new Set([
  "no-store",
  "no-cache",
  "private",
  "must-revalidate",
  "proxy-revalidate"
])

const EXECUTABLE_SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript"
])

export type DeployCheckFetch = (
  input: string,
  init?: RequestInit
) => Promise<Response>

export interface DeployCheckOptions {
  readonly url: string
  readonly markers?: ReadonlyArray<string>
  readonly requireAsset?: boolean
  readonly fetchImpl?: DeployCheckFetch
  readonly timeoutMs?: number
  readonly retryTimeoutMs?: number
  readonly retryIntervalMs?: number
  readonly sleepImpl?: (ms: number) => Promise<void>
  readonly nowImpl?: () => number
}

export interface DeployCheckResult {
  readonly ok: boolean
  readonly url: string
  readonly headStatus: number
  readonly status: number
  readonly contentType: string | null
  readonly mediaType: string | null
  readonly missingMarkers: ReadonlyArray<string>
  readonly assetPath: string | null
  readonly assetStatus: number | null
  readonly assetCacheControl: string | null
  readonly attempts: number
  readonly error?: string
}

// Strip ANSI SGR sequences without embedding a raw control character in source.
const ANSI_ESCAPE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`,
  "g"
)

export const stripAnsi = (text: string): string => text.replace(ANSI_ESCAPE, "")

/**
 * Normalizes the media type from a Content-Type header by taking the token
 * strictly before the first `;`, trimming whitespace, and lowercasing.
 */
export const parseMediaType = (contentType: string | null): string | null => {
  if (contentType === null) return null
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? ""
  return mediaType.length > 0 ? mediaType : null
}

/**
 * Tokenizes HTML start-tag attributes cleanly so `data-src` or `data-href` can
 * never match real `src` / `href` attributes (R3-4).
 */
const parseTagAttributes = (rawAttrs: string): ReadonlyMap<string, string> => {
  const attrs = new Map<string, string>()
  const attrRe =
    /(?:^|\s)([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (const match of rawAttrs.matchAll(attrRe)) {
    const name = match[1]?.toLowerCase()
    if (name === undefined) continue
    const value = match[2] ?? match[3] ?? match[4] ?? ""
    if (!attrs.has(name)) {
      attrs.set(name, value)
    }
  }
  return attrs
}

/**
 * Extracts the first real browser-loaded, same-origin fingerprinted
 * `/assets/*-[hash8].(js|css)` URL from an executable `<script src>` or
 * `<link rel="stylesheet|modulepreload" href>` element. Strips HTML comments
 * and ignores `data-src`, `data-href`, non-loading `<link>` elements, query
 * strings, fragments, and external URLs (R3-4).
 */
export const extractAssetPath = (html: string): string | null => {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "")
  const tagRe = /<(script|link)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi
  for (const match of withoutComments.matchAll(tagRe)) {
    const tag = match[1]?.toLowerCase()
    const rawAttrs = match[2] ?? ""
    const attrs = parseTagAttributes(rawAttrs)

    if (tag === "script") {
      const scriptType = (attrs.get("type") ?? "").trim().toLowerCase()
      if (!EXECUTABLE_SCRIPT_TYPES.has(scriptType)) continue
      const src = attrs.get("src")
      if (src !== undefined && FINGERPRINTED_ASSET_PATH_RE.test(src)) {
        return src
      }
      continue
    }

    if (tag === "link") {
      const relTokens = new Set(
        (attrs.get("rel") ?? "")
          .trim()
          .toLowerCase()
          .split(/\s+/)
          .filter((token) => token.length > 0)
      )
      if (!relTokens.has("stylesheet") && !relTokens.has("modulepreload")) {
        continue
      }
      const href = attrs.get("href")
      if (href !== undefined && FINGERPRINTED_ASSET_PATH_RE.test(href)) {
        return href
      }
    }
  }
  return null
}

export interface CacheControlDirective {
  readonly name: string
  readonly value: string | null
}

/**
 * Quote-aware RFC 9111 Cache-Control directive splitter: commas inside quoted
 * extension values (`ext="public, max-age=31536000, immutable"`) stay inside
 * that extension's value and never forge standalone directives (R3-4).
 */
export const tokenizeCacheControl = (
  header: string
): ReadonlyArray<CacheControlDirective> | null => {
  const segments: Array<string> = []
  let current = ""
  let inQuotes = false
  let escaped = false

  for (let i = 0; i < header.length; i++) {
    const ch = header[i] ?? ""
    if (inQuotes) {
      current += ch
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inQuotes = false
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
      current += ch
      continue
    }
    if (ch === ",") {
      segments.push(current)
      current = ""
      continue
    }
    current += ch
  }
  if (inQuotes) return null
  segments.push(current)

  const directives: Array<CacheControlDirective> = []
  for (const raw of segments) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue

    let eqIdx = -1
    let segInQuotes = false
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i]
      if (ch === '"') segInQuotes = !segInQuotes
      else if (ch === "=" && !segInQuotes) {
        eqIdx = i
        break
      }
    }

    const name = (eqIdx >= 0 ? trimmed.slice(0, eqIdx) : trimmed)
      .trim()
      .toLowerCase()
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(name)) {
      return null
    }

    let value: string | null = null
    if (eqIdx >= 0) {
      const rawVal = trimmed.slice(eqIdx + 1).trim()
      if (rawVal.startsWith('"')) {
        if (!rawVal.endsWith('"') || rawVal.length < 2) return null
        value = rawVal.slice(1, -1).replace(/\\(.)/g, "$1")
      } else {
        value = rawVal
      }
    }

    directives.push({ name, value })
  }

  return directives
}

export type CacheControlCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string }

/**
 * Validates that a Cache-Control header enforces effective public immutable
 * long-term caching (`public`, `immutable`, exactly one integer
 * `max-age >= 31536000`) and carries no conflicting/non-cacheable directives
 * (`no-store`, `no-cache`, `private`, `must-revalidate`, `proxy-revalidate`,
 * `s-maxage < 31536000`, or duplicate `max-age` / `s-maxage`), using
 * quote-aware RFC 9111 tokenization (R3-4).
 */
export const validateImmutableAssetCacheControl = (
  cacheControl: string | null
): CacheControlCheckResult => {
  if (cacheControl === null || cacheControl.trim().length === 0) {
    return { ok: false, reason: "Missing Cache-Control header" }
  }

  const directives = tokenizeCacheControl(cacheControl)
  if (directives === null) {
    return {
      ok: false,
      reason: `Malformed Cache-Control header: ${cacheControl}`
    }
  }

  let hasPublic = false
  let hasImmutable = false
  let maxAgeCount = 0
  let maxAgeValue = -1
  let sMaxAgeCount = 0

  for (const { name, value } of directives) {
    if (FORBIDDEN_CACHE_DIRECTIVES.has(name)) {
      return {
        ok: false,
        reason: `Cache-Control contains conflicting directive '${name}'`
      }
    }
    if (name === "public") {
      if (value !== null) {
        return {
          ok: false,
          reason: "Cache-Control 'public' must not take a value"
        }
      }
      hasPublic = true
      continue
    }
    if (name === "immutable") {
      if (value !== null) {
        return {
          ok: false,
          reason: "Cache-Control 'immutable' must not take a value"
        }
      }
      hasImmutable = true
      continue
    }
    if (name === "max-age") {
      maxAgeCount++
      if (maxAgeCount > 1) {
        return {
          ok: false,
          reason: "Cache-Control contains duplicate max-age directives"
        }
      }
      if (value === null || !/^[0-9]+$/.test(value)) {
        return {
          ok: false,
          reason: `Cache-Control max-age must be an integer, received: ${value ?? "<empty>"}`
        }
      }
      maxAgeValue = Number(value)
      continue
    }
    if (name === "s-maxage") {
      sMaxAgeCount++
      if (sMaxAgeCount > 1) {
        return {
          ok: false,
          reason: "Cache-Control contains duplicate s-maxage directives"
        }
      }
      if (
        value === null ||
        !/^[0-9]+$/.test(value) ||
        Number(value) < MIN_IMMUTABLE_MAX_AGE_SECONDS
      ) {
        return {
          ok: false,
          reason: `Cache-Control s-maxage weakens caching: ${value ?? "<empty>"}`
        }
      }
    }
  }

  if (!hasPublic) {
    return {
      ok: false,
      reason: "Cache-Control is missing required 'public' directive"
    }
  }
  if (!hasImmutable) {
    return {
      ok: false,
      reason: "Cache-Control is missing required 'immutable' directive"
    }
  }
  if (maxAgeCount !== 1 || maxAgeValue < MIN_IMMUTABLE_MAX_AGE_SECONDS) {
    return {
      ok: false,
      reason: `Cache-Control requires max-age>=${MIN_IMMUTABLE_MAX_AGE_SECONDS}, received: ${cacheControl}`
    }
  }

  return { ok: true }
}

export const hasImmutableAssetCacheControl = (
  cacheControl: string | null
): boolean => validateImmutableAssetCacheControl(cacheControl).ok

/**
 * Extracts the deployed HTTPS URL from `alchemy deploy --no-input` default text
 * stdout (`node:util.inspect` of `{ stage, url }`). Picks the last `url:` entry
 * so earlier log lines cannot shadow the final stack output.
 */
export const extractDeployedUrl = (output: string): string => {
  const clean = stripAnsi(output)
  const matches = [
    ...clean.matchAll(/\burl\s*:\s*['"](https:\/\/[^'"\s]+)['"]/g)
  ]
  const last = matches.at(-1)?.[1]
  if (last === undefined) {
    throw new Error(
      "Could not find a deployed HTTPS `url` in Alchemy deploy output."
    )
  }
  const parsed = new URL(last)
  if (parsed.protocol !== "https:") {
    throw new Error(`Expected an https:// URL, received: ${last}`)
  }
  return parsed.toString().replace(/\/$/, "")
}

interface SingleAttemptOutcome {
  readonly result: Omit<DeployCheckResult, "attempts">
  readonly retryable: boolean
}

const runSingleDeployCheck = async (params: {
  readonly targetUrl: URL
  readonly markers: ReadonlyArray<string>
  readonly requireAsset: boolean
  readonly fetchImpl: DeployCheckFetch
  readonly timeoutMs: number
}): Promise<SingleAttemptOutcome> => {
  const { fetchImpl, markers, requireAsset, targetUrl, timeoutMs } = params

  let headResponse: Response
  try {
    headResponse = await fetchImpl(targetUrl.toString(), {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      retryable: true,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: 0,
        status: 0,
        contentType: null,
        mediaType: null,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `Network error during HEAD ${targetUrl.toString()}: ${message}`
      }
    }
  }

  const headContentType = headResponse.headers.get("content-type")
  const headMediaType = parseMediaType(headContentType)
  if (headResponse.status !== 200) {
    return {
      retryable: isTransientPropagationStatus(headResponse.status),
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: 0,
        contentType: headContentType,
        mediaType: headMediaType,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `HEAD ${targetUrl.toString()} returned HTTP ${headResponse.status} (expected 200 without redirect)`
      }
    }
  }
  if (headContentType !== null && headMediaType !== "text/html") {
    return {
      retryable: false,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: 0,
        contentType: headContentType,
        mediaType: headMediaType,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `HEAD expected media type text/html, received: ${headContentType}`
      }
    }
  }

  let response: Response
  try {
    response = await fetchImpl(targetUrl.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      retryable: true,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: 0,
        contentType: null,
        mediaType: null,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `Network error during GET ${targetUrl.toString()}: ${message}`
      }
    }
  }

  const contentType = response.headers.get("content-type")
  const mediaType = parseMediaType(contentType)
  if (response.status !== 200) {
    return {
      retryable: isTransientPropagationStatus(response.status),
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `GET ${targetUrl.toString()} returned HTTP ${response.status} (expected 200 without redirect)`
      }
    }
  }

  if (mediaType !== "text/html") {
    return {
      retryable: false,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `Expected media type text/html, received: ${contentType ?? "<missing>"}`
      }
    }
  }

  let html: string
  try {
    html = await response.text()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      retryable: true,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: markers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `Network error reading GET ${targetUrl.toString()} body: ${message}`
      }
    }
  }

  const missingMarkers = markers.filter((marker) => !html.includes(marker))
  if (missingMarkers.length > 0) {
    return {
      retryable: false,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers,
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null,
        error: `Missing required HTML marker(s): ${missingMarkers.join(", ")}`
      }
    }
  }

  const assetPath = extractAssetPath(html)
  if (assetPath === null) {
    if (requireAsset) {
      return {
        retryable: false,
        result: {
          ok: false,
          url: targetUrl.toString(),
          headStatus: headResponse.status,
          status: response.status,
          contentType,
          mediaType,
          missingMarkers: [],
          assetPath: null,
          assetStatus: null,
          assetCacheControl: null,
          error:
            "Expected at least one browser-loaded fingerprinted /assets/*-[hash8].(js|css) script or stylesheet reference in HTML"
        }
      }
    }
    return {
      retryable: false,
      result: {
        ok: true,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: [],
        assetPath: null,
        assetStatus: null,
        assetCacheControl: null
      }
    }
  }

  const assetUrl = new URL(assetPath, targetUrl)
  if (assetUrl.origin !== targetUrl.origin) {
    return {
      retryable: false,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: [],
        assetPath,
        assetStatus: null,
        assetCacheControl: null,
        error: `Asset URL must be same-origin: ${assetUrl.toString()}`
      }
    }
  }

  let assetResponse: Response
  try {
    assetResponse = await fetchImpl(assetUrl.toString(), {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      retryable: true,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: [],
        assetPath,
        assetStatus: null,
        assetCacheControl: null,
        error: `Network error during HEAD ${assetUrl.toString()}: ${message}`
      }
    }
  }

  const assetCacheControl = assetResponse.headers.get("cache-control")
  if (assetResponse.status !== 200) {
    return {
      retryable: isTransientPropagationStatus(assetResponse.status),
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: [],
        assetPath,
        assetStatus: assetResponse.status,
        assetCacheControl,
        error: `HEAD ${assetUrl.toString()} returned HTTP ${assetResponse.status} (expected 200 without redirect)`
      }
    }
  }

  const cacheCheck = validateImmutableAssetCacheControl(assetCacheControl)
  if (!cacheCheck.ok) {
    return {
      retryable: false,
      result: {
        ok: false,
        url: targetUrl.toString(),
        headStatus: headResponse.status,
        status: response.status,
        contentType,
        mediaType,
        missingMarkers: [],
        assetPath,
        assetStatus: assetResponse.status,
        assetCacheControl,
        error: `Invalid Cache-Control on ${assetPath}: ${cacheCheck.reason}`
      }
    }
  }

  return {
    retryable: false,
    result: {
      ok: true,
      url: targetUrl.toString(),
      headStatus: headResponse.status,
      status: response.status,
      contentType,
      mediaType,
      missingMarkers: [],
      assetPath,
      assetStatus: assetResponse.status,
      assetCacheControl
    }
  }
}

export const checkDeployedPlayground = async (
  options: DeployCheckOptions
): Promise<DeployCheckResult> => {
  const fetchImpl = options.fetchImpl ?? fetch
  const markers = options.markers ?? DEFAULT_DEPLOY_MARKERS
  const requireAsset = options.requireAsset ?? false
  const timeoutMs = options.timeoutMs ?? 15_000
  const retryTimeoutMs = options.retryTimeoutMs ?? 0
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
  const nowImpl = options.nowImpl ?? Date.now
  const sleepImpl =
    options.sleepImpl ??
    (async (ms: number) => {
      await delay(ms)
    })

  if (!Number.isFinite(retryTimeoutMs) || retryTimeoutMs < 0) {
    throw new Error(
      `retryTimeoutMs must be a non-negative finite number, received: ${retryTimeoutMs}`
    )
  }
  if (!Number.isFinite(retryIntervalMs) || retryIntervalMs <= 0) {
    throw new Error(
      `retryIntervalMs must be a positive finite number, received: ${retryIntervalMs}`
    )
  }

  let targetUrl: URL
  try {
    targetUrl = new URL(options.url)
  } catch {
    return {
      ok: false,
      url: options.url,
      headStatus: 0,
      status: 0,
      contentType: null,
      mediaType: null,
      missingMarkers: markers,
      assetPath: null,
      assetStatus: null,
      assetCacheControl: null,
      attempts: 1,
      error: `Invalid URL: ${options.url}`
    }
  }

  if (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") {
    return {
      ok: false,
      url: options.url,
      headStatus: 0,
      status: 0,
      contentType: null,
      mediaType: null,
      missingMarkers: markers,
      assetPath: null,
      assetStatus: null,
      assetCacheControl: null,
      attempts: 1,
      error: `Unsupported protocol: ${targetUrl.protocol}`
    }
  }

  const deadline = nowImpl() + retryTimeoutMs
  let attempts = 0

  while (true) {
    attempts++
    const attempt = await runSingleDeployCheck({
      targetUrl,
      markers,
      requireAsset,
      fetchImpl,
      timeoutMs
    })
    if (attempt.result.ok || !attempt.retryable || retryTimeoutMs <= 0) {
      return { ...attempt.result, attempts }
    }
    const remainingMs = deadline - nowImpl()
    if (remainingMs <= 0) {
      return { ...attempt.result, attempts }
    }
    await sleepImpl(Math.min(retryIntervalMs, remainingMs))
  }
}

interface ParsedCliArgs {
  readonly mode: "check" | "extract-url"
  readonly target: string
  readonly markers?: ReadonlyArray<string>
  readonly requireAsset: boolean
  readonly retryTimeoutMs: number
  readonly retryIntervalMs: number
}

const parseNonNegativeIntFlag = (
  flag: string,
  raw: string | undefined
): number => {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) {
    throw new Error(`${flag} requires a non-negative integer in milliseconds`)
  }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${flag} value is out of safe integer range: ${raw}`)
  }
  return parsed
}

export const parseArgs = (argv: ReadonlyArray<string>): ParsedCliArgs => {
  const markers: Array<string> = []
  let extractLogPath: string | undefined
  let requireAsset = false
  let retryTimeoutMs: number | undefined
  let retryIntervalMs: number | undefined
  let url: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === "--extract-url") {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("--")) {
        throw new Error("--extract-url requires a log file path")
      }
      extractLogPath = next
      i++
      continue
    }
    if (arg === "--marker") {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("--")) {
        throw new Error("--marker requires a non-empty string")
      }
      markers.push(next)
      i++
      continue
    }
    if (arg === "--require-asset") {
      requireAsset = true
      continue
    }
    if (arg === "--retry-timeout-ms") {
      retryTimeoutMs = parseNonNegativeIntFlag(
        "--retry-timeout-ms",
        argv[i + 1]
      )
      i++
      continue
    }
    if (arg === "--retry-interval-ms") {
      const parsed = parseNonNegativeIntFlag("--retry-interval-ms", argv[i + 1])
      if (parsed <= 0) {
        throw new Error(
          "--retry-interval-ms requires a positive integer in milliseconds"
        )
      }
      retryIntervalMs = parsed
      i++
      continue
    }
    if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`)
    }
    if (url !== undefined) {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
    url = arg
  }

  if (extractLogPath !== undefined) {
    if (
      url !== undefined ||
      markers.length > 0 ||
      requireAsset ||
      retryTimeoutMs !== undefined ||
      retryIntervalMs !== undefined
    ) {
      throw new Error(
        "--extract-url cannot be combined with a URL, --marker, --require-asset, --retry-timeout-ms, or --retry-interval-ms"
      )
    }
    return {
      mode: "extract-url",
      target: extractLogPath,
      requireAsset: false,
      retryTimeoutMs: 0,
      retryIntervalMs: DEFAULT_RETRY_INTERVAL_MS
    }
  }

  if (url === undefined) {
    throw new Error(
      "Usage: bun scripts/check-deploy.ts <url> [--marker <text>] [--require-asset] [--retry-timeout-ms <ms>] [--retry-interval-ms <ms>] | --extract-url <log-file>"
    )
  }

  const resolvedRetryTimeoutMs = retryTimeoutMs ?? 0
  const resolvedRetryIntervalMs = retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS

  return markers.length > 0
    ? {
        mode: "check",
        target: url,
        markers,
        requireAsset,
        retryTimeoutMs: resolvedRetryTimeoutMs,
        retryIntervalMs: resolvedRetryIntervalMs
      }
    : {
        mode: "check",
        target: url,
        requireAsset,
        retryTimeoutMs: resolvedRetryTimeoutMs,
        retryIntervalMs: resolvedRetryIntervalMs
      }
}

if (import.meta.main) {
  try {
    const parsed = parseArgs(process.argv.slice(2))
    if (parsed.mode === "extract-url") {
      const logText = readFileSync(parsed.target, "utf8")
      console.log(extractDeployedUrl(logText))
    } else {
      const result = await checkDeployedPlayground(
        parsed.markers !== undefined
          ? {
              url: parsed.target,
              markers: parsed.markers,
              requireAsset: parsed.requireAsset,
              retryTimeoutMs: parsed.retryTimeoutMs,
              retryIntervalMs: parsed.retryIntervalMs
            }
          : {
              url: parsed.target,
              requireAsset: parsed.requireAsset,
              retryTimeoutMs: parsed.retryTimeoutMs,
              retryIntervalMs: parsed.retryIntervalMs
            }
      )
      if (!result.ok) {
        console.error(
          `DEPLOY_CHECK_FAILED (attempts=${result.attempts}): ${result.error ?? "unknown error"}`
        )
        process.exit(1)
      }
      const assetSummary =
        result.assetPath !== null
          ? ` asset=${result.assetPath} assetStatus=${result.assetStatus}`
          : ""
      console.log(
        `DEPLOY_CHECK_OK url=${result.url} head=${result.headStatus} status=${result.status}${assetSummary} attempts=${result.attempts}`
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`DEPLOY_CHECK_FAILED: ${message}`)
    process.exit(1)
  }
}
