import { readFileSync } from "node:fs"

export const DEFAULT_DEPLOY_MARKERS = [
  "Preset playground — effect-ui-extra",
  'data-preset="v1-vega-neutral-default-md"'
] as const

export const FINGERPRINTED_ASSET_PATH_RE =
  /^\/assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/

export const MIN_IMMUTABLE_MAX_AGE_SECONDS = 31_536_000

const FORBIDDEN_CACHE_DIRECTIVES = new Set([
  "no-store",
  "no-cache",
  "private",
  "must-revalidate",
  "proxy-revalidate"
])

export interface DeployCheckOptions {
  readonly url: string
  readonly markers?: ReadonlyArray<string>
  readonly requireAsset?: boolean
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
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
 * Extracts the first same-origin fingerprinted `/assets/*-[hash8].(js|css)`
 * path referenced by `src` or `href` in built playground HTML. Unversioned
 * paths such as `/assets/plain.css`, query strings, fragments, and external
 * URLs are rejected.
 */
export const extractAssetPath = (html: string): string | null => {
  for (const match of html.matchAll(/(?:src|href)=["']([^"'\s]+)["']/gi)) {
    const candidate = match[1]
    if (
      candidate !== undefined &&
      FINGERPRINTED_ASSET_PATH_RE.test(candidate)
    ) {
      return candidate
    }
  }
  return null
}

export type CacheControlCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string }

/**
 * Validates that a Cache-Control header enforces effective public immutable
 * long-term caching (`public`, `immutable`, exactly one integer
 * `max-age >= 31536000`) and carries no conflicting/non-cacheable directives
 * (`no-store`, `no-cache`, `private`, `must-revalidate`, `proxy-revalidate`,
 * `s-maxage < 31536000`, or duplicate `max-age` / `s-maxage`).
 */
export const validateImmutableAssetCacheControl = (
  cacheControl: string | null
): CacheControlCheckResult => {
  if (cacheControl === null || cacheControl.trim().length === 0) {
    return { ok: false, reason: "Missing Cache-Control header" }
  }

  let hasPublic = false
  let hasImmutable = false
  let maxAgeCount = 0
  let maxAgeValue = -1
  let sMaxAgeCount = 0

  for (const rawPart of cacheControl.split(",")) {
    const part = rawPart.trim()
    if (part.length === 0) continue

    const eqIdx = part.indexOf("=")
    const name = (eqIdx >= 0 ? part.slice(0, eqIdx) : part).trim().toLowerCase()
    const rawValue =
      eqIdx >= 0
        ? part
            .slice(eqIdx + 1)
            .trim()
            .replace(/^"(.*)"$/, "$1")
        : null

    if (FORBIDDEN_CACHE_DIRECTIVES.has(name)) {
      return {
        ok: false,
        reason: `Cache-Control contains conflicting directive '${name}'`
      }
    }
    if (name === "public") {
      if (rawValue !== null) {
        return {
          ok: false,
          reason: "Cache-Control 'public' must not take a value"
        }
      }
      hasPublic = true
      continue
    }
    if (name === "immutable") {
      if (rawValue !== null) {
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
      if (rawValue === null || !/^[0-9]+$/.test(rawValue)) {
        return {
          ok: false,
          reason: `Cache-Control max-age must be an integer, received: ${rawValue ?? "<empty>"}`
        }
      }
      maxAgeValue = Number(rawValue)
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
        rawValue === null ||
        !/^[0-9]+$/.test(rawValue) ||
        Number(rawValue) < MIN_IMMUTABLE_MAX_AGE_SECONDS
      ) {
        return {
          ok: false,
          reason: `Cache-Control s-maxage weakens caching: ${rawValue ?? "<empty>"}`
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

export const checkDeployedPlayground = async (
  options: DeployCheckOptions
): Promise<DeployCheckResult> => {
  const fetchImpl = options.fetchImpl ?? fetch
  const markers = options.markers ?? DEFAULT_DEPLOY_MARKERS
  const requireAsset = options.requireAsset ?? false
  const timeoutMs = options.timeoutMs ?? 15_000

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
      error: `Unsupported protocol: ${targetUrl.protocol}`
    }
  }

  const headResponse = await fetchImpl(targetUrl.toString(), {
    method: "HEAD",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  })
  const headContentType = headResponse.headers.get("content-type")
  const headMediaType = parseMediaType(headContentType)
  if (headResponse.status !== 200) {
    return {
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
  if (headContentType !== null && headMediaType !== "text/html") {
    return {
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

  const response = await fetchImpl(targetUrl.toString(), {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  })
  const contentType = response.headers.get("content-type")
  const mediaType = parseMediaType(contentType)
  if (response.status !== 200) {
    return {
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

  if (mediaType !== "text/html") {
    return {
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

  const html = await response.text()
  const missingMarkers = markers.filter((marker) => !html.includes(marker))
  if (missingMarkers.length > 0) {
    return {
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

  const assetPath = extractAssetPath(html)
  if (assetPath === null) {
    if (requireAsset) {
      return {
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
          "Expected at least one fingerprinted /assets/*-[hash8].(js|css) reference in HTML"
      }
    }
    return {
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

  const assetUrl = new URL(assetPath, targetUrl)
  if (assetUrl.origin !== targetUrl.origin) {
    return {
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

  const assetResponse = await fetchImpl(assetUrl.toString(), {
    method: "HEAD",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  })
  const assetCacheControl = assetResponse.headers.get("cache-control")
  if (assetResponse.status !== 200) {
    return {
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

  const cacheCheck = validateImmutableAssetCacheControl(assetCacheControl)
  if (!cacheCheck.ok) {
    return {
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

  return {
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

interface ParsedCliArgs {
  readonly mode: "check" | "extract-url"
  readonly target: string
  readonly markers?: ReadonlyArray<string>
  readonly requireAsset: boolean
}

export const parseArgs = (argv: ReadonlyArray<string>): ParsedCliArgs => {
  const markers: Array<string> = []
  let extractLogPath: string | undefined
  let requireAsset = false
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
    if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`)
    }
    if (url !== undefined) {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
    url = arg
  }

  if (extractLogPath !== undefined) {
    if (url !== undefined || markers.length > 0 || requireAsset) {
      throw new Error(
        "--extract-url cannot be combined with a URL, --marker, or --require-asset"
      )
    }
    return { mode: "extract-url", target: extractLogPath, requireAsset: false }
  }

  if (url === undefined) {
    throw new Error(
      "Usage: bun scripts/check-deploy.ts <url> [--marker <text>] [--require-asset] | --extract-url <log-file>"
    )
  }

  return markers.length > 0
    ? { mode: "check", target: url, markers, requireAsset }
    : { mode: "check", target: url, requireAsset }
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
              requireAsset: parsed.requireAsset
            }
          : { url: parsed.target, requireAsset: parsed.requireAsset }
      )
      if (!result.ok) {
        console.error(`DEPLOY_CHECK_FAILED: ${result.error ?? "unknown error"}`)
        process.exit(1)
      }
      const assetSummary =
        result.assetPath !== null
          ? ` asset=${result.assetPath} assetStatus=${result.assetStatus}`
          : ""
      console.log(
        `DEPLOY_CHECK_OK url=${result.url} head=${result.headStatus} status=${result.status}${assetSummary}`
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`DEPLOY_CHECK_FAILED: ${message}`)
    process.exit(1)
  }
}
