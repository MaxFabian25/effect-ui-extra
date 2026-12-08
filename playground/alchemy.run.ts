import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

export const STACK_NAME = "EffectUiExtraPlayground"
export const PRODUCTION_STAGE = "prod"
export const PRODUCTION_WORKER_NAME = "effect-ui-extra-playground"
export const PRODUCTION_DOMAIN = "effect-ui-extra.maximilianfabian.dev"
export const PRODUCTION_ZONE = "maximilianfabian.dev"
export const PRODUCTION_STATE_STORE_WORKER_NAME =
  "effect-ui-extra-playground-state"
export const PREVIEW_STATE_STORE_WORKER_NAME =
  "effect-ui-extra-playground-preview-state"

export const stateStoreWorkerNameForStage = (stage: string): string =>
  stage === PRODUCTION_STAGE
    ? PRODUCTION_STATE_STORE_WORKER_NAME
    : PREVIEW_STATE_STORE_WORKER_NAME

export default Alchemy.Stack(
  STACK_NAME,
  {
    providers: Cloudflare.providers(),
    state: Layer.unwrap(
      Effect.map(Alchemy.Stage, (stage) =>
        Cloudflare.state({
          workerName: stateStoreWorkerNameForStage(stage)
        })
      )
    )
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
            },
            workersDev: false
          }
        : {
            workersDev: true
          }),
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
