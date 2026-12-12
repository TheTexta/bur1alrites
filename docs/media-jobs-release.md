# Media jobs: release and rollback gates

**Local preparation only, 2026-12-12. Nothing here authorizes a production
migration, configuration change, deployment, push or upload.** Live state has not
been inspected during this preparation. Keep the existing producer and encoder
until a separately approved replacement is ready.

## Candidate scope

Prepared from `origin/main` at `e2f8aa8`, with the media-worker heartbeat, durable
jobs/leases, aggregate-only queue observations, source pinning and the gallery
finalization producer. The source checkout's dashboard/navigation work, browser
fixtures, package changes and unrelated CI additions are excluded. Upstream's
split documentation is retained.

No runtime dependency or codec/preset/publication-order change is introduced.
The worker Dockerfile includes `monitor.mjs`, `run-cycle.mjs` and `jobs.mjs`;
build context remains `media-worker/`, not the repository root. Keep the existing
worker lockfile and its own `npm ci --omit=dev` dependency boundary.

## Exact gate/default matrix

| Process/mode | Result |
| --- | --- |
| Application, `HLS_JOBS_ENABLED` unset, `false`, `1` or `TRUE` | No enqueue RPC; finalization still verifies promotion. |
| Application, exact `HLS_JOBS_ENABLED=true` | Enqueue after verified promotion, before staging deletion and success response. |
| Continuous worker, exact `HLS_JOBS_ENABLED=true`, no filter | Job consumer and queue observations, plus serialized periodic scans/cleanup. |
| Worker gate unset or any other value | Scan-only; no job RPCs or queue heartbeat field. |
| Worker with `--once` | One full scan/cleanup, then exit, even if jobs are enabled. |
| Worker with nonempty trimmed `HLS_SOURCE_OBJECT` | Scan-only; filter the filename relative to the source prefix. Cleanup is still global. |

The application and worker use independent server environments even though the
variable name is identical. Nothing in the Dockerfile, Compose file or examples
enables it. Default source prefix is `portfolio-images`; scan interval is 300
seconds, segment duration 4 seconds and FFmpeg preset `slow`. In job mode the
first scan is due after one scan interval; long jobs delay scans. Job polling is
5 seconds, lease 120 seconds, renewal 30 seconds, RPC timeout 10 seconds.
These job constants have no environment overrides.

**Do not run `hls:worker:once` as a consumer smoke test.** It forces scan mode and
performs real writes/cleanup. A source filter is not a cleanup disable switch.

## Separately approved deployment sequence

1. **Preflight and artifact:** review this exact release diff; reconcile its base
   with the then-current remote without unrelated source-checkout changes. Record
   previous application/worker artifact and environment settings. Verify actual
   worker command, image/build context, one replica, source prefix/bucket matching
   the application, disk capacity, scoped credentials and rollback access without
   copying or printing secrets. Inspect the shared Supabase ledger and actual
   objects: version `202612120005` was chosen to avoid a known collision but is
   not assumed free. Do not run bulk `supabase db push` or replay old migrations.
2. **Schema first, both gates off:** apply only
   `supabase/migrations/202612120005_gallery_processing_jobs.sql` once as the owning
   database role, in a single transaction with `ON_ERROR_STOP`. The migration uses
   non-idempotent CREATE statements; check prior application before retrying an
   uncertain result. Its owner must be appropriate for SECURITY DEFINER and
   RLS-protected table access. Preserve existing gallery/auth/storage grants.
   Verify the table, RLS, six exact function signatures, effective denied
   `PUBLIC`/`anon`/`authenticated` execution and allowed `service_role` execution,
   no direct table grants and schema-cache reload. Use catalogue checks, not
   mutating enqueue/claim calls, for grant verification. Record application through
   the approved shared-ledger procedure; do not fabricate a ledger entry.
   The exact signatures are:
   `public.enqueue_gallery_processing(uuid)`,
   `public.claim_gallery_processing()`,
   `public.renew_gallery_processing(bigint, uuid)`,
   `public.finish_gallery_processing(bigint, uuid, boolean)`,
   `public.gallery_processing_scan_exclusions()` and
   `public.gallery_processing_queue_stats()`.
3. **Compatibility application, producer still off:** deploy the scoped
   application with `HLS_JOBS_ENABLED` explicitly off/unset. No new queue RPC is
   needed in this mode. Verify authorized and anonymous upload/API boundaries
   and ordinary gallery/playback behavior under separately approved acceptance.
   Do not include the unrelated upload/navigation work.
