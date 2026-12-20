import { expect, it } from "vite-plus/test"
import { cn } from "@/lib/utils"

it("lets the last spacing utility override the default", () => {
  expect(cn("p-2", "p-4")).toBe("p-4")
})
