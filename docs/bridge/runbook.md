# Slack bridge runbook

`apps/bridge` copies one Slack workspace into the memory service (`docs/memory/runbook.md`). It holds a user token for each person who installed it, receives their events over Socket Mode or the Events API, and turns messages, channels, members and people into memory ingest ops. Every 10 minutes it also reconciles: it reads recent history and the user directory, and sends memory whatever an event missed. When someone installs, it backfills the last 30 days of every channel they can read.

The bridge reads public and private channels, Slack Connect channels included. It never reads DMs or group DMs: the Slack app asks for no DM scope, and a message event from a DM or group DM is skipped with `not_a_channel` before any Slack call. A bridge installed when it still read DMs keeps their rows in `slack_channels` but never reads them again. Memory keeps what it already received from them, and their member lists are no longer refreshed. Deactivation does not remove anyone from a member list, so someone deactivated and reactivated in Slack keeps their old DMs in memory. A token issued then keeps its DM scopes until it is revoked in Slack: revoke it and install again to drop them.

The bridge never posts to Slack and has no bot user. It reads only what the installers can read, and with `SLACK_CHANNEL_ALLOWLIST` set only the channels on that list (see [Limit the bridge to listed channels](#limit-the-bridge-to-listed-channels)). A private channel reaches memory only while one of its members has installed the bridge.

## Routes

| Route                       | Purpose                                                                          |
| --------------------------- | -------------------------------------------------------------------------------- |
| `GET /health`               | Process is up; Railway's health check                                            |
| `POST /slack/events`        | Events API request URL. Signed with the signing secret; answers within 3 seconds |
| `GET /slack/install`        | Sets the state cookie and redirects to Slack's consent page                      |
| `GET /slack/connect`        | `/slack/install` for a `memory connect` sign-in (see below)                      |
| `GET /slack/oauth/callback` | Slack redirects here; stores the user token and queues the backfill              |

`POST /slack/events` answers 401 `INVALID_SIGNATURE` to a bad or missing signature, or a timestamp more than 5 minutes old. It echoes `url_verification` challenges. An event from another tenant gets 200 with `x-slack-no-retry: 1` and is dropped. An event that names a conversation off `SLACK_CHANNEL_ALLOWLIST` gets 200 and is dropped. Every other event is stored in `slack_events`, keyed by `(tenant_id, event_id)` so Slack's retries are stored once, and queued on `slack.event`.

With `SLACK_APP_TOKEN` set, the bridge also receives events over a Socket Mode connection, and the same checks, storage and queueing apply to each `events_api` envelope. An envelope is acknowledged only once its event is stored, so one that failed to store is sent again by Slack. Events from another tenant or off the allowlist are acknowledged and dropped. When Slack asks the connection to reconnect, the bridge opens a new one at once. A connection that drops or fails to open is retried with backoff from 1 second up to 1 minute. Without `SLACK_SIGNING_SECRET`, `POST /slack/events` is not served and answers 404.

The three OAuth routes are rate limited to 20 requests a minute per client IP. A failed install answers JSON with an error code: `INVALID_REQUEST`, `OAUTH_DENIED` (the person pressed Cancel), `INVALID_STATE` (cookie missing or mismatched, state unknown, used or older than 10 minutes), `OAUTH_FAILED` (Slack refused the code) or 403 `WRONG_TENANT` (the person installed into a different workspace).

## Environment

| Variable                  | Required                             | Default | Purpose                                                                                                                                                                                  |
| ------------------------- | ------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`            | yes                                  |         | Postgres 17 connection string. The bridge's own database, not memory's or Threa's.                                                                                                       |
| `PORT`                    | no                                   | `3031`  | HTTP port.                                                                                                                                                                               |
| `BRIDGE_PUBLIC_URL`       | yes                                  |         | Public origin, no path, such as `https://bridge.example.com`. Builds the OAuth redirect URL.                                                                                             |
| `SLACK_TENANT_ID`         | yes                                  |         | The workspace id (`T…`). See [Enterprise Grid](#enterprise-grid) before using an org id (`E…`).                                                                                          |
| `SLACK_CLIENT_ID`         | yes                                  |         | From the Slack app's Basic Information page.                                                                                                                                             |
| `SLACK_CLIENT_SECRET`     | yes                                  |         | From the same page.                                                                                                                                                                      |
| `SLACK_SIGNING_SECRET`    | yes, unless `SLACK_APP_TOKEN` is set |         | From the same page. Verifies every delivery to `POST /slack/events`. Unset, that route is not served.                                                                                    |
| `SLACK_APP_TOKEN`         | no                                   |         | App-level token (`xapp-…`) with the `connections:write` scope, from the same page under **App-Level Tokens**. Set, events also arrive over Socket Mode. See [Run locally](#run-locally). |
| `SLACK_TOKEN_SECRET`      | yes                                  |         | At least 32 characters. Encrypts the stored user tokens. Changing it makes every token unreadable.                                                                                       |
| `MEMORY_BASE_URL`         | yes                                  |         | The memory service's origin, such as `http://memory.railway.internal:3030`.                                                                                                              |
| `MEMORY_INTEGRATION_KEY`  | yes                                  |         | `mem_ik_…`, from memory's `setup:workspace`.                                                                                                                                             |
| `MEMORY_PUBLIC_URL`       | no                                   |         | Memory's public origin, the same value as memory's own `MEMORY_PUBLIC_URL`. Turns on `/slack/connect`.                                                                                   |
| `SLACK_CHANNEL_ALLOWLIST` | no                                   |         | Comma-separated channel ids (`C…`, `G…`). Set, the bridge reads only these. See [Limit the bridge to listed channels](#limit-the-bridge-to-listed-channels).                             |
| `LOG_LEVEL`               | no                                   | `info`  | Pino log level.                                                                                                                                                                          |
| `NODE_ENV`                | no                                   |         | `production` switches logs to JSON. The image sets it.                                                                                                                                   |

Boot fails with a message naming the variable when a value is missing or malformed.

The OAuth state cookie is `__Host-bridge_oauth_state`, `Secure`, when `BRIDGE_PUBLIC_URL` is `https`. Over plain `http`, which is only for local runs, it is `bridge_oauth_state` without `Secure`.

## Deploy on Railway and create the Slack app

A Slack workspace admin does this once, by hand, in this order: the bridge refuses to boot without the Slack app's secrets, and Slack verifies the events request URL against a running bridge. The bridge is an internal app: it is installed only in the workspace that created it, is never distributed, and so gets Tier 3 rate limits on `conversations.history` and `conversations.replies`. The service is built from `Dockerfile.bridge`; `apps/bridge/railway.toml` sets the Dockerfile, watch paths, `healthcheckPath = "/health"` and one replica.

1. Add a Postgres 17 database for the bridge. It needs no extensions.
2. Add a service from this repository with config path `apps/bridge/railway.toml`, and generate a public domain for it under the service's **Settings**, **Networking**. `https://<that domain>` is `BRIDGE_PUBLIC_URL`. The deploy Railway starts now fails at boot for want of variables; step 7 fixes that.
3. Copy `apps/bridge/slack-app-manifest.yaml` and replace `bridge.example.com` in its two URLs with that domain.
4. At https://api.slack.com/apps choose **Create New App**, then **From a manifest**, pick the workspace, and paste the manifest. Slack creates the app without calling the bridge; the events request URL stays unverified until step 9. The manifest sets `org_deploy_enabled: false`, so the app belongs to one workspace, never to a whole Enterprise Grid org.
5. From the app's **Basic Information**, **App Credentials**, copy the client id, client secret and signing secret.
6. Run memory's `setup:workspace --source slack` (`docs/memory/runbook.md`) and keep its `MEMORY_INTEGRATION_KEY`.
7. Set the bridge's variables from [Environment](#environment): `DATABASE_URL` from step 1, `BRIDGE_PUBLIC_URL` from step 2, the three Slack values from step 5, `MEMORY_INTEGRATION_KEY` from step 6, memory's private URL as `MEMORY_BASE_URL`, `SLACK_TENANT_ID` (the `T…` in the Slack web client's address, `app.slack.com/client/T…`), and a new random `SLACK_TOKEN_SECRET`, such as the output of `openssl rand -base64 48`.
8. Deploy. The first boot runs the migrations: the platform tables from `packages/backend-common` (queue, cron schedules) and the bridge's own. `/health` turns green once it is up.
9. In the Slack app's settings, open **App Manifest** and verify the events request URL. Slack sends a `url_verification` request to `/slack/events`, which the bridge answers now that it holds the signing secret.
10. Set `MEMORY_AI_DAILY_BUDGET_USD` on memory (see [Backfill and its cost](#backfill-and-its-cost)), then [install](#install).

**Run one replica only.** The reconcile cron is shared through the queue, but each process guards a running reconcile in memory, so two replicas can walk the same conversation at once. Cursor writes are compare-and-set, so a second walker stops rather than corrupting a cursor, but it still spends Slack calls and memory batches on duplicate work.

### Enterprise Grid

The bridge is untested on Enterprise Grid. A workspace inside a Grid org reports the org's id (`E…`) as its tenant, so `SLACK_TENANT_ID` must be that id, and then every member of the org counts as internal, not only members of this workspace. Memory lets every key holder read a `public` container, so a member of another workspace in the same org who holds a memory key could read this workspace's public channels.

The manifest asks for five user scopes, `channels:history`, `groups:history`, `channels:read`, `groups:read` and `users:read`, and subscribes only to user events: `message.channels`, `message.groups`, `member_joined_channel`, `member_left_channel`, `channel_left`, `group_left` and `user_change`. `app_uninstalled` and `tokens_revoked` are bot events, which need the `bot` scope and a bot user, so they are left out. A revoked or uninstalled token is found instead the next time a Slack call with it answers `invalid_auth`, `token_revoked` or `account_inactive`: the bridge revokes that user's memory keys, then deletes the token once memory acknowledges. If the person installed again after the work read the old token, the call is retried with the new token and nothing is revoked or deleted.

`member_joined_channel` is documented as a bot-user subscription. If Slack refuses it as a user event when the manifest is saved, remove it; the reconciler refreshes private channel membership every 6 hours (see [Known gaps](#known-gaps)).

## Install

Each person who wants their Slack channels in memory opens `https://<bridge host>/slack/install` and approves. The callback stores their token, encrypted with `SLACK_TOKEN_SECRET`, and queues a `slack.backfill` job. Installing again replaces the token and queues another backfill, which sends only what memory does not have yet.

An install from someone memory would give no key (a guest, someone from another organization, or a deactivated account, read from `users.info` with their new token) is refused at install with the 403 "No memory key for this account" page, and nothing is stored. A `memory connect` started by such a person keeps polling until its link expires. The check runs only at install: a token stored before someone became a guest or was deactivated stays stored, and the bridge keeps reading with it until it is revoked in Slack.

Public channels need one installer in total. A private channel needs one of its own members to install.

Before the first install, make sure memory's integration key is set (`MEMORY_INTEGRATION_KEY`) and memory is reachable from the bridge.

## Sign in for `memory connect`

The bridge is memory's identity integration: `memory connect` (memory runbook, Sign in with `memory connect`) sends the browser to `GET /slack/connect?link=<token>`, and the person signs in by installing the bridge. Set:

- on memory, `SIGN_IN_URL` to `<BRIDGE_PUBLIC_URL>/slack/connect` and `MEMORY_PUBLIC_URL` to memory's public origin;
- on the bridge, `MEMORY_PUBLIC_URL` to that same origin.

Without the bridge's `MEMORY_PUBLIC_URL`, `/slack/connect` answers 404 `CONNECT_NOT_CONFIGURED` and logs an error. A missing or malformed `link` is 400 `INVALID_REQUEST`.

`/slack/connect` is `/slack/install` with memory's link token kept on the state row, never in a URL, cookie or log line. The callback consumes the state, which clears the token, and installs the person's token exactly as an install does: signing in also starts tailing and backfilling their conversations. It then sends memory the person's profile, so memory knows a first-time installer, asks memory to vouch for them with the integration key, and redirects the browser to the finish page memory names, only if it is on `MEMORY_PUBLIC_URL`'s origin. The person goes back to the terminal, where `memory connect` saves their key.

When the sign-in cannot finish, the install usually still stands and the token stays stored (see the 403 case). The page says why:

- 403 "No memory key for this account": the person is a guest, from another organization, or deactivated. The bridge refused the install and stored nothing, or memory refused the sign-in and the install stands.
- 404 "This sign-in expired": memory's link is unknown, already used or past its 15 minutes. Run `memory connect` again.
- 502 "Sign-in could not be completed": memory could not be reached, refused the person's profile, answered something else, or named a finish page off `MEMORY_PUBLIC_URL`'s origin. The cause is in the bridge's error log. Run `memory connect` again.

## Backfill and its cost

The backfill job reads the installer's profile, then every public and private channel they are in (`users.conversations`), and for each one the last 30 days of history and the replies of every thread whose parent message is in those 30 days. A reply in the window under a parent older than 30 days is not read: Slack has no method that lists threads by reply time. Replies posted after the install arrive as events. It sends the messages to memory in pages of up to 200. A conversation already backfilled by an earlier installer is not read again from the start; it continues from its cursor.

A conversation that fails (memory down or timing out, a Slack network error) ends alone and the backfill goes on with the rest, then fails once at the end so the queue retries it; conversations already finished cost one page on the retry.

Slack calls are spaced per method to stay under Slack's limits (`apps/bridge/src/slack/limiter.ts`): about 50 history pages a minute, 200 messages each. A 429 pauses that method for its `Retry-After`.

The cost is in memory, not in the bridge. Memory makes one boundary-extraction model call per top-level message it receives, plus classification, memorizing and embedding per conversation (memory runbook, Cost). A 30-day backfill of a busy workspace is thousands of model calls. **Set `MEMORY_AI_DAILY_BUDGET_USD` on memory before the first install.** With a cap, memory defers work past the budget to the next UTC day; the bridge's deliveries are unaffected.

## Run locally

This dry run puts memory and the bridge on a laptop against a real Slack workspace, with no public URL. Events arrive over Socket Mode, and you install by pasting your own user token, so Slack never has to reach the laptop. `docker-compose.memory.yml` runs memory with its database, and with `--profile bridge` also `postgres:17` on host port 5461 and the bridge on port 3031.

1. Create a test app. At https://api.slack.com/apps choose **Create New App**, then **From a manifest**, pick the workspace, and paste `apps/bridge/slack-app-manifest.socket-mode.yaml` unchanged. It has the same scopes and user events as `slack-app-manifest.yaml`, with Socket Mode on and no request or redirect URL.
2. Generate the app-level token. On the app's **Basic Information** page, under **App-Level Tokens**, generate a token with the `connections:write` scope. Its `xapp-…` value is `SLACK_APP_TOKEN`. Copy the client id and client secret from **App Credentials** on the same page: the bridge still requires them at boot. It does not need the signing secret.
3. Install. Under **OAuth & Permissions**, choose **Install to Workspace** and approve. Slack then shows a **User OAuth Token**, `xoxp-…`. Copy it. It never goes on a command line, where it would end up in shell history.
4. Start the bridge's database and export `SLACK_TENANT_ID` (the `T…` in the Slack web client's address, `app.slack.com/client/T…`), a new `SLACK_TOKEN_SECRET` (such as the output of `openssl rand -base64 48`) and `SLACK_CHANNEL_ALLOWLIST` with the channels you want read:

   ```sh
   docker compose -f docker-compose.memory.yml --profile bridge up -d bridge-postgres
   ```

5. Paste the user token. The script reads it from stdin, checks with `auth.test` that it belongs to `SLACK_TENANT_ID` and holds the five user scopes, and runs the bridge's migrations. Then it does what the OAuth callback does: it stores the token encrypted and queues the 30-day backfill, which runs once the bridge starts.

   ```sh
   DATABASE_URL=postgresql://bridge:bridge@localhost:5461/bridge bun run --cwd apps/bridge install:token
   ```

   Paste the token, press Enter, then Ctrl-D. On macOS, `pbpaste | DATABASE_URL=… bun run --cwd apps/bridge install:token` does the same without showing the token.

6. Preview what the backfill will read. The preview reads Slack only: it opens no database, sends nothing to memory and calls no model.

   ```sh
   bun run --cwd apps/bridge preview
   ```

   Paste the token the same way. It lists every public and private channel the token's user is in and marks those on `SLACK_CHANNEL_ALLOWLIST`. For each listed channel it counts, over the last 30 days, the top-level messages the bridge would ingest and the thread replies under them (Slack's reply counts, bot replies included). Slack Connect channels are not counted, since memory starts them off. The last line is the expected number of boundary-extraction calls in memory, one per top-level message (memory runbook, Cost); replies join their thread's conversation without one. Classification, memorizing and embeddings come on top of that. History pages are spaced 1.2 seconds apart, so a busy channel takes a while. If the list is wrong, change `SLACK_CHANNEL_ALLOWLIST` before the next step.

7. Start memory, create its workspace and integration key (memory runbook, Set up a workspace and keys), export `MEMORY_INTEGRATION_KEY`, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` and `SLACK_APP_TOKEN`, then start everything:

   ```sh
   docker compose -f docker-compose.memory.yml up -d --build memory
   DATABASE_URL=postgresql://memory:memory@localhost:5460/memory bun run --cwd apps/memory setup:workspace --source slack
   docker compose -f docker-compose.memory.yml --profile bridge up --build
   ```

   Memory runs with `USE_STUB_AI=true` unless you export `USE_STUB_AI=false` and a provider key, so by default no model is called. The bridge logs `Connected to Slack Socket Mode`, runs the backfill, and from then on receives events over the connection. After a restart it reconnects and continues from its cursors.

Without a redirect URL, `/slack/install` and `memory connect` sign-in cannot finish. To test those, use `slack-app-manifest.yaml` with a public tunnel: set `BRIDGE_PUBLIC_URL` to the tunnel and `SLACK_SIGNING_SECRET`, and override `MEMORY_PUBLIC_URL` and `SIGN_IN_URL` alongside it.

To replay captured event envelopes against a running bridge that has `SLACK_SIGNING_SECRET` set, one envelope or a JSON array of them per file:

```sh
SLACK_SIGNING_SECRET=… bun apps/bridge/scripts/replay-events.ts events.json http://localhost:3031
```

The script signs each envelope with the given secret, prints the status of each post, and exits 1 if any failed.

## Jobs

| Queue             | Started by                        | Does                                                                                                                                                                        |
| ----------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `slack.event`     | `POST /slack/events`, Socket Mode | Turns one stored event into ops and delivers them                                                                                                                           |
| `slack.reconcile` | Cron, every 10 minutes            | Conversations taken off or put back on the allowlist, user directory (every 6 hours), conversation discovery, private membership, the off list, history and thread catch-up |
| `slack.backfill`  | OAuth callback, `install:token`   | The installer's profile, then their conversations, from the cursor or 30 days back                                                                                          |

Each conversation's progress is in `slack_conversation_cursors`; `history_ts` is the newest message memory has acknowledged, and every top-level message at or before it is in memory. A walk reads every page from 24 hours before `history_ts` (30 days back for a conversation never read) up to now, then sends what is new or edited oldest page first, moving `history_ts` after each page memory acknowledges, so a walk cut short starts the next one from the last acknowledged page. A walk holds its whole window in the bridge's memory while it sends. Thread progress is in `slack_thread_cursors`. A thread whose parent and replies were all deleted in Slack loses its row there the next time a walk asks Slack for it.

Once every 24 hours per conversation (`deep_walked_at`), a walk reads back the whole 30 days instead of 24 hours. A message memory already has and that was not edited is not sent again. An edited one is, and every thread whose parent names a newer reply than the one memory acknowledged is read again from that reply. So a reply or an edit whose event was lost reaches memory within a day, as long as its top-level message or thread parent is from the last 30 days.

A conversation that fails during reconcile ends alone with its cursor where it was; the pass goes on and finishes with one warning, `Reconcile pass finished with failed conversations`, whose `failed` field counts them. A pass with no failure logs `Reconcile pass finished` at info level instead. The next pass, 10 minutes later, retries them. Each failure is logged at error level with its `channelId`.

When a channel is made private or public, the next reconcile pass sees the new visibility in `users.conversations`, sends memory the container again (with its members when it became private) and only then reads its history, so memory follows within one reconcile interval. When Slack delivers the `channel_convert_to_private` or `channel_convert_to_public` message, the event sends the same within seconds.

### Channels memory is off for

People switch memory off for a channel in memory (`memory channels off <ref>`), and Slack Connect conversations start off. The bridge still sends every conversation's container and members, so each can be listed and switched, but it reads no history or replies from one that is off. Events from it still go to memory, which refuses its messages with `container_off` and stores none of them. A channel shared with another organization after the bridge first saw it is reported on the next reconcile pass, and memory switches it off then; messages posted in the up to 10 minutes before that pass are still ingested.

The bridge keeps no copy of the switch. Each reconcile pass sends the containers first, then asks memory which conversations are off (`GET /api/ingest/v1/containers/off`) and reads history only for the rest. An off conversation is paused: its cursor stays where it was. Events are sent whatever the switch says, so a conversation switched on takes its next event at once. When memory refuses a message with `container_off`, the bridge does not retry it and the event ends `skipped` with `conversation_off`.

A conversation switched on again is read from its cursor, 24 hours before the last message memory acknowledged, so every top-level message posted while it was off is read on the next pass, along with the threads under them. A conversation never read gets the normal 30-day backfill.

If memory cannot answer which conversations are off, the pass reads no history for any conversation and counts every conversation as failed in its closing warning; the next pass asks again. A backfill job in that state fails and is retried by the queue.

### Limit the bridge to listed channels

By default the bridge reads every channel its installers can read. Set `SLACK_CHANNEL_ALLOWLIST` to a comma-separated list of channel ids, such as `C0123ABCD,G0456EFGH`, and it reads only those. Spaces around the ids are ignored. Channel ids start with `C`, and private channels created long ago have `G` ids. Any other entry stops the bridge at boot with a message naming it, a DM's `D…` id included, since the bridge never reads DMs. Unset or empty means no list. The list is read at boot, so a change takes a redeploy.

With a list set, for a conversation not on it:

- An event that names it is answered 200 and dropped before it is stored, so its text is never written to the bridge's database. Events that name no conversation, such as `user_change`, are handled as usual.
- Reconcile and backfill do not read it: no `conversations.info`, `conversations.members`, `conversations.history` or `conversations.replies` call, and nothing about it (container, members, messages) is sent to memory.
- An event stored before the list was set or narrowed is skipped without a Slack call and ends `skipped` with `conversation_not_allowed`.
- A mention of it in a message from a listed conversation shows its id, never its name.
- A message from it that someone shares, forwards or links into a listed conversation is left out of that message, which keeps only its own text. A quote that names no source conversation is left out too.

What the list does not do:

- The user directory is still synced: the bridge stores every Slack user's profile in its database every 6 hours, and sends memory the profile changes of people memory already has.
- `users.conversations` still returns every channel of each installed user. The bridge goes through that list in its process memory and stores nothing of the channels not on it.
- An event for a listed conversation is stored whole until it is handled, usually within seconds, so a quote from an unlisted conversation sits in the bridge's `slack_events` table for that long. An event that ends `dead` keeps its payload.

A conversation added to the list is read on the next reconcile pass, from its cursor or 30 days back.

#### Taking a conversation off the list

A conversation the bridge has mirrored that is not on the list is hidden in memory at once and deleted 24 hours later. The 24 hours are the undo window. The bridge checks on boot and at the start of every reconcile pass.

- Hidden: the conversation, its threads, and the memos written from them disappear from search, memos, recall, the channel list and every other read in memory, memos that also draw on other conversations included. A memo written from another conversation that cites one of its messages stays visible until the purge (memory runbook, [Hiding and deleting a container](../memory/runbook.md#hiding-and-deleting-a-container)). Memory takes no new messages for it. Nothing is deleted yet.
- Put back on the list within the 24 hours (which takes a redeploy), it is shown again on boot with everything memory had, and reading continues from its cursor.
- Still off the list after 24 hours, it is deleted from memory: the conversation, its threads, their messages and conversations, and every memo citing any of their messages, including memos that also cite other conversations. Once memory confirms, the bridge deletes its own rows for it: the `slack_channels` row, its cursors, and the stored events that name it. Put back on the list after that, it is read from scratch with the 30-day backfill. If the bridge stopped between memory's delete and its own, the next pass that finds the conversation back on the list sees memory no longer has it and deletes the bridge's rows then.
- Stored events from conversations still on the list that quote the removed one are kept. The quote filter drops the quote when those events are delivered. Any of them that are `dead` stay in `slack_events` until removed by hand.
- A quote already delivered to memory is not touched. A message in a listed conversation that shared or forwarded a message from the removed one while both were listed keeps the quoted text in its own content, so search, conversation reads and the memos built from it still show that text after the hide and the purge.

The 24 hours count from the first pass that saw the conversation off the list. A DM or group DM an earlier install mirrored is never on the list, so with a list set it is hidden and deleted the same way. Each pass sends the hide again, so a crash or memory being down only delays a step; a failed pass logs `Removing conversations off the allowlist failed` and the next pass tries again. To see what is waiting:

```sql
SELECT channel_id, marked_at, purge_after FROM slack_channel_removals WHERE tenant_id = 'T…' ORDER BY purge_after;
```

To find a conversation's id, open it in Slack in a browser: the address ends in the id, `app.slack.com/client/T…/C…`. For a channel the id is also at the bottom of the channel details, opened by clicking the channel name.

A Slack Connect channel on the list still starts switched off in memory, like any conversation shared with another organization (see [Channels memory is off for](#channels-memory-is-off-for)). Someone with access switches it on with `memory channels on <ref>`.

## Events that did not arrive in memory

Every event has a row in `slack_events`:

```sql
SELECT id, event_type, status, last_error, received_at, processed_at
FROM slack_events
WHERE tenant_id = 'T…' AND status IN ('dead', 'skipped')
ORDER BY received_at DESC
LIMIT 50;
```

- `received`: queued, not yet handled.
- `delivered`: memory acknowledged every op.
- `skipped`: nothing to deliver; `last_error` holds the reason.
- `dead`: memory refused the ops for good (`last_error` starts with memory's rejection code, see the memory runbook), or the event still failed after 12 retries, about 35 minutes (`retries_exhausted: …`). Memory being down and memory refusing `MEMORY_INTEGRATION_KEY` (401 or 403, a wrong or rotated key) are both retried, so a key fixed within those minutes loses no event; after that, requeue the dead rows (see [Requeue an event](#requeue-an-event)).

A row holds the Slack payload, message text included, only while it is `received` or `dead`. Settling it `delivered` or `skipped` empties the payload, so the bridge keeps no text of a conversation memory is off for, and no second copy of what memory already has. To see why an event was skipped, read `last_error` and the `Skipped a Slack event` log line.

The skip reasons:

- `bot_message`, `bot_user`: bot posts and bot profiles are not ingested.
- `subtype:<subtype>`: a system message such as a join or a topic change. Only plain messages, `thread_broadcast`, `me_message` and the text of `file_share` are ingested.
- `no_author`, `no_text`, `author_unavailable`: the message has no user, no text, or its author could not be read with any installer's token.
- `conversation_not_visible`: no installer can read the conversation.
- `conversation_off`: memory refused the message with `container_off` because it is off for the conversation, see [Channels memory is off for](#channels-memory-is-off-for). Delete events in it are still delivered.
- `conversation_not_allowed`: the event, stored before the conversation left `SLACK_CHANNEL_ALLOWLIST`, names a conversation not on it. Delete events included.
- `public_conversation`: a member event for a public channel. Memory needs no member list for public channels.
- `channel_id_changed`: Slack moved a channel to a new id. Not handled, see below.
- `not_a_channel`: a message from a DM, a group DM or an app's home tab. The bridge reads channels only.
- `unhandled:<type>`: an event type the bridge does not use.
- `malformed:<type>`, `malformed_envelope`: the payload did not match the documented shape.

Channel names and kinds are cached in `slack_channels` and read again from Slack once older than 6 hours, so a rename reaches memory with the first message after that, or at once for a non-public conversation when someone joins or leaves it. A change of visibility is followed sooner, see [Jobs](#jobs). A mention of another channel that Slack sent without a label gets the cached name only when that channel is public; otherwise it shows the channel id, as Slack shows non-members only "private channel".

### Requeue an event

Once the cause is fixed (memory redeployed, a missing author ingested), put the event back on the queue. The worker handles only rows in `received`, and the queue row may be completed, in the DLQ or already deleted by queue retention, so reset both in one transaction:

```sql
BEGIN;
UPDATE slack_events SET status = 'received', last_error = NULL, processed_at = NULL
WHERE tenant_id = 'T…' AND id = 'sev_…' AND status = 'dead';
INSERT INTO queue_messages (id, queue_name, workspace_id, payload, process_after, inserted_at)
VALUES ('queue_sev_…', 'slack.event', 'T…', '{"workspaceId": "T…", "slackEventId": "sev_…"}', NOW(), NOW())
ON CONFLICT (id) DO UPDATE SET
  process_after = NOW(), claimed_at = NULL, claimed_by = NULL, claimed_until = NULL, claimed_count = 0,
  failed_count = 0, last_error = NULL, dlq_at = NULL, completed_at = NULL, cancelled_at = NULL;
COMMIT;
```

Replace `T…` with `SLACK_TENANT_ID` and `sev_…` with the row's `id`. Check that the `UPDATE` reports one row before you commit. A requeued message is sent with today's state of its author and conversation; an edit or delete that happened since then has its own event.

Failed `slack.reconcile` and `slack.backfill` jobs are in `queue_messages` with `dlq_at` set and `last_error`, after 5 retries. A failed reconcile needs nothing: the next cron tick starts a fresh one. A failed backfill needs nothing either: every reconcile pass walks every conversation of every installed user, the installer's included, and continues an unfinished walk from its cursor, or starts the 30 days for a conversation the backfill never reached. Installing again also queues a new backfill.

## Known gaps

- **A lost delete never heals.** Reconcile reads history, and a deleted message is simply absent from it. If the `message_deleted` event is lost, the message stays in memory. The exception is a deleted thread parent that still has replies: Slack leaves a `tombstone` in its place, and reconcile sends its delete when it reads the tombstone: within the 24-hour overlap, or within 30 days on the daily walk.
- **A lost leave keeps a removed person reading.** When the leave or remove event for a private conversation is lost, the removed person can still read that conversation's new memos until the bridge refreshes its member list. The list is refreshed once the last snapshot is 6 hours old, on the next reconcile pass, so the worst case is 6 hours plus one reconcile interval (10 minutes).
- **Private membership goes stale without an installed member.** A private channel's member list is read with an installer's token. When the last installed member leaves, the bridge can no longer read the list, so it sets the channel's members in memory to nobody, and nobody can read it there until an installed member is in it again: the first event or reconcile pass that can read it then sends a fresh list. If that last leave event is lost, memory keeps the last member list it was sent.
- **A channel made private that no installer is in is never read again.** Reconcile finds visibility changes in the installers' own conversation lists. A channel made private that no installed user belongs to is in none of them, so memory keeps what it had, still `public`, until someone removes it by hand.
- **Replies under a parent older than 30 days are not backfilled.** Threads are found from parents in the backfill window; a recent reply under an older parent reaches memory only through its event.
- **Replies posted while a conversation was off can be missed.** When it is switched on again, a reply posted while it was off is read within a day if its parent is from the last 30 days. Under an older parent it is read only if a reply memory already has is within 24 hours of the last message memory acknowledged before the switch, or later.
- **`channel_id_changed` is skipped.** A channel Slack moves to a new id (for example when a workspace joins a Grid org) appears in memory as a new conversation from the next reconcile, and the old one keeps its messages.
- **Bots and files are skipped.** Bot messages and bot users are never ingested. A file share keeps only its text; the file is not read.
- **A reply to a quiet thread, whose event was lost, can take a day.** Every pass checks threads whose parent it reads in the 24-hour overlap, or whose stored latest reply is in that window. A reply to a thread quiet for more than a day is found by the daily walk over 30 days, so within a day, when its parent is from the last 30 days; under an older parent it is found only if its event arrives.
- **An edit to an older message, whose event was lost, can take a day or never heal.** An edit to a top-level message from the last 30 days heals on the daily walk. An edit to an older top-level message, or to a reply in a thread that has had no reply in the last day and none memory lacks, heals only if its `message_changed` event arrives.
- **A message memory refuses for good is dropped by reconcile.** When memory refuses a reconciled message for good (a rejection such as `placement_changed` or `order_key_conflict`, still rejected after a refresh, or a batch memory refuses outright), the bridge sends the rest of its page one message at a time, logs `Memory refused a reconciled message for good` with the conversation, the message's `ts` and memory's answer, and moves on. The message is not sent again unless it is edited. Memory being down or unreachable is different: the cursor stays and the next pass sends the page again.
- **`slack_events` is never pruned.** Rows stay after they settle, without their payload unless `dead`.
