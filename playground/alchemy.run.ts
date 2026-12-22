import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

const STACK_NAME = "EffectUiExtraPlayground"
export const PRODUCTION_STAGE = "prod"
const PRODUCTION_WORKER_NAME = "effect-ui-extra-playground"
export const PRODUCTION_DOMAIN = "effect-ui-extra.maximilianfabian.dev"
const PRODUCTION_ZONE = "maximilianfabian.dev"
export const PRODUCTION_STATE_STORE_WORKER_NAME =
  "effect-ui-extra-playground-state"

export default Alchemy.Stack(
  STACK_NAME,
  {
    providers: Cloudflare.providers(),
    // The Worker's name and domain are fixed, so another stage would replace
    // production. Every Alchemy command opens the state store, so refuse here.
    state: Layer.unwrap(
      Effect.flatMap(Alchemy.Stage, (stage) =>
        stage === PRODUCTION_STAGE
          ? Effect.succeed(
              Cloudflare.state({
                workerName: PRODUCTION_STATE_STORE_WORKER_NAME
              })
            )
          : Effect.die(
              new Error(
                `The playground has only the '${PRODUCTION_STAGE}' stage, not '${stage}'.`
              )
            )
      )
    )
  },
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker("Playground", {
      name: PRODUCTION_WORKER_NAME,
      domain: {
        name: PRODUCTION_DOMAIN,
        zoneName: PRODUCTION_ZONE
      },
      workersDev: false,
      assets: {
        directory: "./dist",
        htmlHandling: "auto-trailing-slash",
        notFoundHandling: "none"
      }
    }).pipe(Alchemy.RemovalPolicy.protect())

    return {
      stage: PRODUCTION_STAGE,
      url: worker.url
    }
  })
)
