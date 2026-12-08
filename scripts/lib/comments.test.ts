import { describe, expect, test } from "bun:test"
import { findComments, sqlExecutableText, stripComments } from "./comments"

const strip = (path: string, src: string, publishedApi = false) =>
  stripComments(src, findComments(path, src, publishedApi))

describe("findComments", () => {
  test("should keep tool directives, license headers and shebangs while flagging prose", () => {
    const src = [
      "#!/usr/bin/env bun",
      "// Copyright 2026 Example",
      "// eslint-disable-next-line no-console -- debugging aid",
      "// @ts-expect-error untyped",
      '/// <reference types="vitest" />',
      "// INV-63-allow: closing menu",
      "const q = /* GraphQL */ `query { a }`",
      "// explains the loop",
      "const a = /* inline */ 1",
    ].join("\n")
    expect(findComments("x.ts", src, false).map((span) => span.text)).toEqual(["// explains the loop", "/* inline */"])
  })

  test("should keep TSDoc only on the exported API of a published package", () => {
    const src =
      "/** Public. */\nexport function a() {}\n/** Internal. */\nfunction b() {}\nexport interface C {\n  /** Field. */\n  d: string\n}\n"
    expect({
      published: findComments("x.ts", src, true).map((span) => span.text),
      internal: findComments("x.ts", src, false).map((span) => span.text),
    }).toEqual({
      published: ["/** Internal. */"],
      internal: ["/** Public. */", "/** Internal. */", "/** Field. */"],
    })
  })

  test("should keep JSDoc type annotations in JavaScript files", () => {
    expect(findComments("x.js", "/** @type {import('x').Y} */\nexport default {}\n", false)).toEqual([])
  })

  test("should not treat markers inside SQL strings or dollar-quoted bodies as comments", () => {
    const sql =
      "SELECT '--not' AS a; -- real\nCREATE FUNCTION f() RETURNS int AS $$ SELECT 1 -- body $$ LANGUAGE sql;\n"
    expect(findComments("x.sql", sql, false).map((span) => span.text)).toEqual(["-- real"])
  })

  test("should leave hash characters inside YAML block scalars alone", () => {
    const yaml = "run: |\n  echo hi # not yaml\nkey: value # trailing\n"
    expect(findComments("x.yml", yaml, false).map((span) => span.text)).toEqual(["# trailing"])
  })
})

describe("stripComments", () => {
  test("should remove whole-line, trailing, inline and JSX comments without touching code", () => {
    const src = [
      "// header",
      "const a = 1 // trailing",
      "const b = f(/* why */ 2)",
      "const c = (",
      "  <div>",
      "    {/* note */}",
      "    <span />",
      "  </div>",
      ")",
      "",
    ].join("\n")
    expect(strip("x.tsx", src)).toBe(
      ["const a = 1", "const b = f(2)", "const c = (", "  <div>", "    <span />", "  </div>", ")", ""].join("\n")
    )
  })
})

describe("sqlExecutableText", () => {
  test("should equal across comment-only edits and differ when executable SQL changes", () => {
    const base = "-- adds a column\nALTER TABLE t ADD COLUMN c TEXT; /* note */\n"
    expect({
      commentOnly: sqlExecutableText(base) === sqlExecutableText("ALTER TABLE t ADD COLUMN c TEXT;\n"),
      executable: sqlExecutableText(base) === sqlExecutableText("ALTER TABLE t ADD COLUMN c INTEGER;\n"),
      stringContent: sqlExecutableText("SELECT '-- a';") === sqlExecutableText("SELECT '';"),
    }).toEqual({ commentOnly: true, executable: false, stringContent: false })
  })
})
