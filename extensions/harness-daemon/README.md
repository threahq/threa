# harness-daemon

Local supervisor for Threa-linked agent sessions (Claude Code channel + Pi remote). `spawn` creates worktree + tmux window + harness and records the launch in `~/.threa/harnessd/inventory.sqlite`; `up` and the `watch-unarchived` LaunchAgent revive recorded sessions safely (the watcher also notices a pane that vanished between passes and revives that row alone); `adopt` brings a hand-started Claude session into inventory, live or cold. `kick <ref>` sends Enter to a managed session (the same nudge exposed as `/kick` in its linked scratchpad). If a Claude channel session was launched by the standalone worktree helper and has no inventory row, `kick` can still resolve its exact runtime session ID from a live `server:threa-channel` tmux pane and nudge it without adopting or reviving it. Run `threa-harnessd help` for the full command list.

## Runtime identity

A runtime session's identity is RECORDED, not derived: one JSON file per session under `~/.threa/harnessd/identities/` (override: `THREA_HARNESSD_IDENTITIES_DIR`), holding `runtimeSessionId`, `instanceId`, the canonical worktree, the `runtimeKind`, and a snapshot of the profile the directory was provisioned under. The legacy fallback — `sha256("<host>:<cwd>")` — changes with the DHCP-supplied hostname, which is why the store exists.

The key is **(directory, runtime kind)**, not directory alone. A Pi (`pi-local`) and a Claude (`claude-code-channel`) coexist in one cwd as two independent identities: spawn, adopt, revival, backfill, and profile lookup each resolve within their own kind's namespace, and a record with `runtimeKind: "unknown"` (pre-kind) counts as Claude everywhere. What stays per-directory is destruction — the reaper never commits, pushes, or removes a directory that another kind's record or live pane still claims (it winds such a link down under `preserve: "none"`), and a paneless live Claude vetoes removal whichever kind the record names. Within one kind, one directory holds at most one identity: a same-kind respawn supersedes the record, two same-kind records refuse loudly rather than mint a third.

Nothing about a record is permanent. The reaper retires it when the directory is actually removed, and deleting the file releases the binding by hand — the next spawn in that directory then mints a fresh identity. `threa-harnessd resolve [<ref>]` shows what each store currently attests.

## Live reconnect

`threa-harnessd reconnect <runtime-session-id> --root-stream-id <stream-id> [--force]` replaces a live Pi or Claude process in its existing tmux pane and resumes the same native session. It accepts only the narrow Threa launch shapes, preflights the exact linked root with create/replace disabled, then revalidates the pane generation before `tmux respawn-pane`. Claude reconnect additionally requires an idle, exact live registry entry and transcript, and verifies the replacement kept the same native UUID and cwd; `--force` permits replacing a busy Claude session. Managed inventory is preferred; a matching standalone pane may be used without writing or adopting it. Missing, ambiguous, stale, unsupported, or mismatched targets fail without launching a fresh session.

## Sessions Threa asks for

When someone opens a scratchpad and picks one of this machine's bots, Threa links a session to the bot and the watcher starts it. `watch-unarchived` runs one starter per runtime with its own bot key (Claude Code, Pi). Each posts presence with a starter instance id that is stable per machine and runtime kind, then lists the sessions Threa wants started: on connect, every minute, and when a message arrives for a session this machine never recorded. A message for a recorded session keeps the wake path. If Claude Code and Pi share one bot key, only Claude Code starts sessions, because Threa links a bot's sessions to its newest starter.

Each starter's presence also carries its runtime's model list, the one `/spawn` offers (Claude Code's aliases plus its cached extras, Pi's `models-store.json`), re-read on every heartbeat, without Claude Code's `default`: no pick already means the runtime's own choice. A session started with a model picked in Threa gets it as `--model`, so its revivals keep it too. A pick the runtime no longer lists fails the start right away, with a notice in the scratchpad. With no pick the launch is unchanged and each runtime starts on its own default. With the model list, the presence names the commands a new session takes as its first delivery, `/model` and `/thinking`, and the runtime's thinking levels.

