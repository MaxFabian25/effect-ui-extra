import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Schema } from "effect"

export const PREVIEW_COMMENT_MARKER = "<!-- playground-preview-url -->"
export const GITHUB_ACTIONS_BOT_LOGIN = "github-actions[bot]"
export const MAIN_REF = "refs/heads/main"
export const DEFAULT_STACK_NAME = "EffectUiExtraPlayground"

export type ProdDeployDecision =
  | { readonly action: "deploy"; readonly reason: string }
  | { readonly action: "skip-stale"; readonly reason: string }
  | { readonly action: "reject"; readonly reason: string }

export const decideProdDeploy = (input: {
  readonly ref: string
  readonly checkedOutSha: string
  readonly liveMainSha: string
}): ProdDeployDecision => {
  if (input.ref !== MAIN_REF) {
    return {
      action: "reject",
      reason: `Refusing production deploy from non-main ref '${input.ref}' (expected '${MAIN_REF}').`
    }
  }
  if (input.checkedOutSha.length === 0 || input.liveMainSha.length === 0) {
    return {
      action: "reject",
      reason: "Both checked-out SHA and live main SHA must be non-empty."
    }
  }
  if (input.checkedOutSha !== input.liveMainSha) {
    return {
      action: "skip-stale",
      reason: `Skipping stale production deploy for ${input.checkedOutSha}; live main is already at ${input.liveMainSha}.`
    }
  }
  return {
    action: "deploy",
    reason: `Deploying production from verified ${MAIN_REF} at ${input.checkedOutSha}.`
  }
}

export type PreviewDeployDecision =
  | { readonly action: "deploy"; readonly reason: string }
  | { readonly action: "destroy"; readonly reason: string }
  | { readonly action: "skip-stale"; readonly reason: string }
  | { readonly action: "skip-fork"; readonly reason: string }

export const decidePreviewDeploy = (input: {
  readonly isSameRepo: boolean
  readonly prState: "open" | "closed"
  readonly builtHeadSha: string
  readonly liveHeadSha: string
}): PreviewDeployDecision => {
  if (!input.isSameRepo) {
    return {
      action: "skip-fork",
      reason:
        "Refusing preview deployment for non-same-repository pull request."
    }
  }
  if (input.prState === "closed") {
    return {
      action: "destroy",
      reason:
        "Pull request closed before preview deploy ran; reconciling with destroy."
    }
  }
  if (input.builtHeadSha !== input.liveHeadSha) {
    return {
      action: "skip-stale",
      reason: `Skipping stale preview build ${input.builtHeadSha}; PR head is already ${input.liveHeadSha}.`
    }
  }
  return {
    action: "deploy",
    reason: `Deploying preview for open PR at ${input.builtHeadSha}.`
  }
}

export type PreviewDestroyDecision =
  | { readonly action: "destroy"; readonly reason: string }
  | { readonly action: "skip-open"; readonly reason: string }
  | { readonly action: "skip-absent"; readonly reason: string }
  | { readonly action: "skip-fork"; readonly reason: string }

export const decidePreviewDestroy = (input: {
  readonly isSameRepo: boolean
  readonly prState: "open" | "closed"
  readonly stageExistsInState: boolean
}): PreviewDestroyDecision => {
  if (!input.isSameRepo) {
    return {
      action: "skip-fork",
      reason: "Skipping preview destroy for non-same-repository pull request."
    }
  }
  if (input.prState !== "closed") {
    return {
      action: "skip-open",
      reason: "Pull request is currently open; skipping delayed close cleanup."
    }
  }
  if (!input.stageExistsInState) {
    return {
      action: "skip-absent",
      reason:
        "No recorded preview stage exists in the preview state store; skipping destroy without bootstrapping."
    }
  }
  return {
    action: "destroy",
    reason:
      "Pull request is closed and preview stage exists in state; destroying."
  }
}

export interface PreviewStageRecord {
  readonly stage: string
  readonly prNumber: number
}

