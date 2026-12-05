# @threahq/remote-session

SDK for connecting an agent runtime to a Threa scratchpad. A connector
implements one hook, `deliverTurn`, and optionally a session-control actuator.
The SDK links the scratchpad, claims work, keeps presence and claim leases
alive, routes `/stop` and `/enqueue`, moves attachments in both directions, and
posts interim and final replies. Claude Code and Pi connect to Threa through
this package.

The protocol underneath is public and documented at
[threa.io/developers](https://threa.io/developers) (API reference sections
`Bot runtimes` and `Bot invocations`, and the "Connect your local agent"
recipe). This package is a client for it; nothing here needs a special server.

## Install

```sh
npm install @threahq/remote-session
```

Node 20+ or Bun. Pulls in `@threahq/bot-runtime-client` (the socket transport)
and `socket.io-client`.

## Which flow you need

Threa dispatches work to a bot in two ways, and the runtime kind you register
with picks the one you get.

Mention-driven. Someone `@mentions` the bot in any stream. Any live instance of
the bot may claim the invocation, do the work, and complete it with a reply.
Available to every runtime kind, including `custom`. This is `ThreaClient`
plus the transport; see [`examples/mention-bot.ts`](examples/mention-bot.ts).

Scratchpad-linked. The runtime owns a scratchpad: every message in it is a
turn for the runtime, the composer offers `/stop`, `/enqueue`, and whatever
commands the runtime advertises, and the runtime replies in place. This is
`RemoteSession`, registering as runtime kind `custom`. See
[`examples/echo-connector.ts`](examples/echo-connector.ts).

## Credentials

Create a bot in Threa (personal or workspace), give it the `mentionable` trait
and, for a scratchpad-linked runtime, `active-scratchpad`. Mint a
`threa_bk_` key on it with `bot-runtime:write`, `bot-invocations:write`,
`messages:write`, `streams:read`, `messages:read`, and `attachments:read`
(add `attachments:write` to send files back, `delegations:read` and
`delegations:write` to run delegations). `loadConfig` reads
`THREA_WORKSPACE_ID`, `THREA_API_KEY`, and optional `THREA_BASE_URL` (default
`https://app.threa.io`) from the environment, or from a JSON file you pass in.

## A connector

```ts
import { hostname } from "node:os"
import {
  RemoteSession,
  ThreaClient,
  loadConfig,
  wireLifecycle,
  type SessionControlActuator,
} from "@threahq/remote-session"

const identity = { idPrefix: "oc", sessionIdPrefix: "ocs", displayNamePrefix: "OpenClaw" }
const result = loadConfig({ env: process.env, cwd: process.cwd(), hostname: hostname() }, identity)
if ("error" in result) throw new Error(result.error)

// Only when the connector can drive its runtime; omit it and Threa never
// offers the commands.
const sessionControl: SessionControlActuator = {
  commands: ["stop", "model"],
  interrupt: () => myRuntime.interrupt(),
  runCommand: async (name, args) => ({ ok: true, message: await myRuntime.run(name, args) }),
}

const session = new RemoteSession({
  config: result.config,
  client: new ThreaClient(result.config),
  runtime: {
    kind: "custom",
    busyStatusText: "Working in OpenClaw…",
    forwardedNote: "Forwarded to OpenClaw.",
    shutdownErrorMessage: "OpenClaw channel shut down",
  },
  delegate: {
    // Push a turn into the runtime; resolve when handed off, not when answered.
    deliverTurn: async (turn) => myRuntime.prompt(turn.content, turn.invocationId),
    sessionControl,
  },
})

wireLifecycle(session, process, { logPrefix: "[openclaw-channel]" })
await session.start()

// From inside the runtime, stream progress and close the turn:
await session.sendInterim(invocationId, "halfway there")
await session.reply(invocationId, "done, here is the result")
```

`start()` creates or resumes the scratchpad link for this identity (the
identity is derived from hostname and working directory, so a restart in the
same directory lands in the same scratchpad), opens the socket, and begins
claiming. `deliverTurn` receives each turn with the prompt, any hydrated
history, and downloaded attachments listed in the content.

For the turn's trace, `StepBatcher` buffers frames into ordered
`recordSteps` calls, and `redactAttachDirectives` hides the local path in
`THREA_ATTACH:` lines and embedded local images before narration lands there.
The reply uploads both: each `THREA_ATTACH:` file, and each markdown image
outside code that points at a local png, jpg, gif, webp or svg. On plaintext
scratchpads that image becomes an attachment link where it was written; on
encrypted ones it is attached to the reply. Files over 100 MB upload in parts
on plaintext scratchpads; encrypted ones keep a 100 MB limit. Tell your agent to reply
exactly `THREA_NO_RESPONSE` (exported as `NO_RESPONSE_SENTINEL`) to stay silent, and close a turn whose output
`isNoResponse` with an empty reply.

## Asking the user a question

When the runtime hits a call it cannot make for itself — a tool approval, a
fork in the plan — `requestDecision` posts it to the scratchpad as a decision
card and resolves when the user answers it there:

```ts
const outcome = await session.requestDecision({
  title: "Run `Bash`?",
  body: "Delete the build directory",
  options: [
    { id: "allow", label: "Allow", tone: "primary" },
    { id: "deny", label: "Deny", tone: "destructive" },
  ],
  allowNote: true,
  externalRef: requestId,
  expiresInMs: 15 * 60 * 1000,
})
if (outcome.status === "resolved" && outcome.optionId === "allow") run()
```