4. **Replace, do not overlap, encoders:** stop the existing worker and confirm its
   process/container **and FFmpeg children** are dead. Build/select the reviewed
   replacement artifact. Start exactly one replacement in scan-only mode with
   its gate off, normal continuous command and no source filter. Verify heartbeat,
   successful reconciliation/fingerprint reuse, scratch capacity, status and
   playback. Never launch a second scanner or targeted repair alongside it.
5. **Consumer first:** enable exact `HLS_JOBS_ENABLED=true` on that sole worker,
   with no `--once` or nonempty source filter. Any restart/replacement must preserve
   the stop-and-confirm rule. Verify heartbeat queue samples become `ok` (an
   actual empty queue is known zeros), successful periodic scans, and no lease/
   source errors. Gate-on failure must be fixed or rolled back before producers
   are enabled; a changing heartbeat alone is not health evidence.
6. **Producer last:** enable exact `HLS_JOBS_ENABLED=true` on the application in
   its approved environment/redeployment. Do not enable it in unrelated previews
   against the shared backend. With explicit upload approval, use one real clip:
   verify promoted ownership/length/type, one durable enqueue, processing and
   ordered immutable output → poster → master → catalogue → job completion.
   Check HLS/poster playback and eventual queue drain. A lost/failed enqueue must
   retain staging and permit same-session finalization retry without recopy.
   Do not manufacture failures in production as an unapproved test shortcut.
7. **Observe:** monitor missing heartbeats, growing activity ages, scan failures,
   queue freshness/depth/wait, lease expiry and scratch capacity with
   workload-appropriate thresholds. Keep the five-minute repair path and
   48-hour incoming cleanup. This release does not add a probe, new restart
   policy, automatic failover, scaling or cleanup-retirement permission.

An old producer/new consumer is compatible because scans discover unqueued
masters. A new producer/old or scan-only consumer is also repairable by scans,
but queued records remain unacknowledged until job consumption resumes. That
compatibility is a rollback property, not the preferred enablement sequence.

## Rollback

1. Disable the application producer first and verify the configuration/deployment
   has taken effect. Keep promoted originals, incoming recovery objects and SQL.
2. Stop the consumer and confirm it and children dead; do not assume an expired
   lease has fenced R2. An already-started request may commit after lease loss.
3. Disable the worker gate and run exactly one known scan-only worker/artifact.
   Scan-only ignores pending-job exclusions and can repair all originals.
   Verify fingerprint reuse, catalogue and playback. Keep the prior compatible
   application artifact available if its code must also be restored.
4. Leave the additive schema and records intact. Do not drop them, reset leases,
   clear backoff or delete originals as rollback cleanup. Re-enabling the jobs
   later can reuse manifests and acknowledge the retained identities. Reconcile
   any uncertain promotion/enqueue/session expiry before manual intervention.

## Local preparation evidence and limitations

In the detached release worktree, with no credential files copied and inherited
credentials removed:

- All 222 Vitest tests passed; external fetch/socket connections were denied,
  with only `http://127.0.0.1` permitted for an existing compression fixture.
  An initial deny-all run blocked that fixture (221 passed, one guard failure);
  no application change was needed.
- ESLint, `next typegen`, `tsc --noEmit --incremental false`, and
  `next build --webpack` passed; generation/build denied all fetch/socket
  connections. This is compilation evidence, not production/default-Turbopack
  or live authentication/media acceptance.
- The opt-in PostgreSQL 15 script passed actual role denials, aggregate semantics,
  readiness/lease/backoff assertions, 1,001-row exclusions and concurrent claims
  (exactly one live lease), then disposed only its isolated tmpfs container.

Installed packages were reused through ignored per-package symlinks, with the
release's own `node_modules` directory for tool caches. The initial whole-directory
symlink let Vitest update the source checkout's ignored `.vite/.../results.json`
cache; it was replaced with per-package links to avoid further cache writes.
No source code, package/lockfile, index or existing user changes were modified.
No clean install, worker image build, real FFmpeg job, production read,
deployment, enablement, commit, staging or push was performed. Before release,
separately approve and perform live preflight, clean-install/image verification,
and real upload/playback acceptance. Leases are not multi-writer fencing.