/**
 * Parses `alchemy state list <stackName> --backend cloudflare --name <store> --no-input`
 * lines and returns every unique `pr-<number>` stage sorted numerically.
 */
export const parsePreviewStagesFromStateList = (
  stdout: string,
  stackName: string = DEFAULT_STACK_NAME
): ReadonlyArray<PreviewStageRecord> => {
  const seen = new Map<number, PreviewStageRecord>()
  const prefix = `${stackName}/`
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim().replace(/^\/+|\/+$/g, "")
    if (trimmed.length === 0) continue
    const segment = trimmed.startsWith(prefix)
      ? (trimmed.slice(prefix.length).split("/")[0] ?? "")
      : (trimmed.split("/")[0] ?? "")
    const match = /^pr-([1-9][0-9]*)$/.exec(segment)
    if (match === null) continue
    const prNumber = Number(match[1])
    if (!Number.isSafeInteger(prNumber)) continue
    seen.set(prNumber, { stage: `pr-${prNumber}`, prNumber })
  }
  return [...seen.values()].sort((a, b) => a.prNumber - b.prNumber)
}

export type LivePrStatus = "open" | "closed" | "not_found"

export const selectOrphanPreviewStages = (
  stages: ReadonlyArray<PreviewStageRecord>,
  prStatesByNumber: ReadonlyMap<number, LivePrStatus>
): ReadonlyArray<PreviewStageRecord> =>
  stages.filter((record) => {
    const status = prStatesByNumber.get(record.prNumber)
    return status === "closed" || status === "not_found"
  })

/**
 * Detects Alchemy's `Provisioning.deployMissing` error in `CI=1` when the named
 * Cloudflare state store has not been bootstrapped yet. Matches strictly on the
 * exact store worker name plus Alchemy's missing-store diagnostic so auth or
 * network failures are never masked.
 */
export const isStateStoreMissingError = (
  output: string,
  expectedWorkerName: string
): boolean =>
  output.includes(expectedWorkerName) &&
  output.includes("not found") &&
  output.includes("alchemy state bootstrap")

export interface PullRequestComment {
  readonly id: number
  readonly body: string
  readonly user: {
    readonly login: string
    readonly type: string
  } | null
}

/**
 * Finds the existing preview comment posted by GitHub Actions itself so a
 * non-bot comment containing the HTML marker cannot hijack comment updates.
 */
export const findBotPreviewCommentId = (
  comments: ReadonlyArray<PullRequestComment>,
  marker: string = PREVIEW_COMMENT_MARKER
): number | null => {
  const match = comments.find(
    (comment) =>
      comment.user !== null &&
      comment.user.type === "Bot" &&
      comment.user.login === GITHUB_ACTIONS_BOT_LOGIN &&
      comment.body.includes(marker)
  )
  return match?.id ?? null
}

/**
 * Validates that a downloaded static `playground/dist` directory contains only
 * regular files/directories (no symlinks) plus required `index.html` and `_headers`.
 */
export const verifyStaticDistDirectory = (distDir: string): void => {
  const root = resolve(distDir)
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    throw new Error(`Static dist directory does not exist: ${root}`)
  }

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const fullPath = join(dir, entry)
      const stat = lstatSync(fullPath)
      if (stat.isSymbolicLink()) {
        throw new Error(
          `Refusing symlink inside static dist artifact: ${fullPath}`
        )
      }
      if (stat.isDirectory()) {
        walk(fullPath)
      } else if (!stat.isFile()) {
        throw new Error(
          `Refusing non-regular file inside static dist artifact: ${fullPath}`
        )
      }
    }
  }
  walk(root)

  const indexPath = join(root, "index.html")
  const headersPath = join(root, "_headers")
  if (!existsSync(indexPath) || !lstatSync(indexPath).isFile()) {
    throw new Error(`Missing required built file: ${indexPath}`)
  }
  if (!existsSync(headersPath) || !lstatSync(headersPath).isFile()) {
    throw new Error(`Missing required built file: ${headersPath}`)
  }
  const headers = readFileSync(headersPath, "utf8")
  if (
    !headers.includes("/assets/*") ||
    !headers.includes("Cache-Control: public, max-age=31536000, immutable")
  ) {
    throw new Error(
      `Static dist _headers is missing the immutable /assets/* Cache-Control rule: ${headersPath}`
    )
  }
}

