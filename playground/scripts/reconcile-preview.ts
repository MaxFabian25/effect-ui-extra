import { readFileSync } from "node:fs"
import { Schema } from "effect"
import { MAX_ARCHIVE_BYTES } from "./preview-artifact.ts"

export const PREVIEW_COMMENT_MARKER = "<!-- playground-preview-url -->"
export const PREVIEW_ARTIFACT_NAME = "playground-preview-dist"
export const PREVIEW_BUILD_WORKFLOW_PATH =
  ".github/workflows/playground-preview-build.yml"
export const GITHUB_ACTIONS_BOT_LOGIN = "github-actions[bot]"
export const MAIN_REF = "refs/heads/main"
export const DEFAULT_STACK_NAME = "EffectUiExtraPlayground"
export const MAX_SWEEP_BATCH_SIZE = 250
export const DEFAULT_SCHEDULED_CLOSED_GRACE_MINUTES = 15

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
  | { readonly action: "skip-reopened"; readonly reason: string }
  | { readonly action: "skip-stale"; readonly reason: string }
  | { readonly action: "skip-fork"; readonly reason: string }

export const decidePreviewDeploy = (input: {
  readonly isSameRepo: boolean
  readonly prState: "open" | "closed"
  readonly builtHeadSha: string
  readonly liveHeadSha: string
  readonly intent?: "deploy" | "destroy"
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
        "Pull request is closed; reconciling by destroying any recorded preview stage."
    }
  }
  if (input.intent === "destroy") {
    return {
      action: "skip-reopened",
      reason:
        "Pull request reopened before close teardown acquired the lock; skipping teardown so the reopen deploy reconciles."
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
  readonly prState: "open" | "closed" | "not_found"
  readonly stageExistsInState: boolean
}): PreviewDestroyDecision => {
  if (!input.isSameRepo) {
    return {
      action: "skip-fork",
      reason: "Skipping preview destroy for non-same-repository pull request."
    }
  }
  if (input.prState === "open") {
    return {
      action: "skip-open",
      reason: "Pull request is currently open; skipping cleanup."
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
    reason: `Pull request is ${input.prState} and preview stage exists in state; destroying.`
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

export interface SweepCandidateSelection {
  readonly candidates: ReadonlyArray<number>
  readonly hasCandidates: boolean
  readonly totalEligible: number
  readonly truncated: boolean
  readonly skippedGraceCount: number
}

/**
 * Selects up to `maxBatchSize` (default 250, strictly under GitHub's 256-job
 * matrix cap) orphaned PR numbers sorted ascending, skipping closed PRs whose
 * `closedAt` is newer than `minClosedAgeMinutes` so active close-then-reopen
 * bursts settle before scheduled sweeps enter the per-PR queue (R3-3).
 */
export const selectSweepCandidates = (input: {
  readonly stages: ReadonlyArray<PreviewStageRecord>
  readonly lookups: ReadonlyMap<
    number,
    { readonly status: LivePrStatus; readonly closedAt: string | null }
  >
  readonly minClosedAgeMinutes: number
  readonly nowMs?: number
  readonly maxBatchSize?: number
}): SweepCandidateSelection => {
  const nowMs = input.nowMs ?? Date.now()
  const maxBatchSize = input.maxBatchSize ?? MAX_SWEEP_BATCH_SIZE
  const minAgeMs = Math.max(0, input.minClosedAgeMinutes) * 60_000

  const eligible: Array<number> = []
  let skippedGraceCount = 0

  const sorted = [...input.stages].sort((a, b) => a.prNumber - b.prNumber)
  for (const record of sorted) {
    const info = input.lookups.get(record.prNumber)
    if (info === undefined || info.status === "open") continue
    if (info.status === "not_found") {
      eligible.push(record.prNumber)
      continue
    }
    if (minAgeMs > 0) {
      const closedMs =
        info.closedAt !== null ? Date.parse(info.closedAt) : Number.NaN
      if (Number.isNaN(closedMs) || nowMs - closedMs < minAgeMs) {
        skippedGraceCount++
        continue
      }
    }
    eligible.push(record.prNumber)
  }

  const candidates = eligible.slice(0, maxBatchSize)
  return {
    candidates,
    hasCandidates: candidates.length > 0,
    totalEligible: eligible.length,
    truncated: eligible.length > candidates.length,
    skippedGraceCount
  }
}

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

/**
 * Detects Alchemy's `State/Tree.ts` error when a bootstrapped state store
 * contains no registered stack path yet (`error: <stackName>: path does not exist`).
 */
export const isAbsentStackPathError = (
  output: string,
  stackName: string = DEFAULT_STACK_NAME
): boolean =>
  output.includes(`${stackName}: path does not exist`) ||
  output.includes(`path does not exist: ${stackName}`)

export type StateRootClassification =
  | { readonly status: "stack-present" }
  | { readonly status: "absent-stack" }
  | { readonly status: "missing-store" }
  | { readonly status: "error"; readonly reason: string }

/**
 * Classifies the root `alchemy state list --backend cloudflare --name <store> --no-input`
 * result into four distinct outcomes: missing-store, absent-stack (initialized
 * empty store with zero registered stacks), stack-present, or fatal error.
 */
export const classifyStateRootList = (input: {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly storeWorkerName: string
  readonly stackName?: string
}): StateRootClassification => {
  const stackName = input.stackName ?? DEFAULT_STACK_NAME
  if (input.exitCode === 0) {
    const stacks = input.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^\/+|\/+$/g, ""))
      .filter((line) => line.length > 0)
    return stacks.includes(stackName)
      ? { status: "stack-present" }
      : { status: "absent-stack" }
  }
  const combined = `${input.stdout}\n${input.stderr}`.trim()
  if (isStateStoreMissingError(combined, input.storeWorkerName)) {
    return { status: "missing-store" }
  }
  return {
    status: "error",
    reason:
      combined.length > 0
        ? combined
        : `alchemy state list exited with status ${input.exitCode}`
  }
}

export interface CommandOutput {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export type RecordedStagesOutcome =
  | {
      readonly status: "missing-store" | "absent-stack" | "stack-present"
      readonly stages: ReadonlyArray<PreviewStageRecord>
    }
  | { readonly status: "error"; readonly reason: string }

/**
 * Shared root-first state-store stage lister (R2-3). Lists the store root first
 * so an initialized empty store with zero previews cleanly returns
 * `absent-stack` instead of failing on `EffectUiExtraPlayground: path does not exist`.
 */
export const listRecordedPreviewStages = async (options: {
  readonly storeWorkerName: string
  readonly stackName?: string
  readonly runCommand: (args: ReadonlyArray<string>) => Promise<CommandOutput>
}): Promise<RecordedStagesOutcome> => {
  const stackName = options.stackName ?? DEFAULT_STACK_NAME
  const rootRes = await options.runCommand([
    "alchemy",
    "state",
    "list",
    "--backend",
    "cloudflare",
    "--name",
    options.storeWorkerName,
    "--no-input"
  ])

  const rootClass = classifyStateRootList({
    exitCode: rootRes.exitCode,
    stdout: rootRes.stdout,
    stderr: rootRes.stderr,
    storeWorkerName: options.storeWorkerName,
    stackName
  })

  if (rootClass.status === "missing-store") {
    return { status: "missing-store", stages: [] }
  }
  if (rootClass.status === "absent-stack") {
    return { status: "absent-stack", stages: [] }
  }
  if (rootClass.status === "error") {
    return rootClass
  }

  const stackRes = await options.runCommand([
    "alchemy",
    "state",
    "list",
    stackName,
    "--backend",
    "cloudflare",
    "--name",
    options.storeWorkerName,
    "--no-input"
  ])
  if (stackRes.exitCode !== 0) {
    const combined = `${stackRes.stdout}\n${stackRes.stderr}`.trim()
    if (isAbsentStackPathError(combined, stackName)) {
      return { status: "absent-stack", stages: [] }
    }
    if (isStateStoreMissingError(combined, options.storeWorkerName)) {
      return { status: "missing-store", stages: [] }
    }
    return {
      status: "error",
      reason:
        combined.length > 0
          ? combined
          : `alchemy state list ${stackName} exited with status ${stackRes.exitCode}`
    }
  }

  return {
    status: "stack-present",
    stages: parsePreviewStagesFromStateList(stackRes.stdout, stackName)
  }
}

export type GitHubPrLookupResult =
  | {
      readonly ok: true
      readonly status: "open" | "closed"
      readonly closedAt: string | null
      readonly headSha: string
      readonly headRepoFullName: string
    }
  | {
      readonly ok: true
      readonly status: "not_found"
      readonly closedAt: null
      readonly headSha: ""
      readonly headRepoFullName: ""
    }
  | { readonly ok: false; readonly httpStatus: number; readonly error: string }

const GitHubPrSchema = Schema.Struct({
  state: Schema.Literals(["open", "closed"]),
  closed_at: Schema.optional(Schema.NullOr(Schema.String)),
  head: Schema.Struct({
    sha: Schema.String,
    repo: Schema.NullOr(
      Schema.Struct({
        full_name: Schema.String
      })
    )
  })
})

/**
 * Strictly separates HTTP 200 and genuine HTTP 404 from 401/403/429/5xx so an
 * authentication, permission, or server error is NEVER treated as a missing PR.
 */
export const classifyGitHubPrResponse = (input: {
  readonly statusCode: number
  readonly body: string
}): GitHubPrLookupResult => {
  if (input.statusCode === 404) {
    return {
      ok: true,
      status: "not_found",
      closedAt: null,
      headSha: "",
      headRepoFullName: ""
    }
  }
  if (input.statusCode !== 200) {
    return {
      ok: false,
      httpStatus: input.statusCode,
      error: `GitHub API returned HTTP ${input.statusCode} (refusing to treat auth/server error as missing PR): ${input.body.slice(0, 300)}`
    }
  }
  try {
    // oxlint-disable-next-line anti-slop/require-excess-property-error -- GitHub PR payload contains many fields beyond state, closed_at, and head
    const parsed = Schema.decodeUnknownSync(GitHubPrSchema)(
      JSON.parse(input.body)
    )
    return {
      ok: true,
      status: parsed.state,
      closedAt: parsed.closed_at ?? null,
      headSha: parsed.head.sha,
      headRepoFullName: parsed.head.repo?.full_name ?? ""
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      httpStatus: input.statusCode,
      error: `Failed to parse GitHub PR payload: ${msg}`
    }
  }
}

export const fetchLivePrState = async (options: {
  readonly repo: string
  readonly prNumber: number
  readonly token: string
  readonly apiBaseUrl?: string
  readonly fetchImpl?: typeof fetch
}): Promise<GitHubPrLookupResult> => {
  const fetchImpl = options.fetchImpl ?? fetch
  const base = (options.apiBaseUrl ?? "https://api.github.com").replace(
    /\/$/,
    ""
  )
  const response = await fetchImpl(
    `${base}/repos/${options.repo}/pulls/${options.prNumber}`,
    {
      headers: {
        authorization: `Bearer ${options.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28"
      }
    }
  )
  const body = await response.text()
  return classifyGitHubPrResponse({ statusCode: response.status, body })
}

export interface WorkflowRunMeta {
  readonly id: number
  readonly path: string
  readonly event: string
  readonly conclusion: string | null
  readonly head_sha: string
  readonly head_branch: string | null
  readonly head_repository: { readonly full_name: string } | null
  readonly pull_requests: ReadonlyArray<{ readonly number: number }>
}

export interface PullRequestSummary {
  readonly number: number
  readonly state: "open" | "closed"
  readonly head: {
    readonly sha: string
    readonly ref: string
    readonly repo: { readonly full_name: string } | null
  }
}

export interface WorkflowArtifactSummary {
  readonly id: number
  readonly name: string
  readonly expired: boolean
  readonly size_in_bytes: number
}

export type ResolvedWorkflowRunPreview =
  | {
      readonly shouldProceed: true
      readonly intent: "deploy"
      readonly prNumber: number
      readonly headSha: string
      readonly artifactId: number
      readonly artifactSizeBytes: number
      readonly reason: string
    }
  | {
      readonly shouldProceed: true
      readonly intent: "destroy"
      readonly prNumber: number
      readonly headSha: string
      readonly artifactId: ""
      readonly reason: string
    }
  | { readonly shouldProceed: false; readonly reason: string }

/**
 * Strictly binds the upstream workflow path and derives exactly one same-repo
 * PR from GitHub's `workflow_run.pull_requests` association (never guessing a
 * different PR by SHA or branch name, R3-1). For closed PRs, emits
 * `intent: "destroy"` without requiring an uploaded artifact so PR-close
 * teardown runs immediately over `workflow_run` without `pull_request_target`.
 * For open PRs, requires exact live `head.sha` parity and rejects over-limit
 * artifact metadata before transfer (R3-2).
 */
export const resolveWorkflowRunPreview = (input: {
  readonly repository: string
  readonly run: WorkflowRunMeta
  readonly pulls: ReadonlyArray<PullRequestSummary>
  readonly artifacts: ReadonlyArray<WorkflowArtifactSummary>
  readonly expectedWorkflowPath?: string
  readonly expectedArtifactName?: string
  readonly maxArchiveBytes?: number
}): ResolvedWorkflowRunPreview => {
  const expectedWorkflowPath =
    input.expectedWorkflowPath ?? PREVIEW_BUILD_WORKFLOW_PATH
  const expectedArtifactName =
    input.expectedArtifactName ?? PREVIEW_ARTIFACT_NAME
  const maxArchiveBytes = input.maxArchiveBytes ?? MAX_ARCHIVE_BYTES

  if (input.run.path !== expectedWorkflowPath) {
    return {
      shouldProceed: false,
      reason: `Refusing workflow_run ${input.run.id} from unexpected workflow path '${input.run.path}' (expected '${expectedWorkflowPath}').`
    }
  }
  if (input.run.event !== "pull_request") {
    return {
      shouldProceed: false,
      reason: `Skipping workflow_run with event '${input.run.event}' (expected 'pull_request').`
    }
  }
  if (input.run.conclusion !== "success") {
    return {
      shouldProceed: false,
      reason: `Skipping workflow_run ${input.run.id} with conclusion '${input.run.conclusion ?? "null"}'.`
    }
  }
  if (input.run.head_repository?.full_name !== input.repository) {
    return {
      shouldProceed: false,
      reason: `Refusing workflow_run ${input.run.id} from non-same-repository head '${input.run.head_repository?.full_name ?? "<none>"}'.`
    }
  }
  if (input.run.head_sha.length === 0) {
    return {
      shouldProceed: false,
      reason: `Skipping workflow_run ${input.run.id} with empty head_sha.`
    }
  }

  // R3-1: for open PR deploys, derive strictly from GitHub's pull_requests association.
  // When a PR is closed/merged, GitHub's REST API clears workflow_run.pull_requests to [].
  // In that 0-association case, allow ONLY a uniquely identified closed same-repo PR
  // matching run.head_sha to proceed with intent: "destroy" (never "deploy").
  if (input.run.pull_requests.length === 0) {
    const sameRepoByHead = input.pulls.filter(
      (pr) =>
        pr.head.repo?.full_name === input.repository &&
        pr.head.sha === input.run.head_sha
    )
    if (
      sameRepoByHead.length === 1 &&
      sameRepoByHead[0] !== undefined &&
      sameRepoByHead[0].state === "closed"
    ) {
      return {
        shouldProceed: true,
        intent: "destroy",
        prNumber: sameRepoByHead[0].number,
        headSha: input.run.head_sha,
        artifactId: "",
        reason: `Resolved closed same-repo PR #${sameRepoByHead[0].number} via commit lookup after GitHub cleared workflow_run.pull_requests on close.`
      }
    }
    return {
      shouldProceed: false,
      reason: `Skipping workflow_run ${input.run.id}: expected exactly 1 associated PR, received 0 (unique closed commit match not found).`
    }
  }
  if (input.run.pull_requests.length !== 1) {
    return {
      shouldProceed: false,
      reason: `Skipping workflow_run ${input.run.id}: expected exactly 1 associated PR, received ${input.run.pull_requests.length}.`
    }
  }

  const associatedNumber = input.run.pull_requests[0]?.number
  if (associatedNumber === undefined) {
    return {
      shouldProceed: false,
      reason: `Skipping workflow_run ${input.run.id}: missing associated PR number.`
    }
  }

  const matchedPr = input.pulls.find((pr) => pr.number === associatedNumber)
  if (matchedPr === undefined) {
    return {
      shouldProceed: false,
      reason: `Associated PR #${associatedNumber} for workflow_run ${input.run.id} was not found.`
    }
  }
  if (matchedPr.head.repo?.full_name !== input.repository) {
    return {
      shouldProceed: false,
      reason: `Refusing associated PR #${associatedNumber}: head repository '${matchedPr.head.repo?.full_name ?? "<none>"}' does not match '${input.repository}'.`
    }
  }

  if (matchedPr.state === "closed") {
    return {
      shouldProceed: true,
      intent: "destroy",
      prNumber: matchedPr.number,
      headSha: input.run.head_sha,
      artifactId: "",
      reason: `Resolved closed same-repo PR #${matchedPr.number} for immediate preview teardown.`
    }
  }

  if (matchedPr.head.sha !== input.run.head_sha) {
    return {
      shouldProceed: false,
      reason: `Skipping stale workflow_run ${input.run.id} for PR #${associatedNumber}: run head ${input.run.head_sha} no longer matches live PR head ${matchedPr.head.sha}.`
    }
  }

  const artifact = input.artifacts.find(
    (item) => item.name === expectedArtifactName && !item.expired
  )
  if (artifact === undefined) {
    return {
      shouldProceed: false,
      reason: `Workflow run ${input.run.id} has no unexpired '${expectedArtifactName}' artifact.`
    }
  }

  // R3-2: reject zero-byte or over-limit artifact metadata before download transfer.
  if (
    !Number.isSafeInteger(artifact.size_in_bytes) ||
    artifact.size_in_bytes <= 0 ||
    artifact.size_in_bytes > maxArchiveBytes
  ) {
    return {
      shouldProceed: false,
      reason: `Refusing artifact ${artifact.id}: size_in_bytes ${artifact.size_in_bytes} is outside allowed range 1..${maxArchiveBytes}.`
    }
  }

  return {
    shouldProceed: true,
    intent: "deploy",
    prNumber: matchedPr.number,
    headSha: input.run.head_sha,
    artifactId: artifact.id,
    artifactSizeBytes: artifact.size_in_bytes,
    reason: `Resolved trusted same-repo PR #${matchedPr.number} (sha=${input.run.head_sha}, artifact=${artifact.id}, size=${artifact.size_in_bytes}).`
  }
}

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

const WorkflowRunPayloadSchema = Schema.Struct({
  id: Schema.Finite,
  path: Schema.String,
  event: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  head_sha: Schema.String,
  head_branch: Schema.NullOr(Schema.String),
  head_repository: Schema.NullOr(Schema.Struct({ full_name: Schema.String })),
  pull_requests: Schema.optional(
    Schema.Array(Schema.Struct({ number: Schema.Finite }))
  )
})

const PullSummarySchema = Schema.Struct({
  number: Schema.Finite,
  state: Schema.Literals(["open", "closed"]),
  head: Schema.Struct({
    sha: Schema.String,
    ref: Schema.String,
    repo: Schema.NullOr(Schema.Struct({ full_name: Schema.String }))
  })
})

const ArtifactsListSchema = Schema.Struct({
  artifacts: Schema.Array(
    Schema.Struct({
      id: Schema.Finite,
      name: Schema.String,
      expired: Schema.Boolean,
      size_in_bytes: Schema.Finite
    })
  )
})

const runBunSubprocess = async (
  args: ReadonlyArray<string>
): Promise<CommandOutput> => {
  const proc = Bun.spawn(["bun", ...args], {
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

const getFlag = (argv: ReadonlyArray<string>, name: string): string => {
  const idx = argv.indexOf(name)
  const value = idx >= 0 ? argv[idx + 1] : undefined
  if (value === undefined) {
    throw new Error(`Missing required flag: ${name}`)
  }
  return value
}

const getOptionalFlag = (
  argv: ReadonlyArray<string>,
  name: string
): string | undefined => {
  const idx = argv.indexOf(name)
  return idx >= 0 ? argv[idx + 1] : undefined
}

const requireEnv = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

const githubGetJson = async (url: string, token: string): Promise<unknown> => {
  const res = await fetch(url, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28"
    }
  })
  const body = await res.text()
  if (res.status !== 200) {
    throw new Error(
      `GitHub API GET ${url} returned HTTP ${res.status}: ${body.slice(0, 300)}`
    )
  }
  return JSON.parse(body)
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
      const intentRaw = getOptionalFlag(rest, "--intent") ?? "deploy"
      if (intentRaw !== "deploy" && intentRaw !== "destroy") {
        throw new Error(`Invalid --intent: ${intentRaw}`)
      }
      const decision = decidePreviewDeploy({
        isSameRepo: getFlag(rest, "--same-repo") === "true",
        prState: stateRaw,
        builtHeadSha: getFlag(rest, "--built-head-sha"),
        liveHeadSha: getFlag(rest, "--live-head-sha"),
        intent: intentRaw
      })
      console.log(JSON.stringify(decision))
    } else if (command === "preview-destroy") {
      const stateRaw = getFlag(rest, "--pr-state")
      if (
        stateRaw !== "open" &&
        stateRaw !== "closed" &&
        stateRaw !== "not_found"
      ) {
        throw new Error(`Invalid --pr-state: ${stateRaw}`)
      }
      const decision = decidePreviewDestroy({
        isSameRepo: getFlag(rest, "--same-repo") === "true",
        prState: stateRaw,
        stageExistsInState: getFlag(rest, "--stage-exists") === "true"
      })
      console.log(JSON.stringify(decision))
    } else if (command === "list-stages") {
      const storeWorkerName = getFlag(rest, "--worker-name")
      const outcome = await listRecordedPreviewStages({
        storeWorkerName,
        runCommand: runBunSubprocess
      })
      if (outcome.status === "error") {
        console.error(`STATE_LIST_ERROR: ${outcome.reason}`)
        process.exit(1)
      }
      console.log(JSON.stringify(outcome))
    } else if (command === "discover-sweep") {
      const repo = getFlag(rest, "--repo")
      const storeWorkerName = getFlag(rest, "--worker-name")
      const graceRaw = getOptionalFlag(rest, "--min-closed-age-minutes") ?? "0"
      const minClosedAgeMinutes = Number(graceRaw)
      if (!Number.isFinite(minClosedAgeMinutes) || minClosedAgeMinutes < 0) {
        throw new Error(`Invalid --min-closed-age-minutes: ${graceRaw}`)
      }
      const token = requireEnv("GH_TOKEN")
      const outcome = await listRecordedPreviewStages({
        storeWorkerName,
        runCommand: runBunSubprocess
      })
      if (outcome.status === "error") {
        console.error(`STATE_LIST_ERROR: ${outcome.reason}`)
        process.exit(1)
      }
      const lookups = new Map<
        number,
        { readonly status: LivePrStatus; readonly closedAt: string | null }
      >()
      for (const stage of outcome.stages) {
        const res = await fetchLivePrState({
          repo,
          prNumber: stage.prNumber,
          token
        })
        if (!res.ok) {
          console.error(`GITHUB_PR_ERROR: ${res.error}`)
          process.exit(1)
        }
        lookups.set(stage.prNumber, {
          status: res.status,
          closedAt: res.closedAt
        })
      }
      const selection = selectSweepCandidates({
        stages: outcome.stages,
        lookups,
        minClosedAgeMinutes
      })
      console.log(
        JSON.stringify({
          stateStatus: outcome.status,
          ...selection
        })
      )
    } else if (command === "live-pr") {
      const repo = getFlag(rest, "--repo")
      const prNumber = Number(getFlag(rest, "--pr"))
      if (!Number.isSafeInteger(prNumber) || prNumber <= 0) {
        throw new Error(`Invalid --pr number: ${prNumber}`)
      }
      const token = requireEnv("GH_TOKEN")
      const result = await fetchLivePrState({ repo, prNumber, token })
      if (!result.ok) {
        console.error(`GITHUB_PR_ERROR: ${result.error}`)
        process.exit(1)
      }
      console.log(JSON.stringify(result))
    } else if (command === "resolve-run") {
      const repo = getFlag(rest, "--repo")
      const runId = Number(getFlag(rest, "--run-id"))
      if (!Number.isSafeInteger(runId) || runId <= 0) {
        throw new Error(`Invalid --run-id: ${runId}`)
      }
      const token = requireEnv("GH_TOKEN")
      // oxlint-disable-next-line anti-slop/require-excess-property-error -- GitHub API response contains extra fields
      const runRaw = Schema.decodeUnknownSync(WorkflowRunPayloadSchema)(
        await githubGetJson(
          `https://api.github.com/repos/${repo}/actions/runs/${runId}`,
          token
        )
      )
      const associatedPrs = runRaw.pull_requests ?? []
      const pulls: Array<PullRequestSummary> = []
      if (associatedPrs.length === 1 && associatedPrs[0] !== undefined) {
        const prNum = associatedPrs[0].number
        const prRes = await fetch(
          `https://api.github.com/repos/${repo}/pulls/${prNum}`,
          {
            headers: {
              authorization: `Bearer ${token}`,
              accept: "application/vnd.github+json",
              "x-github-api-version": "2022-11-28"
            }
          }
        )
        const prBody = await prRes.text()
        if (prRes.status === 200) {
          pulls.push(
            // oxlint-disable-next-line anti-slop/require-excess-property-error -- GitHub API response contains extra fields
            Schema.decodeUnknownSync(PullSummarySchema)(JSON.parse(prBody))
          )
        } else if (prRes.status !== 404) {
          throw new Error(
            `GitHub API GET /repos/${repo}/pulls/${prNum} returned HTTP ${prRes.status}: ${prBody.slice(0, 300)}`
          )
        }
      } else if (associatedPrs.length === 0 && runRaw.head_sha.length > 0) {
        // GitHub clears workflow_run.pull_requests to [] once a PR closes/merges;
        // query the commit's associated PRs so closed-PR teardown can resolve uniquely.
        // oxlint-disable-next-line anti-slop/require-excess-property-error -- GitHub API response contains extra fields
        const commitPulls = Schema.decodeUnknownSync(
          Schema.Array(PullSummarySchema)
        )(
          await githubGetJson(
            `https://api.github.com/repos/${repo}/commits/${runRaw.head_sha}/pulls?per_page=100`,
            token
          )
        )
        pulls.push(...commitPulls)
      }
      // oxlint-disable-next-line anti-slop/require-excess-property-error -- GitHub API response contains extra fields
      const artifactsPayload = Schema.decodeUnknownSync(ArtifactsListSchema)(
        await githubGetJson(
          `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`,
          token
        )
      )
      const resolved = resolveWorkflowRunPreview({
        repository: repo,
        run: {
          ...runRaw,
          pull_requests: associatedPrs
        },
        pulls,
        artifacts: artifactsPayload.artifacts
      })
      console.log(JSON.stringify(resolved))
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
    } else {
      throw new Error(
        `Unknown subcommand '${command ?? ""}'. Expected prod | preview-deploy | preview-destroy | list-stages | discover-sweep | live-pr | resolve-run | find-comment`
      )
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`RECONCILE_ERROR: ${message}`)
    process.exit(1)
  }
}
