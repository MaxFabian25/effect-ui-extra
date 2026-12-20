import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

const bunTests = "**/*[._]{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}".replace(
  /[a-z]/g,
  (letter) => `[${letter}${letter.toUpperCase()}]`
)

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
    ? { envDir: false, oxc: { include: /\.([cm]?ts|[jt]sx)$/ } }
    : {}),
  test: {
    env: { NODE_ENV: process.env["BUN_TEST_CALLER_MODE"] ?? "test" },
    execArgv: ["--no-env-file"],
    include: [bunTests],
    exclude: ["**/node_modules/**", "**/.*/**"],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
})
