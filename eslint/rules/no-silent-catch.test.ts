import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "async function f() { try { return await load() } catch { return null } }",
    flagged: true,
    why: "an awaited swallow that returns a default",
  },
  {
    code: "async function f() { try { await load() } catch (err) { return null } }",
    flagged: true,
    why: "a bound error nobody reads",
  },
  {
    code: "async function f() { try { for await (const row of rows()) use(row) } catch {} }",
    flagged: true,
    why: "a for-await loop swallowed",
  },
  {
    code: "async function f() { try { await load() } catch (err) { setTimeout(() => { throw new Error('x') }) } }",
    flagged: true,
    why: "a throw inside a nested function is not a rethrow",
  },
  {
    code: "async function f() { try { await load() } catch { metrics.warn('x') } }",
    flagged: true,
    why: "a warn call on something that is not a logger",
  },
  {
    code: "async function f() { try { await load() } catch {\n  // ignore\n} }",
    flagged: true,
    why: "a prose comment is not a justification",
  },
  {
    code: "async function f() { try { return await load() } catch (err) { throw new HttpError('x', { cause: err }) } }",
    flagged: false,
    why: "a rethrow",
  },
  {
    code: "async function f() { try { await load() } catch { throw new Error('load failed') } }",
    flagged: false,
    why: "a throw without the bound error",
  },
  {
    code: "async function f() { try { await load() } catch (err) { logger.warn({ err }, 'load failed'); return null } }",
    flagged: false,
    why: "a logged failure",
  },
  {
    code: "async function f() { try { await load() } catch { this.logger.error('load failed') } }",
    flagged: false,
    why: "a logger reached through a member",
  },
  {
    code: "async function f() { try { await load() } catch { logger.child({ module: 'x' }).warn('load failed') } }",
    flagged: false,
    why: "a child logger built inline",
  },
  {
    code: "async function f() { try { await load() } catch { metrics.child({}).warn('x') } }",
    flagged: true,
    why: "a child of something that is not a logger",
  },
  {
    code: "async function f() { try { await load() } catch { console.error('load failed') } }",
    flagged: false,
    why: "a console report",
  },
  {
    code: "async function f() { try { await load() } catch (err) { Sentry.captureException(err) } }",
    flagged: false,
    why: "a captured exception",
  },
  {
    code: "async function f() { try { return await load() } catch (err) { if (isMissing(err)) return null; throw err } }",
    flagged: false,
    why: "a catch that narrows on the bound error",
  },
  {
    code: "async function f() { try { return await load() } catch (e) { void e; return null } }",
    flagged: false,
    why: "the accepted bypass: `void e` reads the error, which is reviewable intent",
  },
  {
    code: "function f() { try { return JSON.parse(text) } catch { return null } }",
    flagged: false,
    why: "a try around synchronous parsing",
  },
  {
    code: "async function f() { try { run(async () => { await load() }) } catch { return null } }",
    flagged: false,
    why: "an await inside a nested function belongs to that function",
  },
  {
    code: "async function f(client) { try { await client.query('ROLLBACK') } catch {} }",
    flagged: false,
    why: "a ROLLBACK during cleanup",
  },
  {
    code: "async function f(client) { try { await client.release() } catch {} }",
    flagged: false,
    why: "a release during cleanup",
  },
  {
    code: "async function f() { try { await load() } catch {\n  // INV-11-allow: best-effort fetch, the preview renders without it\n  return null\n} }",
    flagged: false,
    why: "a justified swallow",
  },
  {
    code: "async function f() { try { await load() } catch { // INV-11-allow: the caller already logged\n} }",
    flagged: false,
    why: "a justification trailing the catch brace",
  },
  {
    code: "async function f() { try { await load() } catch {\n  // INV-11-allow:\n} }",
    flagged: true,
    why: "a marker without a reason",
  },
  { code: "load().catch(() => {})", flagged: true, why: "an empty .catch callback" },
  { code: "const x = await load().catch(() => null)", flagged: true, why: "a .catch returning a literal default" },
  {
    code: "const x = await load().catch(() => ({ status: 'failed', items: [] }))",
    flagged: true,
    why: "a .catch returning a literal object",
  },
  { code: "load().catch(() => undefined)", flagged: true, why: "a .catch returning undefined" },
  {
    code: "load().catch(function () { return false })",
    flagged: true,
    why: "a function expression returning a literal",
  },
  { code: "load().then(use).catch(() => {})", flagged: true, why: "a swallow at the end of a then chain" },
  {
    code: "load().catch((err) => logger.warn({ err }, 'load failed'))",
    flagged: false,
    why: "a .catch that logs",
  },
  {
    code: "load().catch((err) => (isMissing(err) ? null : Promise.reject(err)))",
    flagged: false,
    why: "a .catch that narrows",
  },
  { code: "load().catch(handleError)", flagged: false, why: "a named handler" },
  { code: "client.query('ROLLBACK').catch(() => {})", flagged: false, why: "a ROLLBACK swallow" },
  {
    code: "db.query(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => {})",
    flagged: false,
    why: "a ROLLBACK TO SAVEPOINT built from a template",
  },
  { code: "client.release().catch(() => {})", flagged: false, why: "a release" },
  { code: "socket.close().catch(() => {})", flagged: false, why: "a close" },
  { code: "stream.destroy().catch(() => {})", flagged: false, why: "a destroy" },
  { code: "fs.unlink(path).catch(() => {})", flagged: false, why: "an unlink of a temp file" },
  { code: "reader.cancel().catch(() => {})", flagged: false, why: "a cancel" },
  { code: "await poller.stop().catch(() => {})", flagged: false, why: "a stop during shutdown" },
  { code: "await pool.end().catch(() => {})", flagged: false, why: "a pool end during shutdown" },
  {
    code: "client.close().then(done).catch(() => {})",
    flagged: false,
    why: "a cleanup callee behind a then chain",
  },
  {
    code: "load().catch(() => {}) // INV-11-allow: the caller awaits the original promise",
    flagged: false,
    why: "a trailing justification on a .catch",
  },
  {
    code: "// INV-11-allow: the tail only orders the next call\ntails.set(key, result.catch(() => undefined))",
    flagged: false,
    why: "a justification on the preceding line",
  },
  {
    code: "// INV-11-allow: covers only the next line\nfirst()\nload().catch(() => {})",
    flagged: true,
    why: "a marker covers only the line after it",
  },
]

test("flags silent catches around awaited work and no-op .catch callbacks without an INV-11-allow justification", () => {
  const { actual, expected } = lintCases("no-silent-catch", CASES)

  expect(actual).toEqual(expected)
})
