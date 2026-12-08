import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"

export const PRODUCTION_STAGE = "prod"
export const PRODUCTION_WORKER_NAME = "effect-ui-extra-playground"
export const PRODUCTION_DOMAIN = "effect-ui-extra.maximilianfabian.dev"
export const PRODUCTION_ZONE = "maximilianfabian.dev"
export const STATE_STORE_WORKER_NAME = "effect-ui-extra-playground-state"

export default Alchemy.Stack(
  "EffectUiExtraPlayground",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state({
      workerName: STATE_STORE_WORKER_NAME
    })
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage
    const isProd = stage === PRODUCTION_STAGE

    const worker = yield* Cloudflare.Worker("Playground", {
      ...(isProd
        ? {
            name: PRODUCTION_WORKER_NAME,
            domain: {
              name: PRODUCTION_DOMAIN,
              zoneName: PRODUCTION_ZONE
            }
          }
        : {}),
      assets: {
        directory: "./dist",
        htmlHandling: "auto-trailing-slash",
        notFoundHandling: "none"
      }
    }).pipe(Alchemy.RemovalPolicy.protect(isProd))

    return {
      stage,
      url: worker.url
    }
  })
)
