import { expect, it } from "vite-plus/test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

// Dependabot rewrites bun.lock without these fields, and Bun does not put them back. Without `libc`, a Linux install
// also fetches every musl package, about 145 MB that nothing uses. To repair the file, take bun.lock from before the
// update and run `bun install --lockfile-only`.
it("bun.lock says which packages are for musl and which run an install script", () => {
  const lock = readFileSync(resolve(import.meta.dirname, "../../bun.lock"), {
    encoding: "utf8"
  })
  const musl = lock.split("\n").filter((line) => /^ +"[^"]*-musl"/.test(line))
  expect(musl.length).toBeGreaterThan(0)
  expect(musl.filter((line) => !line.includes('"libc": "musl"'))).toEqual([])
  expect(lock).toContain('"hasInstallScript": true')
})