const CommentSchema = Schema.Struct({
  id: Schema.Finite,
  body: Schema.optional(Schema.NullOr(Schema.String)),
  user: Schema.NullOr(
    Schema.Struct({
      login: Schema.String,
      type: Schema.String
    })
  )
})

const getFlag = (argv: ReadonlyArray<string>, name: string): string => {
  const idx = argv.indexOf(name)
  const value = idx >= 0 ? argv[idx + 1] : undefined
  if (value === undefined) {
    throw new Error(`Missing required flag: ${name}`)
  }
  return value
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2)
  try {
    if (command === "prod") {
      const decision = decideProdDeploy({
        ref: getFlag(rest, "--ref"),
        checkedOutSha: getFlag(rest, "--checked-out-sha"),
        liveMainSha: getFlag(rest, "--live-main-sha")
      })
      console.log(JSON.stringify(decision))
      if (decision.action === "reject") {
        console.error(decision.reason)
        process.exit(1)
      }
    } else if (command === "preview-deploy") {
      const stateRaw = getFlag(rest, "--pr-state")
      if (stateRaw !== "open" && stateRaw !== "closed") {
        throw new Error(`Invalid --pr-state: ${stateRaw}`)
      }
      const decision = decidePreviewDeploy({
        isSameRepo: getFlag(rest, "--same-repo") === "true",
        prState: stateRaw,
        builtHeadSha: getFlag(rest, "--built-head-sha"),
        liveHeadSha: getFlag(rest, "--live-head-sha")
      })
      console.log(JSON.stringify(decision))
    } else if (command === "preview-destroy") {
      const stateRaw = getFlag(rest, "--pr-state")
      if (stateRaw !== "open" && stateRaw !== "closed") {
        throw new Error(`Invalid --pr-state: ${stateRaw}`)
      }
      const decision = decidePreviewDestroy({
        isSameRepo: getFlag(rest, "--same-repo") === "true",
        prState: stateRaw,
        stageExistsInState: getFlag(rest, "--stage-exists") === "true"
      })
      console.log(JSON.stringify(decision))
    } else if (command === "parse-stages") {
      const input = readFileSync(0, "utf8")
      const stages = parsePreviewStagesFromStateList(input)
      for (const record of stages) {
        console.log(`${record.stage} ${record.prNumber}`)
      }
    } else if (command === "is-store-missing") {
      const workerName = getFlag(rest, "--worker-name")
      const input = readFileSync(0, "utf8")
      console.log(
        isStateStoreMissingError(input, workerName) ? "true" : "false"
      )
    } else if (command === "find-comment") {
      const raw = readFileSync(0, "utf8")
      // oxlint-disable-next-line anti-slop/require-excess-property-error -- GitHub issue comment objects include many metadata fields beyond id/body/user
      const decoded = Schema.decodeUnknownSync(Schema.Array(CommentSchema))(
        JSON.parse(raw)
      )
      const comments: ReadonlyArray<PullRequestComment> = decoded.map((c) => ({
        id: c.id,
        body: c.body ?? "",
        user: c.user
      }))
      const found = findBotPreviewCommentId(comments)
      console.log(found === null ? "" : String(found))
    } else if (command === "verify-dist") {
      const distDir = rest[0]
      if (distDir === undefined) {
        throw new Error("Usage: reconcile-preview.ts verify-dist <dist-dir>")
      }
      verifyStaticDistDirectory(distDir)
      console.log(`DIST_VERIFIED ${resolve(distDir)}`)
    } else {
      throw new Error(
        `Unknown subcommand '${command ?? ""}'. Expected prod | preview-deploy | preview-destroy | parse-stages | is-store-missing | find-comment | verify-dist`
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`RECONCILE_ERROR: ${message}`)
    process.exit(1)
  }
}
