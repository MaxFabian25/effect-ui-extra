import { bunVitest } from "effect-config/vitest"
import { defineConfig, normalizePath } from "vite-plus"

const playground = `${normalizePath(import.meta.dirname)}/playground/`

export default defineConfig(
  bunVitest({
    envDir: false,
    envPrefix: [],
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
    oxc: { include: /\.([cm]?ts|[jt]sx)$/ }
  })
)
