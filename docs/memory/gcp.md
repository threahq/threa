# Run memory and the Slack bridge on Google Cloud

This sets up the memory service (`docs/memory/runbook.md`) and the Slack bridge (`docs/bridge/runbook.md`) in one Google Cloud project, calling Anthropic and OpenAI with your own keys, and reading only the Slack channels you list.

What it creates:

- Two Cloud Run services, `memory` and `bridge`, one instance each.
- One Cloud SQL for PostgreSQL 17 instance with two databases, `memory` and `bridge`.
- Secrets in Secret Manager and two images in Artifact Registry.

Slack messages from the listed channels are stored in Cloud SQL. Their text is sent to Anthropic (placing messages into conversations, memos, search rewrites) and OpenAI (relevance scoring and embeddings), and nowhere else. Deleting a message in Slack wipes its text and embedding in memory; memos already written from it stay.

The commands follow Google's documentation. The setup has not yet been run end to end on Google Cloud. The same images have run on a laptop against a real Slack workspace over Socket Mode (bridge runbook, Run locally).

## Before you start

You need:

- `gcloud`, `docker` and `bun` on your machine, the [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy), and a checkout of this repository.
- A Google Cloud project where you can create Cloud Run services, Cloud SQL instances, secrets and service accounts.
- API keys for Anthropic and OpenAI.
- Permission to create an app in the Slack workspace, and the ids of the channels to read. A channel's id is at the bottom of its details in Slack, opened by clicking the channel name.

Both services must be reachable from the internet without Google sign-in: people's browsers open the bridge's sign-in routes, and their `memory` CLI calls memory. Every memory route needs a memory key or belongs to the sign-in flow, and the bridge's sign-in routes finish only through Slack's OAuth. If your organization's policy forbids `allUsers` on Cloud Run, sort that out first.

The bridge receives Slack events over Socket Mode: with `SLACK_APP_TOKEN` set, it opens a connection to Slack and events arrive over it, so Slack never calls the bridge and there is no events endpoint or signing secret. That needs one bridge instance that is always on with CPU always allocated (`--min-instances=1 --no-cpu-throttling`), which this setup already runs for the bridge's job queue. The bridge stays public for its sign-in routes (`/slack/install`, `/slack/connect` and the OAuth callback). To receive events over HTTP instead, see [Events over HTTP](#events-over-http).

Set these in the shell you will use for every step:

```sh
export PROJECT=your-project-id
export REGION=europe-north1
gcloud config set project "$PROJECT"

export PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
export INSTANCE="$PROJECT:$REGION:memory-pg"
export IMAGES="$REGION-docker.pkg.dev/$PROJECT/memory"
export TAG=$(git rev-parse --short HEAD)
export RUN_SA="memory-run@$PROJECT.iam.gserviceaccount.com"
export MEMORY_URL="https://memory-$PROJECT_NUMBER.$REGION.run.app"
export BRIDGE_URL="https://bridge-$PROJECT_NUMBER.$REGION.run.app"

# Prompts for a value without echoing it and stores it as a secret, with no trailing newline.
put_secret() { printf '%s: ' "$1"; read -rs value; echo; printf '%s' "$value" | gcloud secrets create "$1" --data-file=-; }
```

`MEMORY_URL` and `BRIDGE_URL` are the addresses Cloud Run gives services with these names. They are known before the first deploy, which the Slack app needs.

## 1. Project services, service account and image registry

```sh
gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com

gcloud iam service-accounts create memory-run
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$RUN_SA" --role=roles/cloudsql.client
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$RUN_SA" --role=roles/secretmanager.secretAccessor

gcloud artifacts repositories create memory --repository-format=docker --location="$REGION"
gcloud auth configure-docker "$REGION-docker.pkg.dev"
```

## 2. Database

