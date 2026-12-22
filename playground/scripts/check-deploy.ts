// Checks that an address serves the playground that `bun run build` wrote to dist/: the page answers HEAD and GET as
// HTML, it is the built one, and its first asset may be cached for a year, as public/_headers says.
// Usage, in playground/: bun scripts/check-deploy.ts <address>
import { readFileSync } from "node:fs"
import { Console, Effect, Schedule, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import type { HttpClientError, HttpClientResponse } from "effect/http"

// The longest one request may take, its body included.
const REQUEST_LIMIT = "15 seconds"
// Cloudflare can take a while to serve a new version everywhere, and until then it may answer with the old page, a 404
// or an error. So each question is asked again until its answer is right or this time is up.
const ASK_AGAIN = Schedule.spaced("3 seconds").pipe(
  Schedule.upTo({ duration: "45 seconds" })
)
const CACHED_FOR_A_YEAR = "public, max-age=31536000, immutable"

type Answer = HttpClientResponse.HttpClientResponse

interface Question {
  readonly request: HttpClientRequest.HttpClientRequest
  /** What is wrong with an answer whose status is 200, if anything. */
  readonly fault: (
    answer: Answer
  ) => Effect.Effect<string | undefined, HttpClientError.HttpClientError>
}

export class DeployFault extends Schema.TaggedError<
  DeployFault,
  { readonly brand: unique symbol }
>()("DeployFault", { message: Schema.String }) {}

const typeFault = ({ headers }: Answer) =>
  /^text\/html\b/i.test(headers["content-type"] ?? "")
    ? undefined
    : `has content-type ${headers["content-type"] ?? "missing"}`

const ask = Effect.fnUntraced(function* ({ fault, request }: Question) {
  const client = yield* HttpClient.HttpClient
  const wrong = yield* client.execute(request).pipe(
    Effect.flatMap((answer) =>
      answer.status === 200
        ? fault(answer)
        : Effect.succeed(`answered ${answer.status}`)
    ),
    Effect.catch(({ message }) => Effect.succeed(`failed: ${message}`)),
    Effect.timeoutOrElse({
      duration: REQUEST_LIMIT,
      orElse: () => Effect.succeed(`gave no answer within ${REQUEST_LIMIT}`)
    })
  )
  if (wrong !== undefined)
    return yield* new DeployFault({
      message: `${request.method} ${request.url} ${wrong}`
    })
}, Effect.retry(ASK_AGAIN))

/** Every fault of the page at `site`, where `built` is the HTML of the build. */
export const deployFaults = Effect.fnUntraced(
  function* (site: string, built: string) {
    const asset = /"(\/assets\/[^"]+)"/.exec(built)?.[1]
    if (asset === undefined)
      return [new DeployFault({ message: "the build names no /assets/ file" })]
    const page = new URL("/", site)
    const questions: ReadonlyArray<Question> = [
      {
        request: HttpClientRequest.head(page),
        fault: (answer) => Effect.succeed(typeFault(answer))
      },
      {
        request: HttpClientRequest.get(page),
        fault: (answer) =>
          Effect.map(
            answer.text,
            (html) =>
              typeFault(answer) ??
              (html === built
                ? undefined
                : "serves another page than dist/index.html")
          )
      },
      {
        request: HttpClientRequest.head(new URL(asset, site)),
        fault: ({ headers: { "cache-control": value } }) =>
          Effect.succeed(
            value === CACHED_FOR_A_YEAR
              ? undefined
              : `has cache-control ${value ?? "missing"}`
          )
      }
    ]
    const [, faults] = yield* Effect.partition(questions, ask, {
      concurrency: "unbounded"
    })
    return faults
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
)

const main = Effect.gen(function* () {
  const site = Bun.argv[2]
  if (site === undefined || !URL.canParse(site))
    return yield* new DeployFault({
      message: "Usage: bun scripts/check-deploy.ts <address>"
    })
  const built = yield* Effect.try({
    try: () => readFileSync("dist/index.html", "utf8"),
    catch: () =>
      new DeployFault({
        message: "No build in dist/. Run `bun run build` in playground/ first."
      })
  })
  const faults = yield* deployFaults(site, built)
  if (faults.length)
    return yield* new DeployFault({
      message: faults.map(({ message }) => message).join("\n")
    })
  yield* Console.log(`${site} serves this build.`)
}).pipe(
  Effect.catch(({ message }) =>
    Effect.andThen(
      Console.error(message),
      Effect.sync(() => {
        process.exitCode = 1
      })
    )
  ),
  Effect.provide(FetchHttpClient.layer)
)

if (import.meta.main) await Effect.runPromise(main)
