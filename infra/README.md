# Infrastructure and recovery

A public checkout can validate configuration and rehearse a restore with synthetic data. Live plans run on a trusted private checkout. They execute code with cloud credentials and can contain infrastructure IDs, operator identities and sensitive state. Never run an unreviewed PR against a live account or publish raw plans, state or backup files.

## Local checks

With Bun, Terraform 1.10 or later, Docker, OpenSSL, age and shasum installed, run from the repository root.

```sh
bun install --frozen-lockfile
bun run infra:validate
infra/backup/drill.sh
```

Validation uses isolated Terraform data directories, mock providers and a synthetic Railway project. The drill creates disposable PostgreSQL 17 databases, exports both through the real exporter with a local upload stub, verifies the encrypted manifest and restores into a network-isolated pgvector container. It needs no cloud credentials. The ingress tests exercise the Worker separately.

When changing providers, run `terraform providers lock -platform=linux_amd64 -platform=darwin_arm64` in each affected Terraform root after initialization. Commit the generated lock file so Linux CI and Apple Silicon can both verify the installed packages in read-only mode.

## Ownership and private inputs

Keep deployment inputs outside Git. Supply them through the environment on a trusted runner. A missing credential or a failed inventory is a failed check.

- Both Terraform roots use separate keys in a private S3 bucket in Stockholm. Set `TF_STATE_BUCKET` to the existing state bucket, `TF_STATE_ACCOUNT_ID` to its owner and select AWS credentials with `AWS_PROFILE` or the standard AWS credential chain. The AWS CLI checks versioning first. Grant access to the relevant state key and its `.tflock` object. State contains the existing backend IAM key. Restrict its readers and retain old versions. Keep database passwords and the age identity out of Terraform.
- AWS manages uploads, backend IAM and MediaConvert. Set `TF_VAR_aws_account_id`, `TF_VAR_account_suffix` and `TF_VAR_app_origins` (JSON array). Keep the original account suffix, region and state key for an existing installation. Check the first plan for unexpected creates before any apply.
- Cloudflare needs `CLOUDFLARE_API_TOKEN`, `TF_VAR_account_id`, `TF_VAR_backup_bucket` and `TF_VAR_notice_bucket`. The two buckets have different jurisdictions. Set `TF_VAR_edge` and `TF_VAR_notice_access` to private JSON matching [the test fixture](cloudflare/storage.tftest.hcl) to adopt workspace routing, KV, selected DNS records and notice Access policies. Keep supplying those objects once adopted. Use stable map keys. The service token ID identifies an existing credential. Its secret stays outside Terraform. Wrangler still owns the backoffice route, Worker deployments and code. Set `BACKUP_PAGES_PROJECT` and `NOTICE_PAGES_PROJECT` for `infra/pages.sh` to check the two R2 bindings and required variable names without importing secrets.
- Railway CLI uses its linked project. Set `RAILWAY_PROJECT_ID`, `RAILWAY_ENVIRONMENT_ID`, `SOURCE_REPO` (owner/repo), `PG_SERVICE`, `PG_VOLUME` and `BACKUP_SERVICE`. Select the active primary and its mounted volume explicitly. The recovery partial assumes a lowercase service name for private DNS. Keep retired volumes outside the partial. If an active database already uses a TOML file, migrate that ownership separately before adoption. Per-app TOML continues to own the backend, control plane and read proxy. Service variables remain unmanaged. Check the primary host in every client, including cache maintenance and the exporter, after a cutover.

## Adoption and drift

```sh
bun run infra:plan aws
bun run infra:plan cloudflare
bun run infra:plan railway
bun run infra:plan recovery
bun run infra:drift
```

The plan commands exit 0 for no changes, 2 for a proposed change and 1 on error. Use each PR's reviewed commit in a separate trusted checkout. Share only sanitized change counts and decisions. For existing Cloudflare resources, accept only imports with zero adds, updates and destroys. Set `TF_VAR_import_existing=false` only for an entirely new installation. Railway adoption must show no changes. Inspect the selected project, mount, schedules and resource ownership before approving any separate apply. Review an empty follow-up plan after import. A fresh database requires a data restore and service configuration before traffic.

Schedule `bun run infra:drift` from the repository root on a private runner with the same environment, Railway link and authenticated Cloudflare CLI (`cf`, `CLOUDFLARE_ACCOUNT_ID`). The [crontab template](drift.cron) checks at 09:00 and 21:00 on a UTC host, when a missed export exceeds the 18-hour threshold. Set the private paths and configure cron mail or alert on nonzero exit. Never point the runner at a directory that checks out unreviewed changes. The command checks all four plans, both Pages projects and backup freshness even when a provider fails. It emits only a summary. Run an individual plan privately to investigate. The public workflow never applies, imports or runs credentialed plans.

## Off-site backups

1. On a private EU R2 bucket, bind `ARCHIVE` to the Pages production environment with jurisdiction `eu`. Deploy only [ingest](backup/ingest) in advanced mode. Generate a random 32-byte upload token encoded as lowercase hex. Set the Worker secret `UPLOAD_HASH` to SHA-256 of that hex text without a trailing newline, encoded as lowercase hex. Keep the token itself only on the exporter. Verify the Pages binding and secret before enabling uploads. The Worker accepts create-only PUTs. Bucket administrators can still delete objects.
2. Generate an age identity offline and escrow a second copy independently. Use only its public recipient on Railway. Provision the dedicated `threa_backup` role with login, `pg_read_all_data`, `BYPASSRLS` and read-only transactions by default. Scope its access to the two application databases. Verify that it has no write grants.
3. Deploy only [exporter](backup/exporter) as the backup service. Set `PGHOST` to the primary's private Railway hostname, `PGPASSWORD` to the backup role password, `UPLOAD_URL` to the HTTPS Pages origin, `UPLOAD_TOKEN` and `AGE_RECIPIENT`. Leave `PREFIX` unset. The cron starts twice daily at 02:17 and 14:17 UTC. The final encrypted manifest marks a complete upload.
4. Run `bun infra/backup/status.ts` with the authenticated Cloudflare CLI and bucket inputs. It checks the commit marker and visible chunk sequence and fails at 18 hours. Only a restore verifies the final chunk and content hashes. For a full drill, use a trusted Docker host with encrypted Docker data storage for restored rows, an encrypted `TMPDIR`, Bun, age and shasum. Set `AGE_IDENTITY` to the absolute private key path, `CHECK_WORKSPACE` and `CHECK_MESSAGE` to a known pair present at backup time. Run `infra/backup/restore-check.sh "$RUN_ID"` with the returned set ID. The checker verifies all ciphertext hashes, restores both databases and checks the marker, roles and vector index. It discards the restored instance.
5. For actual recovery, fence writers and preserve the source. Restore to a new isolated target. Reissue role passwords separately. The databases are dumped sequentially, so reconcile cross-database writes and external side effects. Verify access to uploads and application encryption keys separately. Repoint clients and resume workers only after explicit cutover approval.