```sh
gcloud sql instances create memory-pg --database-version=POSTGRES_17 --edition=enterprise \
  --cpu=1 --memory=3840MB --region="$REGION" --storage-size=20GB --storage-auto-increase

gcloud sql databases create memory --instance=memory-pg
gcloud sql databases create bridge --instance=memory-pg

export MEMORY_DB_PASSWORD=$(openssl rand -hex 24)
export BRIDGE_DB_PASSWORD=$(openssl rand -hex 24)
gcloud sql users create memory --instance=memory-pg --password="$MEMORY_DB_PASSWORD"
gcloud sql users create bridge --instance=memory-pg --password="$BRIDGE_DB_PASSWORD"

printf '%s' "postgresql://memory:$MEMORY_DB_PASSWORD@/memory?host=/cloudsql/$INSTANCE" | gcloud secrets create memory-database-url --data-file=-
printf '%s' "postgresql://bridge:$BRIDGE_DB_PASSWORD@/bridge?host=/cloudsql/$INSTANCE" | gcloud secrets create bridge-database-url --data-file=-
```

`--edition=enterprise` matters: without it PostgreSQL 17 is created on the Enterprise Plus edition, which costs more. Memory's first boot runs `CREATE EXTENSION vector`. Cloud SQL ships pgvector, and a user created this way may create extensions.

The two services open up to 62 connections between them. An instance with 3.75 GB allows 100.

## 3. Provider keys

```sh
put_secret anthropic-api-key
put_secret openai-api-key
```

## 4. Build and push the images

From the repository root:

```sh
docker build --platform linux/amd64 -f Dockerfile.memory -t "$IMAGES/memory:$TAG" .
docker build --platform linux/amd64 -f Dockerfile.bridge -t "$IMAGES/bridge:$TAG" .
docker push "$IMAGES/memory:$TAG"
docker push "$IMAGES/bridge:$TAG"
```

## 5. Deploy memory

Write `memory.env.yaml` outside the repository, with your own two URLs in place of the placeholders (`echo "$MEMORY_URL" "$BRIDGE_URL"` prints them):

```yaml
MEMORY_PUBLIC_URL: https://memory-000000000000.europe-north1.run.app
SIGN_IN_URL: https://bridge-000000000000.europe-north1.run.app/slack/connect
MEMORY_AI_DAILY_BUDGET_USD: "5"
MEMORY_MODEL_OVERRIDES: >-
  {"boundary-extraction":{"modelId":"anthropic:claude-haiku-5-5"},
  "memo:classifier":{"modelId":"anthropic:claude-haiku-5-5"},
  "memo:memorizer":{"modelId":"anthropic:claude-haiku-5-5"},
  "memo:reranker":{"modelId":"anthropic:claude-haiku-5-5"},
  "search:expansion":{"modelId":"anthropic:claude-haiku-5-5"},
  "search:refine":{"modelId":"anthropic:claude-haiku-5-5"},
  "decisions":{"modelId":"openai:gpt-6-luna"},
  "embedding":{"modelId":"openai:text-embedding-3-small"}}
```

`decisions` here is a language model, which keeps the deployment to two providers (memory runbook, Without a decision model). To run TypeSafe's decision model instead, set it to `typesafe:jev-1.13.0`, store a `typesafe-api-key` secret, and add `TYPESAFE_API_KEY=typesafe-api-key:latest` to `--set-secrets` below.

`MEMORY_AI_DAILY_BUDGET_USD` caps model spend per UTC day. Work past the cap waits for the next day. Set it before the first Slack install: a backfill of 30 days is thousands of model calls (memory runbook, Cost).

```sh
gcloud run deploy memory --image="$IMAGES/memory:$TAG" --region="$REGION" \
  --service-account="$RUN_SA" --add-cloudsql-instances="$INSTANCE" \
  --min-instances=1 --max-instances=1 --no-cpu-throttling --cpu=1 --memory=1Gi \
  --allow-unauthenticated --env-vars-file=memory.env.yaml \
  --set-secrets=DATABASE_URL=memory-database-url:latest,ANTHROPIC_API_KEY=anthropic-api-key:latest,OPENAI_API_KEY=openai-api-key:latest

curl "$MEMORY_URL/health"
```

