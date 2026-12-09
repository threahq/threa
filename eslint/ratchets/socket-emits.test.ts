import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import ts from "typescript"
import { EPHEMERAL_SOCKET_EVENTS } from "../../apps/backend/src/lib/socket-events"
import { REPO_ROOT } from "../lib/oxlint"

const SCANNED = new Bun.Glob("apps/backend/src/**/*.ts")
const OUTBOX_DIR = "apps/backend/src/lib/outbox/"
const EPHEMERAL: ReadonlySet<string> = new Set(EPHEMERAL_SOCKET_EVENTS)

function constStrings(source: ts.SourceFile): Map<string, string> {
  const values = new Map<string, string>()
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const declaration of statement.declarationList.declarations) {
      let initializer = declaration.initializer
      while (initializer && ts.isAsExpression(initializer)) initializer = initializer.expression
      if (ts.isIdentifier(declaration.name) && initializer && ts.isStringLiteralLike(initializer)) {
        values.set(declaration.name.text, initializer.text)
      }
    }
  }
  return values
}

function eventName(argument: ts.Expression | undefined, consts: Map<string, string>): string | undefined {
  if (argument && ts.isStringLiteralLike(argument)) return argument.text
  if (argument && ts.isIdentifier(argument)) return consts.get(argument.text)
  return undefined
}

function disallowedEmits(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const consts = constStrings(source)
  const offences: string[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "emit" &&
      node.expression.expression.kind !== ts.SyntaxKind.ThisKeyword
    ) {
      const [first] = node.arguments
      const name = eventName(first, consts)
      if (name === undefined || !EPHEMERAL.has(name)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
        offences.push(`${fileName}:${line + 1} emit(${first ? first.getText(source) : ""})`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return offences
}

describe("backend sockets emit only ephemeral events outside the outbox (INV-4)", () => {
  test("flags a durable event, a computed name, and an unlisted const", () => {
    const fixture = [
      `io.to(room).emit("agent_session:completed", { sessionId })`,
      `socket.emit(eventType, payload)`,
      "const DURABLE = `message:created`",
      `io.to(room).emit(DURABLE, payload)`,
    ].join("\n")

    expect(disallowedEmits("fixture.ts", fixture)).toEqual([
      `fixture.ts:1 emit("agent_session:completed")`,
      `fixture.ts:2 emit(eventType)`,
      `fixture.ts:4 emit(DURABLE)`,
    ])
  })

  test("passes listed literals, multi-line calls, same-file string consts, and a class's own emit", () => {
    const fixture = [
      `socket.emit("error", { message: "Session not found" })`,
      `socket.emit(`,
      `  "voice:transcript:delta",`,
      `  { revision },`,
      `)`,
      `export const POINTER_INVALIDATED_EVENT = "pointer:invalidated" as const`,
      `io.to(room).emit(POINTER_INVALIDATED_EVENT, payload)`,
      `this.emit({ workspaceId, subjects })`,
    ].join("\n")

    expect(disallowedEmits("fixture.ts", fixture)).toEqual([])
  })

  test("no backend file outside lib/outbox emits a non-ephemeral event", () => {
    const offences = [...SCANNED.scanSync({ cwd: REPO_ROOT })]
      .filter((file) => !file.startsWith(OUTBOX_DIR) && !file.endsWith(".test.ts"))
      .sort()
      .flatMap((file) => disallowedEmits(file, readFileSync(path.join(REPO_ROOT, file), "utf8")))

    expect(
      offences,
      `Socket emits outside lib/outbox must name an event in EPHEMERAL_SOCKET_EVENTS ` +
        `(apps/backend/src/lib/socket-events.ts), as a literal or a same-file string const.\n\n` +
        `State a client must not miss is written with OutboxRepository.insert in the same transaction as the ` +
        `domain write and routed by lib/outbox/delivery-groups.ts (INV-4). A signal that is fine to lose ` +
        `(progress, presence, live frames) goes on the ephemeral list.\n\n${offences.join("\n")}`
    ).toEqual([])
  })
})
