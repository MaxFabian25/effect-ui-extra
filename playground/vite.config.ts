import tailwindcss from "@tailwindcss/vite"
import { bunVitest } from "effect-config/vitest"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite-plus"

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig(
  bunVitest({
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
    }
  })
)
