---
name: monitor-prod
description: >-
  Use after a merge to main or a deploy, or when asked to verify production, confirm a
  revision is live, watch a rollout, or investigate post-deploy behavior in Threa.
  Drives `bun run monitor` (scripts/monitor), the read-only CLI that proves which revision
  each plane serves, probes liveness, compares outbox/queue/agent/log signals against the
  pre-deploy window, and watches for regressions.
---

# Monitor prod

Use `bun run monitor` (`status`, `verify --sha`, `watch`, `logs`, `deploys`; `--help` owns flags, sections, JSON shapes and exit codes) instead of hand-rolled `gh run list` loops, asset-chunk greps or ad hoc Railway and DB queries. Dig only where its findings point.

- A Railway row reading `SKIPPED (No changes to watched files)` at the expected sha is a pass.
- A frontend `✗` naming a failed CI run means Deploy Cloudflare never started. A rerun is a deploy: Kris decides, as for rollbacks and restarts.
- A queue with ready jobs and an old oldest-age means workers are not claiming.
- Thresholds and noise patterns live in `scripts/monitor/config.ts`; tune them there with the reason.
- Green pipelines without a revision row are not proof the change is live.