`--no-cpu-throttling` and `--min-instances=1` are required for both services: they run their job queues in the same process as the HTTP server, and Cloud Run otherwise stops the CPU between requests. `/health` answers `{"status":"ok"}` once the first boot has run the migrations. If boot fails, the log names the variable or the model path at fault:

```sh
gcloud run services logs read memory --region="$REGION" --limit=50
```

## 6. Create the workspace and its integration key

In a second terminal, open a tunnel to the database. The proxy signs in with Application Default Credentials, which the first command sets up:

```sh
gcloud auth application-default login
cloud-sql-proxy --port 5433 "$INSTANCE"
```

In the first:

```sh
DATABASE_URL="postgresql://memory:$MEMORY_DB_PASSWORD@localhost:5433/memory" bun run --cwd apps/memory setup:workspace --source slack
```

It prints `MEMORY_WORKSPACE_ID` and `MEMORY_INTEGRATION_KEY`. The key is shown once. Store it, pasting the `mem_ik_…` value at the prompt, then stop the tunnel:

```sh
put_secret memory-integration-key
```

Run `setup:workspace` once. Each run creates another workspace.

## 7. Create the Slack app

1. Copy `apps/bridge/slack-app-manifest.socket-mode.yaml` and add the OAuth callback under `oauth_config`, with the host of `$BRIDGE_URL`:

   ```yaml
   oauth_config:
     redirect_urls:
       - https://bridge-000000000000.europe-north1.run.app/slack/oauth/callback
     scopes: ...
   ```

   Without it, `/slack/install` and `memory connect` sign-in cannot finish. An app already made from the Socket Mode manifest needs only the URL, added under **OAuth & Permissions**, **Redirect URLs**.

2. At https://api.slack.com/apps choose **Create New App**, then **From a manifest**, pick the workspace, and paste the manifest. It asks for user scopes on public and private channels only. It has no bot user and cannot post.
3. On **Basic Information**, under **App-Level Tokens**, generate a token with the `connections:write` scope. Store it, the client secret from **App Credentials** on the same page, and a new token-encryption secret, and keep the client id for the next step:

```sh
put_secret slack-app-token
put_secret slack-client-secret
openssl rand -base64 48 | tr -d '\n' | gcloud secrets create slack-token-secret --data-file=-
```

`slack-token-secret` encrypts the stored Slack tokens. Changing it later makes every stored token unreadable, and everyone has to install again.

To check the channel list before anything is stored, install the app to yourself from **OAuth & Permissions**, then paste the `xoxp-…` user token Slack shows into `bun run --cwd apps/bridge preview` with `SLACK_CHANNEL_ALLOWLIST` exported (bridge runbook, Run locally, step 6). It lists the allowlisted channels by name, with their message counts over the last 30 days, and reads Slack only.

## 8. Deploy the bridge

Write `bridge.env.yaml` outside the repository:

```yaml
BRIDGE_PUBLIC_URL: https://bridge-000000000000.europe-north1.run.app
MEMORY_BASE_URL: https://memory-000000000000.europe-north1.run.app
MEMORY_PUBLIC_URL: https://memory-000000000000.europe-north1.run.app
SLACK_TENANT_ID: T0000000000
SLACK_CLIENT_ID: "0000000000.0000000000"
SLACK_CHANNEL_ALLOWLIST: C0000000001,C0000000002,C0000000003
```

`SLACK_TENANT_ID` is the `T…` in the Slack web client's address, `app.slack.com/client/T…`. Keep the quotes around the client id, or YAML reads it as a number. `SLACK_CHANNEL_ALLOWLIST` is the list of channels the bridge may read; it reads no other conversation (bridge runbook, Limit the bridge to listed channels). The bridge reads the list at boot, so changing it means deploying again with the new file.