The Claude Code starter's presence also carries the E2E key its started sessions will hold, so the owner's browser can share an encrypted scratchpad's key with a session before it exists. harnessd resolves `THREA_E2E_KEY_STORE`, `THREA_E2E_KEY_SCOPE`, `THREA_E2E_KEY_DIR` and `THREA_BIK_PATH` from its own environment, then `~/.claude/threa-channel/config.json`, then the channel's defaults (the store is `file` on Linux unless harnessd's environment names one), and pins them on every Claude Code launch, so a session never takes them from the tmux server's environment instead. The starter loads that key, minting it if none exists yet. It publishes one only under key scope `host` or `identity`, and none when the settings are invalid, a key path is relative (each session would resolve it in its own folder), or the key cannot be loaded. The Pi starter publishes none: Pi reads its key settings from its own config with defaults only its extension knows, so a started Pi session asks for the scratchpad key once it is up, which needs the owner's browser open.

For each listed session the watcher records an inventory row under Threa's runtime session id, creates a new folder under `~/.threa/scratch` (override: `THREA_HARNESSD_SCRATCH_ROOT`) named after the scratchpad, or `scratch-<runtime>` when its name has no letters or digits, plus the session id's last ten characters, and launches `spawn <runtime> --cwd <folder> --instance-id <id> --runtime-session-id <id> --root-stream-id <stream>` as a detached child, logging to `starts/<runtime-session-id>.log` next to the inventory. The launch never runs on the watcher's reconcile chain or under the resume lock. A linked spawn uses Threa's ids instead of minting, never pre-links or creates a scratchpad (a linked Pi launch sets `THREA_COLD_START_IF_MISSING=error` so pi-remote's first link fails instead of creating one), and completes the watcher's row. A session that has not come up within two minutes, or whose launch failed, is reported to Threa once with its pane output (else the spawn log), its window is killed, its row is stopped so nothing revives it, and its folder is kept. A spawn child that finds its row stopped launches nothing, or kills the window it just opened.

## Adoption and cold takeover

`threa-harnessd adopt <runtime-session-id> --root-stream-id <stream-id> [--cwd <path>] [--name <name>] [--claude-session-id <uuid>] [--tmux <session>] [--dry-run] [--force] [--no-yolo]`

Brings a Claude channel session harnessd never launched under management. A hand-started session can have a valid deterministic identity, a live scratchpad and a full transcript and still be invisible: `reconnect` needs a live pane, `up` needs an inventory row, and a session with neither falls between them the moment its process exits.

One explicit target per invocation, identified by runtime session id **and** root stream id. Nothing here sweeps: a local Claude directory has never been evidence that a session should run.

Two paths, chosen by what is live:

- **live pane** — the session is running. It is recorded in inventory and left alone; no relaunch, no keystrokes.
- **cold takeover** — the pane and process are gone. The newest transcript under the cwd's `~/.claude/projects` directory is resumed (`--claude-session-id` pins a specific one) in a new tmux window, with harnessd's Claude command and `--mcp-config` wiring, `THREA_COLD_START_IF_ARCHIVED=wait` / `IF_MISSING=error` pinned to the given root, and the boot dialogs cleared by the same polling loop `spawn` and `reconnect` use. Bypass follows the adopted session — the live pane's own launch first, then what the row recorded — and `--no-yolo` overrides.

Everything is validated before anything changes. `--cwd`, the live pane, the harness link record (`~/.threa/harnessd/links/<session>.json`) and any inventory row must agree on the working directory; the link record and the row must agree with `--root-stream-id`; the instance id must be consistent across every source that names one; the scratchpad must read active. Only then does the bot-runtime preflight run (`ifArchived: "wait"`, `ifMissing: "error"`, returned root must equal the recorded one). A refusal writes no inventory, launches nothing, and never touches the scratchpad. `--dry-run` stops before the preflight, because that POST registers the session server-side.

Identity must be _attested_, not merely derivable. The cwd derivation (`sha256("<host>:<cwd>")`) is the usual attestation, but a session started under a different hostname keeps its original id for life, so the link record or an existing row attests it instead. What is refused is a target nothing on this machine binds to that directory.

Idempotent: a second run against the same live pane reuses the row (`already managed`) rather than adding one, and a name already taken by a different session refuses with `--name` as the fix.

| status                                                              | meaning                                                                                                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `adopted live`                                                      | unmanaged live pane, now recorded; nothing relaunched                                                                             |
| `already managed`                                                   | the row already tracks this live pane                                                                                             |
| `taken over`                                                        | pane and process gone; the transcript was resumed in a new window                                                                 |
| `would adopt live` / `would take over`                              | `--dry-run`                                                                                                                       |
| `refused live without pane`                                         | a Claude process still runs in the cwd with no tmux pane — resuming would give two Claudes one conversation (`--force` overrides) |
| `refused missing transcript`                                        | no `~/.claude/projects` transcript for the cwd, or the pinned uuid has none                                                       |
| `refused identity mismatch`                                         | sources disagree on cwd, root stream, or instance id; or nothing binds the id to the directory                                    |
| `refused ambiguous`                                                 | two inventory rows, two panes, or a name collision                                                                                |
| `refused archived` / `refused inaccessible` / `refused unavailable` | scratchpad state, before or during the takeover (mid-takeover kills the new window)                                               |
| `refused missing cwd` / `refused missing credentials`               | no directory or no Threa credentials                                                                                              |
| `failed`                                                            | the launch or the post-launch inventory write errored; the window is killed rather than left untracked                            |

An adopted session is an ordinary inventory row afterwards, so `up`, `kick`, `stop` and the watcher all apply — and since `up` now resumes the worktree's conversation too, the history survives an automatic revival as well.

## Memory: a pane's kill stays in its pane

Every pane tmux opens is its own transient scope (`tmux-spawn-<uuid>.scope`), and systemd's default `OOMPolicy=stop` stops the whole scope when the kernel kills one process in it — on 2026-09-02 that turned a 10.8G `bun test` into a dead Claude session. The watcher expects this drop-in, which keeps the runtime alive and caps each pane so a runaway dies under its own limit instead of the global OOM killer picking a session elsewhere (harnessd's `OOMScoreAdjust=200` makes tmux children its first choice):

```ini
# ~/.config/systemd/user/tmux-spawn-.scope.d/oom.conf
[Scope]
OOMPolicy=continue
MemoryHigh=5G
MemoryMax=6G
```

`systemctl --user daemon-reload` applies it to panes opened from then on (`systemctl --user show <scope> -p OOMPolicy -p MemoryMax` confirms). `OOMPolicy=` on a scope needs systemd 253 or newer; on an older systemd the caps still apply but a kill inside a pane still stops the whole pane, so the "survived" brief never fires there and every kill becomes a revival.

The watcher polls the kernel journal each pass for `oom-kill` lines and maps the victim's cgroup to a managed pane. A runtime that survived the kill of a child gets the fact typed into its running turn (`[OOM] At 04:10:18 the kernel killed pid 834669 (bun, 10.7 GB resident) …`); one that died with it is revived by the vanished-pane sweep and briefed the same way once its composer is idle. Either way the scratchpad gets a one-line notice, so the person reading it learns the why without a terminal. Kills outside managed panes are only logged.

## `up` (alias `resume-active`)

Brings every eligible recorded session back up. Safe to rerun: each pass is a no-op for anything already running, and the decision is driven by the **live scratchpad state on Threa**, never by which local directories happen to exist.

A session starts only when ALL of these hold; otherwise it is reported with a skip status:

| status                        | meaning                                                                                                                            |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `started`                     | revived into a new tmux window                                                                                                     |
| `already running`             | surviving tmux window found — never double-starts                                                                                  |
| `would start`                 | dry-run only: passed every eligibility check                                                                                       |
| `failed`                      | launch attempt errored (recorded in inventory as `error`)                                                                          |
| `skipped stopped`             | explicitly stopped via `threa-harnessd stop`                                                                                       |
| `skipped missing link`        | no/invalid scratchpad URL recorded                                                                                                 |
| `skipped missing credentials` | no workspace id / API key configured                                                                                               |
| `skipped archived`            | linked scratchpad is archived on Threa                                                                                             |
| `skipped inaccessible`        | stream 403/404 — deleted or out of scope                                                                                           |
| `skipped unavailable`         | Threa unreachable (5xx/timeout, or 429 after retries) — pass stops early                                                           |
| `skipped missing session id`  | Pi without its original `--session-id` / remote link, or half-recorded Claude identity                                             |
| `skipped missing cwd`         | worktree dir gone (see `--recreate-worktree`)                                                                                      |
| `skipped occupied`            | a live Claude process already sits in the worktree (process table, not tmux) — never launch a second one on one conversation       |
| `skipped identity mismatch`   | scratchpad origin/workspace differs from config, Pi link bound to another stream, or preflight returned a different `rootStreamId` |

Flags:

- `--dry-run` — print the per-agent decisions and stop: no launches, no worktree changes, no server-state mutation, no lock taken, and a missing inventory file is never created. Exits before the bot-runtime preflight (that POST registers the session server-side), so it can't detect a preflight-level identity mismatch — everything else is exact, including restorability of a missing worktree. (A legacy inventory already on disk may still be schema-migrated in place when read.)
- `--recreate-worktree` — opt in to restoring a pruned worktree from the recorded repo + branch. Default is `skipped missing cwd`.
- `--tmux <session>` — target tmux session.

Hard guarantees, regardless of flags:

- Eligibility is checked against `GET /api/v1/workspaces/:ws/streams/:id`; archived, deleted, and inaccessible scratchpads never start.
- Revival preflights `POST /api/v1/workspaces/:ws/bot-runtime/sessions` with `ifArchived: "wait"` and `ifMissing: "error"`, and requires the returned `rootStreamId` to equal the recorded stream — it never creates a replacement scratchpad; a would-be different stream is refused as `skipped identity mismatch`.
- Claude sessions launch against the `threa-channel` MCP server (stale `threa` registrations are rewritten, `THREA_CHANNEL_SERVER_KEY=threa-channel` enforced) with `--dangerously-skip-permissions` unless the original launch recorded `--no-yolo`.
- Claude sessions also get a second MCP server, `threa` (`bun packages/cli/src/cli.ts mcp serve`), so a session can read and write its workspace as its own bot. Its credentials live in a per-session CLI config at `~/.threa/harnessd/cli/<runtimeSessionId>.json` (mode 0600, `THREA_HARNESSD_MCP_DIR` moves the parent directory), written with `"principal": "bot"` so the CLI refuses to run if the key turns out to belong to a human. The same path is exported into the pane as `THREA_CONFIG`, which is what an attached thread's blanked `THREA_API_KEY` falls back to. A session with no bot credentials registers no `threa` server and warns on stderr. The `--mcp-config` definition wins over a same-named user-global registration (probed on Claude Code 2.1.273: only the session's `threa` command is spawned), and a channel name of `threa` is refused because it would share the key.
- A Claude revival **resumes the worktree's conversation** (`--resume <newest transcript>`), so "back up" includes the history rather than an empty session on the same scratchpad. A transcript a live process still holds is skipped, never shared; a worktree with no transcript starts fresh.
- Liveness has two independent sources: the tmux pane, and the Claude process table (`~/.claude/sessions/<pid>.json` corroborated against the start time in `/proc/<pid>/stat`, which is what Claude Code records as `procStart`). Either one saying "alive" refuses the launch. The pane check alone let nine consecutive passes each start another Claude in one worktree on 2026-07-28.
- Nothing is typed into a revived session beyond the boot dialogs. Claude's own `/remote-control` (the mobile app / claude.ai/code) is **not** how a session reaches Threa — the channel MCP server is — and sending it parked every revival in a modal dialog (`"waitingFor":"dialog open"`). Set `THREA_HARNESSD_CLAUDE_REMOTE_CONTROL=1` to opt back in.
- Pi sessions only reattach with their exact recorded `--session-id` and an enabled remote link bound to the same root stream.
- After a launch, the scratchpad is re-checked: archived/inaccessible mid-launch → the new window is killed and the agent recorded `error`, never `online` (a wedged runtime would otherwise read as `already running` forever). If the post-launch inventory write fails, the window is killed rather than left running untracked under stale inventory fields.
- Passes serialize through a pid-owned file lock (`resume-active.lock` beside the inventory) with stale-holder recovery — a crashed pass's lock is stolen on the next run instead of wedging every future revival (the old tmux `wait-for` lock survived its owner until the tmux server restarted).

`watch-unarchived` / `boot-resume` run the same pass from the supervisor socket and DO restore pruned worktrees: unarchiving a scratchpad on Threa is an explicit revive request.

## Why `up` is strict (2026-07-20 incident)

"Kick the Claude sessions" was handled by hand: the genuinely live sessions were restarted correctly, but a second pass then relaunched every recent Claude worktree whose directory still existed — without checking whether the linked scratchpads were archived. Five archived/parked sessions (hide-drafts-archived-streams, hide-drafts-archived-streams-follow-up, make-staging-cheaper, deepen-github-integration, seer-support-multiple-users) came back to life and had to be killed again.

The lesson `up` encodes: a local worktree directory is not evidence a session should run — the scratchpad's live state on Threa is. Inventory rows are only candidates; the stream lookup decides, archived/inaccessible streams never start, missing worktrees are a skip rather than a trigger to rebuild, and nothing (scratchpads, streams, sessions) is ever created as a side effect of bringing things back up.
