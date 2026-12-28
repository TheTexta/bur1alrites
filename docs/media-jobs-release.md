# Media jobs: release and rollback gates

**Local preparation only, 2026-12-12. Nothing here authorizes a production
migration, configuration change, deployment, push or upload.** Live state has not
been inspected during this preparation. Keep the existing producer and encoder
until a separately approved replacement is ready.

## Candidate scope

The December 12 candidate used `e2f8aa8` as its base. Its checks covered the
legacy job queue. The later [Graphile cutover](#graphile-cutover) requires
separate acceptance. Build the worker from `media-worker/` with its own lockfile.

## Exact gate/default matrix

| Process/mode | Result |
| --- | --- |
| Application, `HLS_JOBS_ENABLED` unset, `false`, `1` or `TRUE` | No enqueue RPC; finalization still verifies promotion. |
| Application, exact `HLS_JOBS_ENABLED=true` | Enqueue after verified promotion, before staging deletion and success response. |
| Continuous worker, exact `HLS_JOBS_ENABLED=true`, no filter | Job consumer and queue observations, plus serialized periodic scans/cleanup. |
| Worker gate unset or any other value | Scan-only; no job RPCs or queue heartbeat field. |
| Worker with `--once` | One scan attempt with any configured filter, plus cleanup across the prefix. Check the scan counters before accepting the result. |
| Worker with nonempty trimmed `HLS_SOURCE_OBJECT` | Scan-only; filter the filename relative to the source prefix. Cleanup is still global. |

The application and worker use independent server environments even though the
variable name is identical. See [worker operations](media-processing.md)
for timing, cleanup, and heartbeat interpretation.

**Do not run `hls:worker:once` as a consumer smoke test.** It forces scan mode and
performs real writes/cleanup. A source filter is not a cleanup disable switch.

## Before any scan-only run

After a Graphile cutover, pause finalization and verify that the Graphile
switch is off and the encoder has stopped. Check `bur1alrites_private.gallery_processing` for
`graphile_state` values of `queued`, `running`, or `failed`. Stop if any remain
or you cannot verify the result. Scan-only workers bypass the exclusions in
`gallery_processing_scan_exclusions()`. Even reusing an existing manifest can
publish a failed clip.

Use [Graphile recovery](#recover-a-last-attempt-crash-or-retry-a-failed-clip)
while Graphile is enabled. After [Graphile rollback](#graphile-rollback), keep
the sole legacy worker in job mode until the owner resolves all terminal failures.
Use `HLS_JOBS_ENABLED=true` without `--once` or `HLS_SOURCE_OBJECT`.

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
   retain staging and permit same-session finalization retry without recopy
   until the 24-hour upload session expires.
   Do not manufacture failures in production as an unapproved test shortcut.
7. **Observe:** monitor missing heartbeats, growing activity ages, scan failures,
   queue freshness/depth/wait, lease expiry and scratch capacity with
   workload-appropriate thresholds. Keep the five-minute repair path and
   48-hour incoming cleanup. This release does not add a probe, new restart
   policy, automatic failover, scaling or cleanup-retirement permission.

With the legacy queue, scans discover unqueued masters. In scan-only mode,
queued records remain unacknowledged until job consumption resumes.

## Rollback

If Graphile is enabled, follow [Graphile rollback](#graphile-rollback) and stop
there. The steps below disable legacy jobs. Before starting them, complete the
[scan-only checks](#before-any-scan-only-run), even after a previous rollback.

1. Disable the application producer first and verify the configuration/deployment
   has taken effect. Keep promoted originals, incoming recovery objects and SQL.
2. Stop the consumer and confirm it and children dead; do not assume an expired
   lease has fenced R2. An already-started request may commit after lease loss.
3. Disable the worker gate and run exactly one known scan-only worker/artifact.
   Scan-only ignores pending-job exclusions.
   Verify fingerprint reuse, catalogue and playback. Keep the prior compatible
   application artifact available if its code must also be restored.
4. Leave the additive schema and records intact. Do not drop them, reset leases,
   clear backoff or delete originals as rollback cleanup. Re-enabling the jobs
   later can reuse manifests and acknowledge the retained identities. Reconcile
   any uncertain promotion/enqueue/session expiry before manual intervention.

## Graphile cutover

**Stop here until the Graphile encoder is available.** This checkout contains
the database contract and a legacy encoder. Record the approved Graphile
encoder's owner, artifact revision, start command, and queue monitor. Test it
against the intended Graphile version. The local SQL fixture uses a stand-in.
Legacy queue counts exclude Graphile work.

`202612210002_gallery_graphile.sql` is an additive, default-off migration after
`202612120005`. Apply it transactionally as the owning database role after
checking the shared migration ledger. Keep `HLS_JOBS_ENABLED=true` on the
application producer after cutover. The database switch chooses where its
existing promotion-verified enqueue goes. Upload verification, staging
recovery, source key, poster, manifest and slug stay under the gallery flow.

1. Install the reviewed Graphile Worker schema in the same Postgres database as
   `public.gallery_items`. Check that the gallery function owner can enqueue
   through `graphile_worker.add_job`; the gallery HTTP client needs no Graphile
   credentials. Verify exact service-role grants on
   `public.start_graphile_gallery(bigint, uuid)` and
   `public.finish_graphile_gallery(bigint, uuid, boolean, boolean)`.
2. Pause upload finalization and drain the legacy queue with its sole worker;
   verify `gallery_processing_queue_stats()` reports zero depth. Stop the legacy
   worker and confirm both the process and its FFmpeg children have exited.
   Include scan-only and ad hoc encoders in this stop.
3. As the migration owner, execute
   `select bur1alrites_private.set_gallery_graphile_enabled(true);`. It refuses
   to enable while the legacy queue has unfinished work. Start the reviewed sole
   Graphile encoder before resuming uploads. Verify with an approved real clip
   that the job goes to `dextery-heavy`, outputs are written in the existing
   order, and the clip publishes and plays.

`dextery_gallery` receives `{"id":"<gallery_id>"}` and has five Graphile attempts.
The ID is encoded as text on both first dispatch and retry to preserve bigint
precision. The gallery row stores the current Graphile ticket ID separately.
Graphile owns execution, retry timing and mutual exclusion. On each invocation,
send its gallery ID and a fresh UUID to `start_graphile_gallery`. Skip an empty
result. The RPC checks gallery state, but receives no ticket ID to distinguish
superseded dispatches. Never replay an old ticket. The returned `lease_token`
carries the attempt token without an expiry.
After successful output or a failure, call `finish_graphile_gallery` with that
token, reporting whether an error is terminal. It returns false for stale
outcomes. The RPC publishes on success, leaves retrying clips processing, and
marks terminal failures failed. Archived items remain archived; skip encoding
if the start row is archived. The processor must leave catalogue status writes
to the finish RPC. A reconciliation scan must use
`gallery_processing_scan_exclusions()` and exclude queued, running and
terminally failed Graphile clips. This token fences SQL outcomes; use one
encoder to protect stable R2 writes.

### Recover a last-attempt crash or retry a failed clip

1. Confirm the interrupted gallery encoder and its FFmpeg children have exited.
   Do not reschedule the old ticket or run a second encoder. If the final attempt
   never acknowledged the result, look up the exact current dispatch as the
   database owner:

   ```sql
   select g.gallery_id, g.graphile_state, g.graphile_job_id,
          j.task_identifier, j.queue_name, j.attempts, j.max_attempts, j.locked_at, j.locked_by
   from bur1alrites_private.gallery_processing g
   left join graphile_worker.jobs j on j.id = g.graphile_job_id
   where g.gallery_id = <gallery_id>;
   ```

2. For a `queued` or `running` gallery row, wait for Graphile to release the
   ticket's lock. Confirm the same ticket is still present, has `attempts >=
   max_attempts` and both lock fields are null. Call
   `select bur1alrites_private.reconcile_graphile_gallery(<gallery_id>, <graphile_job_id>);`.
   `true` records terminal failure and fences any previous token. `false`
   means the ticket or its state did not match. An old lock, a missing ticket
   or a different ticket is insufficient evidence; recheck state and use the
   stopped-encoder rollback below if the ticket cannot be reconciled.
3. Verify or fix the original failure, then call
   `select bur1alrites_private.retry_graphile_gallery(<gallery_id>);` as the
   owner. It refuses to enqueue while the previous ticket is still locked or
   retryable. Once eligible it queues exactly one new ticket and retains the
   original slug and storage paths. A repeated upload finalization never
   resets the job or adds another dispatch.

### Graphile rollback

1. Pause finalization. Stop the Graphile gallery encoder and confirm it and
   FFmpeg children have exited. Keep all originals and output.
2. As the migration owner execute
   `select bur1alrites_private.set_gallery_graphile_enabled(false);`. The switch
   atomically returns unfinished Graphile work to the legacy queue and fences
   the old SQL tokens. Published and terminally failed records stay intact.
3. Start one continuous legacy worker with `HLS_JOBS_ENABLED=true`, no `--once`
   and no `HLS_SOURCE_OBJECT`. Leave the application producer on.
   Validate that returned jobs are claimed and new ones enter the
   legacy queue, then resume finalization. Any retained Graphile messages for
   handed-back gallery rows are stale on a future cutover. Leave the migration
   installed. Verify that terminally failed clips remain excluded from scans.
   Do not run an unrestricted or targeted scan to retry them.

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
