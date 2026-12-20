import { defineConfig, normalizePath } from "vite-plus"

const bunTests = "**/*[._]{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}".replace(
  /[a-z]/g,
  (letter) => `[${letter}${letter.toUpperCase()}]`
)

const playground = `${normalizePath(import.meta.dirname)}/playground/`

export default defineConfig({
  envDir: false,
  plugins: [
    {
      name: "playground-imports",
      resolveId(id, importer, options) {
        if (id.startsWith("@/") && importer?.startsWith(playground)) {
          const source = playground + "src/" + id.slice(2)
          return this.resolve(source, importer, options)
        }
      }
    }
  ],
  oxc: { include: /\.([cm]?ts|[jt]sx)$/ },
  test: {
    env: { NODE_ENV: process.env["BUN_TEST_CALLER_MODE"] ?? "test" },
    execArgv: ["--no-env-file"],
    include: [bunTests],
    exclude: ["**/node_modules/**", "**/.*/**"],
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
})
