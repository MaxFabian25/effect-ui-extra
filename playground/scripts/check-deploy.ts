import { readFileSync } from "node:fs"

export const DEFAULT_DEPLOY_MARKERS = [
  "Preset playground — effect-ui-extra",
  'data-preset="v1-vega-neutral-default-md"'
] as const

export interface DeployCheckOptions {
  readonly url: string
  readonly markers?: ReadonlyArray<string>
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface DeployCheckResult {
  readonly ok: boolean
  readonly url: string
  readonly headStatus: number
  readonly status: number
  readonly contentType: string | null
  readonly missingMarkers: ReadonlyArray<string>
  readonly error?: string
}

// Strip ANSI SGR sequences without embedding a raw control character in source.
const ANSI_ESCAPE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`,
  "g"
)

export const stripAnsi = (text: string): string => text.replace(ANSI_ESCAPE, "")

/**
 * Extracts the deployed HTTPS URL from `alchemy deploy --no-input` stdout
 * (`util.inspect` of `{ stage, url }`). Picks the last `url:` entry so earlier
 * log lines cannot shadow the final stack output.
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
      missingMarkers: markers,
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
      missingMarkers: markers,
      error: `Unsupported protocol: ${targetUrl.protocol}`
    }
  }

  const headResponse = await fetchImpl(targetUrl.toString(), {
    method: "HEAD",
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (headResponse.status !== 200) {
    return {
      ok: false,
      url: targetUrl.toString(),
      headStatus: headResponse.status,
      status: 0,
      contentType: headResponse.headers.get("content-type"),
      missingMarkers: markers,
      error: `HEAD ${targetUrl.toString()} returned HTTP ${headResponse.status} (expected 200)`
    }
  }

  const response = await fetchImpl(targetUrl.toString(), {
    method: "GET",
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs)
  })
  const contentType = response.headers.get("content-type")
  if (response.status !== 200) {
    return {
      ok: false,
      url: targetUrl.toString(),
      headStatus: headResponse.status,
      status: response.status,
      contentType,
      missingMarkers: markers,
      error: `GET ${targetUrl.toString()} returned HTTP ${response.status} (expected 200)`
    }
  }

  if (
    contentType === null ||
    !contentType.toLowerCase().includes("text/html")
  ) {
    return {
      ok: false,
      url: targetUrl.toString(),
      headStatus: headResponse.status,
      status: response.status,
      contentType,
      missingMarkers: markers,
      error: `Expected text/html content-type, received: ${contentType ?? "<missing>"}`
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
      missingMarkers,
      error: `Missing required HTML marker(s): ${missingMarkers.join(", ")}`
    }
  }

  return {
    ok: true,
    url: targetUrl.toString(),
    headStatus: headResponse.status,
    status: response.status,
    contentType,
    missingMarkers: []
  }
}

interface ParsedCliArgs {
  readonly mode: "check" | "extract-url"
  readonly target: string
  readonly markers?: ReadonlyArray<string>
}

export const parseArgs = (argv: ReadonlyArray<string>): ParsedCliArgs => {
  const markers: Array<string> = []
  let extractLogPath: string | undefined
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
    if (arg.startsWith("--")) {
      throw new Error(`Unknown flag: ${arg}`)
    }
    if (url !== undefined) {
      throw new Error(`Unexpected extra argument: ${arg}`)
    }
    url = arg
  }

  if (extractLogPath !== undefined) {
    if (url !== undefined || markers.length > 0) {
      throw new Error("--extract-url cannot be combined with a URL or --marker")
    }
    return { mode: "extract-url", target: extractLogPath }
  }

  if (url === undefined) {
    throw new Error(
      "Usage: bun scripts/check-deploy.ts <url> [--marker <text>] | --extract-url <log-file>"
    )
  }

  return markers.length > 0
    ? { mode: "check", target: url, markers }
    : { mode: "check", target: url }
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
          ? { url: parsed.target, markers: parsed.markers }
          : { url: parsed.target }
      )
      if (!result.ok) {
        console.error(`DEPLOY_CHECK_FAILED: ${result.error ?? "unknown error"}`)
        process.exit(1)
      }
      console.log(
        `DEPLOY_CHECK_OK url=${result.url} head=${result.headStatus} status=${result.status}`
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`DEPLOY_CHECK_FAILED: ${message}`)
    process.exit(1)
  }
}
