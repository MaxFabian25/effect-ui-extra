import { expect, it } from "@effect/vitest"
import { Clock, Effect, Fiber } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { deployFaults } from "../scripts/check-deploy.ts"

const SITE = "https://playground.test"
const ASSET = "/assets/index-AbCd1234.js"
const BUILT = `<html><script type="module" src="${ASSET}"></script>æ</html>`
const HTML = { "content-type": "text/html; charset=utf-8" }
const YEAR = { "cache-control": "public, max-age=31536000, immutable" }

type Name = "HEAD /" | "GET /" | "HEAD asset"
type Answers = Readonly<Record<Name, () => Response | Promise<Response>>>

const right: Answers = {
  "HEAD /": () => new Response(null, { headers: HTML }),
  "GET /": () => new Response(BUILT, { headers: HTML }),
  "HEAD asset": () => new Response(null, { headers: YEAR })
}
const isName = (name: string): name is Name => name in right

/** Checks a site with these answers, on a clock that moves only while the check waits. */
const check = Effect.fnUntraced(function* (
  changed: Partial<Answers>,
  built: string = BUILT
) {
  const asked: Array<string> = []
  const answers = { ...right, ...changed }
  const answer = (
    input: unknown,
    init?: { readonly method?: string; readonly redirect?: string }
  ) => {
    const { pathname } = new URL(String(input))
    expect(init?.redirect).toBe("manual")
    const name = `${init?.method ?? "GET"} ${pathname === ASSET ? "asset" : pathname}`
    asked.push(name)
    if (!isName(name)) throw new Error(`unexpected ${name}`)
    return Promise.resolve(answers[name]())
  }
  const start = yield* Clock.currentTimeMillis
  const fiber = yield* Effect.forkChild(
    deployFaults(SITE, built).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.Fetch,
        Object.assign(answer, { preconnect: () => {} })
      )
    )
  )
  while (fiber.pollUnsafe() === undefined) {
    yield* TestClock.adjust("1 second")
    yield* TestClock.withLive(Effect.sleep("1 millis"))
  }
  const faults = yield* Fiber.join(fiber)
  const seconds = ((yield* Clock.currentTimeMillis) - start) / 1000
  return { faults: faults.map(({ message }) => message), asked, seconds }
})

it.effect("a page that serves this build passes after three requests", () =>
  Effect.gen(function* () {
    const { asked, faults } = yield* check({})
    expect(faults).toEqual([])
    expect(asked.sort()).toEqual(["GET /", "HEAD /", "HEAD asset"])
  })
)

const status = (code: number, headers?: Record<string, string>) => () =>
  new Response(null, { status: code, headers: headers ?? {} })
const cached = (value: string) => () =>
  new Response(null, { headers: { "cache-control": value } })

it.effect.each<readonly [Name, string, Answers[Name], string]>([
  ["HEAD /", "a 404", status(404), "answered 404"],
  [
    "HEAD /",
    "JSON",
    () => Response.json({}),
    "has content-type application/json"
  ],
  ["GET /", "a 500", status(500), "answered 500"],
  [
    "GET /",
    "JSON",
    () => Response.json({}),
    "has content-type application/json"
  ],
  ["GET /", "a redirect", status(301, { location: "/x" }), "answered 301"],
  [
    "GET /",
    "another page",
    () => new Response("<p>x", { headers: HTML }),
    "serves another page"
  ],
  [
    "GET /",
    "a lost connection",
    () => Promise.reject(new Error("reset")),
    "failed: "
  ],
  [
    "GET /",
    "silence",
    () => Promise.withResolvers<Response>().promise,
    "gave no answer within 15 seconds"
  ],
  [
    "GET /",
    "headers without a body",
    () => new Response(new ReadableStream()),
    "gave no answer within 15 seconds"
  ],
  ["HEAD asset", "a 302", status(302, { location: "/x" }), "answered 302"],
  ["HEAD asset", "no cache header", status(200), "has cache-control missing"],
  [
    "HEAD asset",
    "a minute",
    cached("public, max-age=60, immutable"),
    "has cache-control public, max-age=60"
  ],
  [
    "HEAD asset",
    "no-store",
    cached(`${YEAR["cache-control"]}, no-store`),
    "has cache-control public"
  ]
])("%s with %s fails within about a minute", ([name, , answer, said]) =>
  Effect.gen(function* () {
    const { asked, faults, seconds } = yield* check({ [name]: answer })
    expect(faults).toEqual([
      expect.stringContaining(
        `${name.replace("asset", `${SITE}${ASSET}`).replace(/ \/$/, ` ${SITE}/`)} ${said}`
      )
    ])
    expect(asked.filter((one) => one === name).length).toBeGreaterThan(1)
    expect(asked).toHaveLength(asked.filter((one) => one === name).length + 2)
    expect(seconds).toBeGreaterThanOrEqual(45)
    expect(seconds).toBeLessThan(75)
  })
)

it.effect(
  "the old page, a 404 and a lost connection right after a deploy are waited out",
  () =>
    Effect.gen(function* () {
      const first = [
        () => new Response("<p>old", { headers: HTML }),
        status(404),
        () => Promise.reject(new Error("reset"))
      ]
      const { faults, seconds } = yield* check({
        "GET /": () => (first.shift() ?? right["GET /"])()
      })
      expect(faults).toEqual([])
      expect(seconds).toBeLessThan(15)
    })
)

it.effect("every fault is named, and a build without an asset is one", () =>
  Effect.gen(function* () {
    const { faults } = yield* check({
      "HEAD /": status(503),
      "HEAD asset": status(404)
    })
    expect(faults).toHaveLength(2)
    const { asked, faults: empty } = yield* check({}, "<p>empty")
    expect(empty).toEqual(["the build names no /assets/ file"])
    expect(asked).toEqual([])
  })
)

const command = async (cwd: string, ...args: ReadonlyArray<string>) => {
  const run = Bun.spawn(
    [
      "bun",
      resolve(import.meta.dirname, "../scripts/check-deploy.ts"),
      ...args
    ],
    { cwd, stdout: "pipe", stderr: "pipe" }
  )
  const [code, out, err] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text()
  ])
  return { code, out, err }
}

it.live(
  "the command compares the address with dist/ and says why it stops",
  () =>
    Effect.promise(async () => {
      const root = mkdtempSync(join(tmpdir(), "check-deploy-"))
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: ({ method, url }) =>
          new URL(url).pathname === ASSET
            ? right["HEAD asset"]()
            : method === "HEAD"
              ? right["HEAD /"]()
              : right["GET /"]()
      })
      try {
        const site = `http://127.0.0.1:${server.port}`
        expect(await command(root, site)).toEqual({
          code: 1,
          out: "",
          err: "No build in dist/. Run `bun run build` in playground/ first.\n"
        })
        mkdirSync(join(root, "dist"))
        writeFileSync(join(root, "dist/index.html"), BUILT)
        expect(await command(root, site)).toEqual({
          code: 0,
          out: `${site} serves this build.\n`,
          err: ""
        })
        const { code, err } = await command(root)
        expect({ code, err }).toEqual({
          code: 1,
          err: "Usage: bun scripts/check-deploy.ts <address>\n"
        })
      } finally {
        await server.stop(true)
        rmSync(root, { recursive: true, force: true })
      }
    })
)