```sh
gcloud run deploy bridge --image="$IMAGES/bridge:$TAG" --region="$REGION" \
  --service-account="$RUN_SA" --add-cloudsql-instances="$INSTANCE" \
  --min-instances=1 --max-instances=1 --no-cpu-throttling --cpu=1 --memory=1Gi \
  --allow-unauthenticated --env-vars-file=bridge.env.yaml \
  --set-secrets=DATABASE_URL=bridge-database-url:latest,SLACK_APP_TOKEN=slack-app-token:latest,SLACK_CLIENT_SECRET=slack-client-secret:latest,SLACK_TOKEN_SECRET=slack-token-secret:latest,MEMORY_INTEGRATION_KEY=memory-integration-key:latest

curl "$BRIDGE_URL/health"
```

The bridge must stay at one instance. It paces its Slack calls in process, and a second instance would double them.

The bridge's log shows `Connected to Slack Socket Mode` once events can arrive:

```sh
gcloud run services logs read bridge --region="$REGION" --limit=50
```

## 9. Install and use

1. Open `$BRIDGE_URL/slack/install` in a browser and approve. The bridge stores your Slack token and backfills the last 30 days of the listed channels you can read. A public channel needs one installer in total; a private channel needs one of its own members.
2. Get a personal key on your machine: `npx -y -p @threahq/cli memory connect --url "$MEMORY_URL"`. It signs you in through the same Slack install.
3. A channel shared with another organization (Slack Connect) starts switched off in memory even when it is on the allowlist. List the channels with `npx -y -p @threahq/cli memory channels` and switch one on with `memory channels on <ref>`.
4. Query with `memory search`, `memory recall` and `memory messages`, or give an agent the same queries with `memory mcp serve` (`packages/cli/README.md`). `memory skill install` installs an agent skill that explains the commands.

Memos are not immediate: a channel's conversations are judged once it has been quiet for 30 seconds. `gcloud run services logs read bridge --region="$REGION"` shows each backfill and reconcile pass.

## Events over HTTP

To have Slack post events to the bridge instead of holding a Socket Mode connection, use `apps/bridge/slack-app-manifest.yaml` in step 7, replacing `bridge.example.com` in its two URLs with the host of `$BRIDGE_URL`, and skip the app-level token. Store the signing secret from **App Credentials** with `put_secret slack-signing-secret`, and in step 8 pass `SLACK_SIGNING_SECRET=slack-signing-secret:latest` in place of `SLACK_APP_TOKEN`. Once the bridge is up, open **App Manifest** in the Slack app's settings and verify the events request URL; Slack calls `/slack/events`, which the bridge then answers.

## Update

Check out the new revision, set `TAG` again, repeat step 4, then:

```sh
gcloud run deploy memory --image="$IMAGES/memory:$TAG" --region="$REGION"
gcloud run deploy bridge --image="$IMAGES/bridge:$TAG" --region="$REGION"
```

Each service runs its own migrations on boot. To change a setting, add `--env-vars-file` with the edited file to the same command.

## Remove

```sh
gcloud run services delete bridge --region="$REGION"
gcloud run services delete memory --region="$REGION"
gcloud sql instances delete memory-pg
```

Deleting the instance deletes every stored message and memo. Then delete the Slack app at https://api.slack.com/apps, which revokes every token it issued, and the secrets with `gcloud secrets delete`.

## Known limits on Cloud Run

- Memory's `/readyz` may not answer through a `run.app` address: Cloud Run reserves some paths that end in `z`. Use `/health`.
- Both services rate-limit by client address and trust one proxy hop. Behind a load balancer in front of Cloud Run every client would share the load balancer's address, so use the `run.app` addresses directly or expect the per-address limits (20 sign-in pages a minute) to apply to everyone at once.
- The database connection uses Cloud Run's built-in Cloud SQL socket. A private-IP connection works too: use an ordinary `postgresql://user:password@10.x.x.x:5432/memory` URL and give the services VPC egress.
