import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"
import { ForksPoolWorker } from "vite-plus/test/node"

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

const bunTests = "**/*[._]{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}".replace(
  /[a-z]/g,
  (letter) => `[${letter}${letter.toUpperCase()}]`
)

const callerMode = process.env["BUN_TEST_CALLER_MODE"]
const options = process.env["BUN_TEST_OPTIONS"]
// A one-shot preload can clear BUN_OPTIONS after Bun parses the file flags.
const directChoice =
  callerMode === undefined &&
  process.execArgv.some((arg) => /^--(?:no-)?env-file(?:=|$)/.test(arg))
const files = /(?:^|\s)["']?--(?:no-)?env-file(?:=|["']?(?:\s|$))/.test(
  options ?? ""
)
  ? []
  : ["--env-file=.env", "--env-file=.env.test", "--env-file=.env.test.local"]

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: {
    alias: [{ find: /^@\//, replacement: here("./src/") }]
  },
  build: {
    target: "esnext",
    outDir: "dist",
    emptyOutDir: true
  },
  server: {
    fs: { allow: [here("..")] }
  },
  ...(process.env["VITEST"]
    ? { envDir: false, envPrefix: [], oxc: { include: /\.([cm]?ts|[jt]sx)$/ } }
    : {}),
  test: {
    // test.env would overwrite changes made by Bun preloads.
    pool: {
      name: "bun",
      createPoolWorker(worker) {
        const env = { ...worker.env }
        if (callerMode !== undefined) {
          env["NODE_ENV"] = callerMode
          if (options === undefined) delete env["BUN_OPTIONS"]
          else env["BUN_OPTIONS"] = options
          delete env["BUN_TEST_OPTIONS"]
          delete env["BUN_TEST_CALLER_MODE"]
        }
        return new ForksPoolWorker({ ...worker, env })
      }
    },
    execArgv: directChoice ? ["--no-env-file"] : files,
    include: [bunTests],
    exclude: ["**/node_modules/**", "**/.*/**"],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
})
