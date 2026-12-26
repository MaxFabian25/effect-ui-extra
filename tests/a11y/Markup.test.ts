import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  auditMarkup,
  checkMarkup,
  MarkupViolationError
} from "../../src/a11y/index.js"

describe("checkMarkup / auditMarkup DOM integrity gate", () => {
  it.effect("passes clean accessible HTML with zero violations", () =>
    Effect.gen(function* () {
      const html = `
      <form>
        <label for="email">Email</label>
        <input id="email" type="email" aria-describedby="email-hint" />
        <p id="email-hint">We never share your email.</p>
        <button type="button" aria-controls="panel-1" aria-expanded="true">Toggle</button>
        <div id="panel-1" role="region" aria-labelledby="panel-title">
          <h2 id="panel-title">Details</h2>
          <a href="/help">Help</a>
        </div>
      </form>
    `
      expect(auditMarkup(html)).toEqual([])
      yield* checkMarkup(html)
    })
  )

  it.effect(
    "catches planted duplicate IDs, broken ARIA IDREFs, broken label-for, and nested interactive elements",
    () =>
      Effect.gen(function* () {
        const duplicate = `<div id="dup">A</div><span id="dup">B</span>`
        expect(auditMarkup(duplicate).map((v) => v.rule)).toEqual([
          "duplicate-id"
        ])

        const brokenAria = `<button aria-controls="missing-panel" aria-labelledby="missing-label">Go</button>`
        expect(auditMarkup(brokenAria).map((v) => v.rule)).toEqual([
          "broken-aria-ref",
          "broken-aria-ref"
        ])

        const brokenLabel = `<label for="ghost-input">Name</label><input id="real-input" />`
        expect(auditMarkup(brokenLabel).map((v) => v.rule)).toEqual([
          "broken-label-for"
        ])

        const nestedButton = `<button type="button">Outer <button type="button">Inner</button></button>`
        expect(auditMarkup(nestedButton).map((v) => v.rule)).toEqual([
          "nested-interactive"
        ])

        const nestedLink = `<button type="button"><a href="/docs">Docs</a></button>`
        expect(auditMarkup(nestedLink).map((v) => v.rule)).toEqual([
          "nested-interactive"
        ])

        const err = yield* Effect.flip(checkMarkup(nestedButton))
        expect(err).toBeInstanceOf(MarkupViolationError)
        expect(err.violations[0]?.rule).toBe("nested-interactive")
      })
  )

  it.each([
    [
      "two ids in one attribute",
      `<p id="a">A</p><p id="b">B</p><div role="group" aria-labelledby="a b"></div>`,
      []
    ],
    [
      "an id after a quoted >",
      `<button aria-controls="p">x</button><div class="[&>svg]:size-4" id="p"></div>`,
      []
    ],
    [
      "a duplicate id after a quoted >",
      `<div title="a>b" id="x"></div><div id='x'></div>`,
      ["duplicate-id"]
    ],
    [
      "a duplicate id after an unquoted value with an apostrophe",
      `<p title=it's id="z"></p><p id="z"></p>`,
      ["duplicate-id"]
    ],
    [
      "self-closing tags after a quoted value",
      `<button aria-label="x" /><a href="/a"><svg><path d="M0 0" /></svg></a><a href="/b">b</a>`,
      []
    ],
    [
      "tags as text in a textarea and a title",
      `<title><b id="a"></b></title><textarea placeholder="a>b" id="t"><div id="a"></div></textarea><label for="t">T</label><div id="a"></div>`,
      []
    ],
    [
      "a duplicate id between two self-closing titles",
      `<svg><title /><g id="a"></g><g id="a"></g><title>T</title></svg>`,
      ["duplicate-id"]
    ]
  ])("reads %s", (_, html, rules) => {
    expect(auditMarkup(html).map((v) => v.rule)).toEqual(rules)
  })
})
