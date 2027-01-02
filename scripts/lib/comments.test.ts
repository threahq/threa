import { describe, expect, test } from "bun:test"
import { findComments, sqlExecutableText, stripComments } from "./comments"

const strip = (path: string, src: string, publishedApi = false) =>
  stripComments(src, findComments(path, src, publishedApi))

describe("findComments", () => {
  test("should leave generated Terraform locks intact and check authored HCL", () => {
    const header = '# This file is maintained automatically by "terraform init".\n'
    expect(strip("infra/example/.terraform.lock.hcl", header)).toBe(header)
    expect(findComments("infra/example/settings.hcl", header, false)).toHaveLength(1)
  })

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

  test("should not treat markers inside SQL escape strings or digit-tagged dollar bodies as comments", () => {
    const sql = "SELECT E'it\\'s -- not', $f1$ -- body $f1$; -- real\n"
    expect(findComments("x.sql", sql, false).map((span) => span.text)).toEqual(["-- real"])
  })

  test("should leave hash characters inside YAML block scalars and shell heredocs alone", () => {
    const yaml = "run: |\n  # Heading\n  echo hi # not yaml\nbody: >- # folded\n  # text\nkey: value # trailing\n"
    const sh = "cat <<'EOF' > out.md\n# Title\nEOF\n# real\necho \"<<NOT\"\n# also real\n"
    expect({
      yaml: findComments("x.yml", yaml, false).map((span) => span.text),
      sh: findComments("x.sh", sh, false).map((span) => span.text),
    }).toEqual({ yaml: ["# folded", "# trailing"], sh: ["# real", "# also real"] })
  })

  test("should not treat JSX text that looks like a comment as one", () => {
    expect(findComments("x.tsx", "const a = <p>// not a comment {x}/* nor this */</p>\n", false)).toEqual([])
  })

  test("should flag prose that merely mentions a directive or license word", () => {
    const src = [
      "/* global window */",
      "// global state lives in the store",
      "// tailwind classes are sorted by prettier",
      "// webpack used to bundle this",
      "// shows the copyright notice in the footer",
      'import(/* webpackChunkName: "a" */ "./a")',
      "/**\n * Copyright 2026 Example\n */",
    ].join("\n")
    expect(findComments("x.ts", src, false).map((span) => span.text)).toEqual([
      "// global state lives in the store",
      "// tailwind classes are sorted by prettier",
      "// webpack used to bundle this",
      "// shows the copyright notice in the footer",
    ])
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

  test("should keep the braces around a comment that is not a JSX expression", () => {
    expect(strip("x.tsx", "function f() {/* noop */}\nconst o = {/* empty */}\nconst e = <a>{/* gone */}</a>\n")).toBe(
      "function f() {}\nconst o = {}\nconst e = <a></a>\n"
    )
  })

  test("should keep the tokens on either side of an inline comment apart", () => {
    expect(strip("x.ts", "const a = b/*x*/c\nconst d = e-/*y*/-f\nconst g = h(/*z*/i)\n")).toBe(
      "const a = b c\nconst d = e- -f\nconst g = h(i)\n"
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

  test("should treat a change inside any literal, or a token joined by removing a comment, as executable", () => {
    const same = (a: string, b: string) => sqlExecutableText(a) === sqlExecutableText(b)
    expect({
      literalWhitespace: same("SELECT 'a  b';", "SELECT 'a b';"),
      tokenJoin: same("SELECT a/*x*/b;", "SELECT ab;"),
      taggedDollarBody: same(
        "CREATE FUNCTION f() RETURNS int AS $f1$ SELECT 1 -- one $f1$ LANGUAGE sql;",
        "CREATE FUNCTION f() RETURNS int AS $f1$ SELECT 1 -- two $f1$ LANGUAGE sql;"
      ),
      escapeString: same("SELECT E'it\\'s -- x', 1;", "SELECT E'it\\'s -- x', 2;"),
      doubledQuoteInEscapeString: same("SELECT E'a''b\\'c -- x', 1;", "SELECT E'a''b\\'c -- x', 2;"),
      nestedBlockComment: same("SELECT /* a /* b */ c */ 1;", "SELECT 1;"),
      reflowedWhitespace: same("SELECT  f( 1,\n\t2 ) ;", "SELECT f(1, 2);"),
      splitOperator: same("SELECT a < = b;", "SELECT a <= b;"),
      escapeStringPrefix: same("SELECT E 'x';", "SELECT E'x';"),
    }).toEqual({
      literalWhitespace: false,
      tokenJoin: false,
      taggedDollarBody: false,
      escapeString: false,
      doubledQuoteInEscapeString: false,
      nestedBlockComment: true,
      reflowedWhitespace: true,
      splitOperator: false,
      escapeStringPrefix: false,
    })
  })
})