The card lands on the active turn's stream (override with `streamId`) and is
attributed to the in-flight invocation when there is one (`invocationId`). The
answer arrives over the bot socket, with a poll as the missed-push backstop.
`status` is `"resolved"` (with `optionId` and the optional `note`),
`"cancelled"` or `"expired"`. Pass a `signal` to withdraw the card and reject
with an `AbortError`; `session.cancelDecision(id)` withdraws it directly. A
shutdown rejects every awaiting call with `DecisionAbandonedError`, and the
turn blocked on a decision stays alive while the card is open. Decisions on an
end-to-end encrypted scratchpad are not supported yet — the request is refused
with `E2E_STREAM_PLAINTEXT_UNSUPPORTED`.

## What the SDK decides for you

- One normal turn at a time. While a turn is in flight the session claims
  session-control invocations only, plus, when the actuator has `steer`, plain
  messages for the streams with a running turn.
- `/stop` calls `actuator.interrupt()`, closes the in-flight turn (with a
  "Stopped by /stop." note unless the turn had already posted an interim),
  leaves messages waiting for that stream's next turn until a later claim
  pass, and does not pull the next queued message.
- With `actuator.steer`, a plain message sent to a running turn is offered to
  it. When `steer` returns true, a `steer` step lands on the turn's trace and
  the message closes with that turn. When it returns false, or the turn ended
  first, the message waits and starts the stream's next turn once the current
  one has closed. A throw fails the message. Without `steer`, every message
  waits for the next turn.
- An edit to a message already in the running turn is offered to `steer` with
  `{ edit: true }`. When `steer` returns false, or the actuator has no `steer`,
  the SDK restarts: the edited message comes back as a plain message, without
  the flag.
- `/enqueue <text>` is claimed only when no turn is in flight for its stream
  and the actuator is not `isHeld()` (a quota hold), then runs as a normal
  turn. The SDK advertises `enqueue` for every connector with an actuator; it
  is never delivered as a command.
- Every other advertised command goes to `actuator.runCommand`, and its
  returned `message` is posted as the acknowledgement.
- `start()` calls `actuator.loadOptions()` without waiting for it. A rejection
  is logged and retried, doubling from 2s up to a 5-minute cap, for as long as
  it keeps rejecting. The first success republishes presence so the arg
  pickers fill in; `loadOptions` is not called again after that.
- Claims are renewed every 40s on a 120s lease; a claim the server no longer
  knows is dropped and presence is resynced.
- A turn that stays silent for `idleTimeoutMs` (default one hour, reset by
  every `sendInterim`) is closed with a notice. Set it above the longest tool
  call your runtime makes.
- `reply` and `sendInterim` return `{ ok, message, retryable }` instead of
  throwing. `ok: false` with `retryable: true` means the request is still
  open and the same call can be repeated.
- If the scratchpad is archived the session goes offline, fails its in-flight
  turns, and waits for an unarchive. If none arrives within the grace window it
  calls `delegate.onArchived`.
- `wireLifecycle` routes SIGINT, SIGTERM, SIGHUP, stdin close, and uncaught
  errors through `shutdown()`, which marks presence offline and fails
  in-flight claims so the scratchpad is never left "busy" with nobody behind it.

`delegate.onLinked(link)` runs on every link create or resume, if you need to
record which scratchpad this process owns.

## Delegations

`DelegationClient` speaks the delegation endpoints (`list`, `get`, `claim`,
`heartbeat`, `status`, `complete`, `fail`, `release`). `DelegationRunner` is an
optional loop over it: it polls or reacts to the `delegation:available` nudge,
claims, heartbeats the lease while your executor runs, and completes or fails
with the executor's result. A 404 from a claim-authenticated call means the
claim is lost; the runner aborts the executor and sends nothing further with
that token.

## Errors

HTTP failures throw `ThreaApiError` with `status` and the server's structured
`code` (for example `SCRATCHPAD_ARCHIVED`, `E2E_STREAM_PLAINTEXT_UNSUPPORTED`).
Socket failures never throw; the transport logs them through the `log` you
pass and falls back to HTTP.

## End-to-end encrypted scratchpads

Set `e2e: true` in the config (or `THREA_E2E=1`) to create the linked
scratchpad encrypted. The SDK mints the stream key, wraps it to the bot
owner's key and its own identity key, and from then on decrypts claims and
seals replies and trace steps locally. The owner must have set up encryption
in Threa first; until then `start()` logs the reason and retries on each poll.

`keyScope` (`THREA_E2E_KEY_SCOPE`) decides which installs share that identity
key: `host` (the default: every Threa runtime on this machine), `identity`
(this bot, wherever it runs), `instance` (this install alone), or `stream`
(one key per sealed scratchpad, minted when the bot is invited into it, so a
key that leaks opens that one scratchpad). `keyStore`
(`THREA_E2E_KEY_STORE`) picks where it is kept — `keychain` drives the OS
keychain through its command-line tool, which survives the runtime being
rebuilt, and `file` writes `0600` files under `keyDir`
(`THREA_E2E_KEY_DIR`, default `~/.threa/e2e-keys`). Leaving `keyStore` unset
takes the keychain when one works and asks you to choose when none does;
there is no silent downgrade to disk. A single-key file from before the
keyring (`bikPath`) is adopted under the configured scope, so scratchpads
already sealed to it keep opening.

When the owner takes the bot back off a sealed scratchpad, the server deletes
the wraps only that bot could open and the owner rolls the stream key forward,
so it reads nothing sent from then on. The runtime is told on the socket: it
drops the key it minted for that scratchpad, re-advertises what it still holds,
and the server stops registering the dropped one. Under any scope but `stream`
there is no such key to drop — the one key still opens the other scratchpads,
and the roll is what closed this one.

## Inside the Threa repo

This directory is consumed by `extensions/claude-code-remote` through a
`file:` dependency and runs from `src/`. `bun run build` writes the
publishable package to `dist/`; `bun run pack` produces the tarball.
