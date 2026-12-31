# @threahq/t3code-remote

A Threa connector for a [T3 Code](https://github.com/pingdotgg/t3code) server. It links a Threa scratchpad to T3
Code threads. Each turn the scratchpad hands it becomes one T3 run on whichever provider the thread uses (Claude,
Codex, OpenCode). The run's tool calls are traced back as steps, and its final assistant message is the reply.

It speaks only T3's MCP endpoint (`/mcp`) and polls it: `t3_thread_wait` returns when the run settles or after two
seconds, and each return reads the thread's new activity. Nothing needs T3's WebSocket, so a remote or headless
T3 server works the same as a local one.

## Running it

The connector checks the T3 Code version when it connects. `TESTED_T3_VERSIONS` (`src/t3-compat.ts`) lists the
releases `bun run compat` passed against, currently `0.1.6` and `0.1.18-nightly.20261222.6640`.

- A listed release connects.
- A release older than the oldest listed one is refused.
- A newer, unlisted release connects only if its MCP tool schemas still publish every tool, argument and result
  field the connector uses (`T3_CONTRACT`, same file). Added tools and fields don't matter. If T3 removed or renamed
  any of them, every call fails with an error that names what is missing.

To pin T3 to a listed release, run `t3 update --channel stable <version>`. Add `--allow-downgrade` if T3 is
already ahead.

To test a new T3 release, run `bun run compat <version>` in `extensions/t3code-remote`. It downloads that release,
checks it against the release's SHA256SUMS, and starts it with an empty T3 home. Then it checks the tool schemas
against `T3_CONTRACT` and runs every T3 call the connector makes against it, except answering a pending question.
That includes a few short agent turns (`--model instance::model`, default `claudeAgent::claude-haiku-5-5`). If every
check passes, add the version to `TESTED_T3_VERSIONS`.

```sh
npm install -g @threahq/t3code-remote
threa-t3code
```

From a checkout of the Threa repo, `bun install` then `bun run start` in `extensions/t3code-remote` runs it from
source.

Environment:

| Variable                                                                                               | Required | Default                 |
| ------------------------------------------------------------------------------------------------------ | -------- | ----------------------- |
| `THREA_WORKSPACE_ID`                                                                                   | yes      | none                    |
| `THREA_API_KEY`                                                                                        | yes      | none                    |
| `THREA_BASE_URL`                                                                                       | no       | `https://app.threa.io`  |
| `T3CODE_URL`                                                                                           | no       | `http://127.0.0.1:3773` |
| `T3CODE_ACCESS`                                                                                        | no       | `full-access`           |
| `T3CODE_PROJECT_ID`                                                                                    | no       | none (scratch threads)  |
| `T3CODE_AUTO_LOGIN`                                                                                    | no       | off                     |
| `THREA_TRACE_MODE`, `THREA_SEALED_FULL_TRACE`, and the rest of the `@threahq/remote-session` variables | no       | see that package        |

The same keys can live in `~/.threa/t3code-remote/config.json`, the T3 ones as `t3Url`, `t3Access`, `t3ProjectId`
and `t3AutoLogin`. Environment variables win.

## Running it as a service

On Linux, `threa-t3code-install --start` writes two systemd user units, the connector and its waker, then enables
and starts both. Both run the installed package with the node that installed it, so `npm update -g
@threahq/t3code-remote` and a `systemctl --user restart threa-t3code-remote threa-t3code-wake` upgrade them. An install
from before the waker existed gets it, and the connector unit's `THREA_T3CODE_UNIT` pin, from
`threa-t3code-install --force --start`. The installer refuses to run from `npx`, whose cache npm clears under a running
unit. From a checkout, `bun run install-service --start` writes units that run the source with bun.

It writes `~/.config/systemd/user/threa-t3code-remote.service`, `threa-t3code-wake.service` and the
`threa-t3code-session@.service` template (see [Started sessions](#started-sessions); refusing to overwrite any of them
without `--force`) and creates `~/.threa/t3code-remote/log/`, where the output of both lands. `--dry-run`
prints the plan and touches nothing. Both units read their environment from `~/.config/threa/t3code-remote.env`, one `KEY=value`
per line. With auto-login on, the connector runs `t3`, so put a `PATH` that reaches it in that file: a `PATH` there
replaces the unit's own, so include the directory of the node or bun the unit runs too.

The connector changes into `~/.threa/t3code-remote/work` wherever it is started, and downloads attachments there.
Its scratchpad identity comes from the host name and that directory, so the service and a manual run link to the
same scratchpad.

## Logging in to T3 Code

The connector needs an MCP token from the T3 server. T3 issues one in exchange for a pairing code, and the token
lasts 30 days.

- `threa-t3code login` mints a pairing code with the local `t3` CLI (`t3 auth pairing create`), exchanges it and saves
  the token to `~/.threa/t3code-remote/token.json`. Run it on the T3 host.
- `threa-t3code login <code>` exchanges a code you created yourself.
- With `t3AutoLogin: true` (or `T3CODE_AUTO_LOGIN=1`) the connector does this itself on start and again whenever T3
  rejects the token. It needs `t3` on `PATH`, and `T3CODE_HOME` set if the server keeps its state somewhere other
  than `~/.t3`.

Without auto-login the connector refuses to start with no token, and a rejected token fails the turn with the login
hint.

`t3Access` is the permission ceiling the token asks for and every launched thread runs at. Keep it at
`full-access`: Threa can't answer T3's approval prompts, so a run that stops on one posts what it asks and waits until
you approve or decline it in T3 Code.

## Questions

When the agent asks you something, each question shows in the stream as a decision card, one at a time. Its options
are the buttons. Pick Other and write your answer in the note when the question takes your own answer, has no
options, has more than eight, or takes several (list them in the note). Once every question in the request has an
answer, the connector sends them back to T3 and the run goes on. An optional question also gets a Skip button, except
when skipping it would leave the request with no answer at all, since T3 refuses an empty reply. A message you send while a card that takes your own
answer is up answers it, the same as the note. Under a card with only fixed options, a message steers the run while
the agent is still working, or else waits for the next turn, and the card stays up. An edited message is always a
correction, never an answer: it steers the run, or runs after it when the run is only waiting on the card. Answering in
the T3 app instead withdraws the card. A card closed without an answer stops the run and fails the turn.

## Threads

The scratchpad is one T3 thread. Its first turn launches the thread, in its own scratch folder or in `t3ProjectId`
when set, and later turns queue on it. A thread under the scratchpad forks the scratchpad's T3 thread on its first
turn, so it starts with the scratchpad's context and then diverges. A mention outside the scratchpad, in a channel or
a DM, launches its own thread and never sees the scratchpad's context. The stream-to-thread links live in
`~/.threa/t3code-remote/work/threads.json`, so a restart picks the same threads back up.

A thread launched in a project follows the environment's default for new threads in T3's settings. When that is a new
worktree, T3 makes the worktree and names its branch. It starts from the checkout's `HEAD`, or from origin's default
branch when T3 is set to start new worktrees from origin. T3's MCP doesn't report a project's own override or its
`t3.json`, so those don't apply here.

Every thread is a normal T3 thread, so you can open it in the T3 app and keep going there.

Stopping the connector leaves T3's runs alone: they finish in T3, and their Threa turns end with "T3 Code connector
shut down".

Archiving the scratchpad ends the connector's Threa session. Run as a unit (`THREA_T3CODE_UNIT` names it, which the
installer's unit does with `%n`), the connector then hibernates: it records the unit under
`~/.threa/t3code-remote/hibernating/`, then disables and stops it, so nothing runs for the scratchpad and a reboot
leaves it down. The waker (`threa-t3code wake`) is the one process left. It listens for every restore and message for
the bot's sessions and starts the recorded unit, which links the scratchpad again and enables itself. It also checks
the recorded scratchpads after every reconnect and every 10 minutes, for restores it missed. Run by hand, the connector
stays up instead and links the scratchpad again once it is restored.

After 90 minutes with no turn running the connector ends the session too, and keeps posting the bot's last presence so
the scratchpad still shows it available with its commands. The next message or command for it links the session again
and runs. An idle scratchpad that is then archived hibernates the same way. A started session stops instead; see
[Started sessions](#started-sessions). T3 keeps running either way.

Attachments on a message are downloaded and listed by path in the text T3 receives. PNG, JPEG, GIF and WebP images up
to 10 MiB, at most 8 per message, are also uploaded to T3 and sent as images, so the model sees them without reading
a file. T3 sends a message with images in its own "auto" mode: it is steered into the thread's open run when there is
one, and otherwise starts a run straight away instead of queueing. A failed upload fails the turn.

A damaged `threads.json` or `token.json` stops the connector at start instead of being read as empty.

## Started sessions

When a scratchpad's agent is one of your bots, its first message starts a T3 Code session for it on this machine, with
no project. The waker makes that possible: while it runs it tells Threa it can start sessions (presence under the
connector's instance id plus `-starter`, renewed every minute and marked offline when it stops), and asks Threa which
sessions to start when it connects, when a message names a session it does not know, and every minute.

The installer also writes `threa-t3code-session@.service`, a template unit it never enables or starts. Each instance
runs one session that Threa started for a scratchpad, named by its `runtimeSessionId`. Its directory,
`~/.threa/t3code-remote/sessions/<runtimeSessionId>/`, holds `session.json` (`instanceId`, `runtimeSessionId`,
`rootStreamId` and when the waker started it), the session's own `threads.json` and its logs. The waker writes the
record and starts the unit, which systemd skips without failing or restart-looping while `session.json` is missing; a later message or restore for the session starts the unit again. A session that has not
come up two minutes after its start, or whose start `systemctl` refused, is reported to the scratchpad with the last
lines of its `connector.error.log`, then stopped and its directory removed. The record keeps the start time, so a
restarted waker neither starts a session twice nor forgets one that never came up. The unit pins `THREA_T3CODE_SESSION` to the instance
name, so the connector reads that record and only resumes that link, as runtime kind `t3code`, never creating or
replacing a scratchpad. Every thread it launches is a scratch thread, whatever `T3CODE_PROJECT_ID` or `t3ProjectId`
say, and it claims no delegations. The T3 token is the install's shared one.

When Threa answers that the link no longer exists (the scratchpad's agent was switched or the session ended), the
process removes its directory and stops its unit, leaving nothing that starts it again. An archived scratchpad
hibernates the session as above, except that its unit is only stopped, and when woken it links without being enabled.

After 90 idle minutes a started session stops its unit. Threa keeps offering its commands while the waker is
connected, and the next message or command for the session starts it again. If the stop fails, the session stays up
and holds its presence itself.

The waker offers to start sessions only while `threa-t3code-session@.service` is installed. A machine upgraded without
it logs that once; `threa-t3code-install --force` writes it.

New threads in a started session launch on the model last used on this machine, kept in
`~/.threa/t3code-remote/last-model.json` under the account's home, unless the session has picked its own. Every T3
connector of the account updates that file when its model changes, including per-topic ones run with their own
`HOME`. While that file holds no model, as on a machine set up before it was introduced, the model the account's main
connector launches on stands in. With no model anywhere, the first turn asks for `/model`: T3 offers no default for
new threads.

The waker's starter presence carries T3 Code's model list, read through `orchestrator_capabilities` when the waker
starts and every ten minutes after, and omitted while T3 cannot be read. A model picked for the scratchpad in Threa is
matched exactly against a fresh list when the session starts, at the thinking level of the last-used model when the
picked model offers it, and saved in `session.json`. The session's first thread launches on it, ahead of the last-used
model, and it becomes the last-used model. A pick T3 no longer offers is reported to the scratchpad as a failed start,
and nothing is started.

With the model list, the presence names the commands a new session takes as its first delivery: `/model`, plus
`/thinking` with the thinking levels of the last-used model when it offers any.

The starter presence also carries the E2E key a started session will hold, so the owner's browser can share an
encrypted scratchpad's key with it when picking the agent, before the session exists. The waker and its sessions read
one config, so it loads the same key, minting it if none exists yet. It publishes one only under key scope `host` or
`identity`; under `instance` or `stream` each session holds its own key, and the session asks for the scratchpad key
once it is up. It publishes none either when `keyDir` or `bikPath` is relative, since each session resolves it in its
own directory. A key the waker cannot load is logged once and leaves the presence without one.

## Commands

- `/reattach` follows existing work in the linked T3 thread without sending a new prompt. Background runs create
  visible Threa sessions automatically. Encrypted unsolicited replay is unsupported.
- `/stop` interrupts the open runs and closes their turns.
- A message sent while a run is open is steered into it when T3 accepts that, and otherwise queued as the next turn.
- `/status` shows the T3 thread of the stream it is typed in, the scratchpad or a thread under it, with its model,
  thinking level, access mode and latest run. It also lists the open runs and the questions they wait on, the model
  new threads launch on, and the T3 URL.
- `/model` picks a model from the T3 server's providers, as `instance::model`, a model id, or a substring matching
  one of them. It moves the scratchpad's thread and every thread launched after it. Threads that already exist under
  the scratchpad or elsewhere keep theirs. A scratch thread can't launch until one is picked. A project thread launched
  with none runs on the project's default, which later threads keep. Switching a thread's model in T3 itself also
  moves the one new threads launch on. The thinking level carries over when the new model offers it.
- `/thinking` sets the reasoning effort the picked model offers, on the scratchpad's thread and every thread launched
  after it. The composer suggests the model's levels.
- `/compact` queues T3's own compaction on the T3 thread of the stream it is typed in, the scratchpad or a thread
  under it. Nothing is posted for its run.
- `/clear` starts a new T3 thread for the stream it is typed in. It is refused while a turn is open there.
- `/spawn` starts an agent in a thread under the `/spawn` message, with its name on the `/spawn` line and the prompt
  on the lines after it. It works only in the scratchpad itself.
  - `/spawn t3code <name>` launches a new T3 thread for that Threa thread, rather than forking the scratchpad's. It
    needs a prompt. It runs on the model new threads launch on, or on the one `/model` and `/thinking` pick after
    `t3code`. A `/spawn` that names no runtime launches T3 Code. It is offered even when harnessd is not installed.
  - `/spawn claude` and `/spawn pi` launch Claude Code or Pi through harnessd, the same as from a Claude Code
    scratchpad. They are offered only when harnessd is installed with that runtime. An npm install doesn't ship
    harnessd, so set `THREA_HARNESSD_ENTRYPOINT` (and `THREA_HARNESSD_BUN_BIN` when bun isn't on the unit's `PATH`)
    to a Threa checkout's `extensions/harness-daemon/src/index.ts`.
- `/done`, typed in a thread, archives that thread's T3 thread and unlinks it, so the thread's next message forks the
  scratchpad's T3 thread again. The Threa thread itself stays. It is refused in the scratchpad, while a turn is open in
  the thread, and while T3 runs a turn it started by itself there. A T3 thread already archived in the T3 app is
  unlinked the same way.

## Traces and replies

Tool calls (commands, file changes, searches, subagents) show as steps. `headline` mode shows only what kind of tool
ran; `commands` mode adds the command's first line, since T3 sends a command and its output as one text, and a
subagent's title. A todo list shows how many of its steps are done in either mode. On an encrypted scratchpad with
`sealedFullTrace` on (the default), steps also carry command output and file change details, and the model's
reasoning shows as thinking steps. Other scratchpads get no reasoning steps. While a tool runs, the bot's status
says what kind it is, such as "Running a command…".

An assistant message followed by more work is posted as a narration step, and the last one is the reply. A message that
starts with `THREA_UPDATE:` is posted to the scratchpad as soon as it ends, without the prefix, so the agent can report
progress on longer work. A `THREA_ATTACH: /absolute/path` line in the reply uploads that file, and a reply of exactly
`THREA_NO_RESPONSE` closes the turn silently. Each new thread's first message tells the agent all three. A markdown
image outside code that points at a local png, jpg, gif, webp or svg file, such as `![chart](/tmp/chart.png)`, uploads
too. On plaintext scratchpads it becomes an attachment link where it was written; on encrypted ones it is attached to
the reply.

A run T3 starts by itself, as when background agents finish, has its updates and final message posted to the
scratchpad too, or its error if it fails. If T3 drops a queued run before it starts, nothing is posted. The connector
checks each linked thread for one every 5 seconds, unless the scratchpad is archived.
