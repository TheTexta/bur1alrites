# Media-processing operations

The [media-worker README](../media-worker/README.md) covers requirements and
local startup. Every real worker cycle can write media, change catalogue status
and delete abandoned incoming objects; use only an approved target environment.

## Configuration and processing

Use [`media-worker/.env.example`](../media-worker/.env.example) for required
Supabase and R2 variables. Additional settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `HLS_SOURCE_PREFIX` | `portfolio-images` | Prefix containing masters and generated output. |
| `HLS_SOURCE_OBJECT` | Unset | Process one filename relative to the prefix; cleanup still runs. |
| `HLS_POLL_INTERVAL_SECONDS` | `300` | Interval between reconciliation scans. |
| `HLS_SEGMENT_SECONDS` | `4` | HLS segment duration. |
| `HLS_FFMPEG_PRESET` | `slow` | FFmpeg encoding preset. |
| `HLS_JOBS_ENABLED` | Off | Only exact `true` enables consumption, independently from the application producer. `--once` or a nonempty source filter overrides this to scan-only. |

The worker streams top-level MOV/MP4 masters to temporary disk and encodes one
source at a time. Reserve room for the source plus all outputs. When the reported
size is positive, preflight checks for that size plus 2 GiB of free temporary space.
Available 540p/720p/1080p profiles do not upscale smaller sources. Current HLS
encoding is video-only; archival masters are not replaced.

Versioned HLS objects carry a one-year immutable cache directive. Their keys
can still be overwritten. The poster and stable master
manifest use `no-cache`. Versioned segments/playlists are uploaded before the
poster and stable master; catalogue publication follows. Fingerprints allow
unchanged sources to reuse existing output. If the clip is already published
and has no processing error, a routine scan leaves `updated_at` unchanged.
Check temporary disk usage after a forced shutdown because the process can
exit before cleanup.

Each scan checks completed incoming objects older than 48 hours across the
whole prefix, even with `HLS_SOURCE_OBJECT` set. The worker uses each object's
session and destination metadata to find a processing reservation. It removes
that reservation only if the final key is absent.

## Heartbeat and job processing

The worker emits JSON `media_worker_heartbeat` at startup, every 30 seconds and
on normal `--once` completion or caught fatal exit. Signal termination, a killed
process and a blocked event loop do not guarantee a final record. These new
records contain fixed state/activity labels, timestamps, monotonic elapsed ages,
counters and temporary-disk capacity, never keys, job IDs, URLs, credentials or
error text. Existing free-text logs are unchanged and are not covered by that
redaction.

`activity_age_ms` tracks the current IO/encoder step and `scan_age_ms` the whole
scan. Timer ticks and lease renewal never reset these work ages or assert health.
`last_successful_scan_age_ms` resets only after a complete scan with no cleanup,
listing or source failures, including fingerprint reuse without a new encode.
`sources_checked_total` counts completed scan/job attempts, including skips and
failures; `source_failures_total` includes jobs, while scan counters and
`scan_has_failures` describe reconciliation only.

Disk sampling uses asynchronous single-flight `statfs(tmpdir())`. Missing, failed
or older-than-90-second samples report `scratch_available_bytes: null`, not free
capacity. Sample age, pending state and failure count expose a hung sampler.
This adds no dependency, port, probe, environment setting or restart policy.
Choose workload-aware stall/capacity thresholds before installing health probes.

### Default-off job consumer

Migration `202612120005_gallery_processing_jobs.sql` adds an RLS-enabled
`bur1alrites_private.gallery_processing` table and service-role-only RPCs.
There is one durable readiness/lease record per immutable upload, not a generic
queue or a replacement for catalogue status. A reservation alone is not ready;
the authorized application verifies R2 promotion before enqueueing. Direct table
access is revoked even for the service role, and the migration asserts effective
RPC grants, including inherited PUBLIC privileges.

The sole encoder waits five seconds after an empty claim. It can claim the next
job immediately after processing a source. A
120-second lease renews every 30 seconds; renewal IO is single-flight and RPCs
time out after ten seconds. Lost/expired leases stop subsequent uploads/catalogue
writes at processor checkpoints. An in-flight encode may finish before retry;
obsolete tokens cannot renew or finish. Failures retry indefinitely at
15/30/60/120/240 seconds, then a 300-second cap.

Job processing pins the preflight HEAD snapshot. The processor's entry HEAD must
match session, ETag, length, content type, modification time and optional source
fingerprint before even reusing a manifest. Download uses `If-Match` and verifies
the GET response metadata before consuming bytes. Missing/changed sources fail
retryably; mismatched streams are destroyed and scratch is cleaned without
encoding/publication. This is not a new full-file checksum or R2 write fencing.
Legacy scans retain disappeared-source skipping and unconditional downloads.

Reconciliation and 48-hour staging cleanup remain serialized between jobs.
The configured scan interval starts after each completed scan; the first scan
in job mode is due after that interval, not immediately on startup. A long
encode delays a due scan. After listing R2, the worker requests all pending/
backoff exclusions as one JSON array so PostgREST row limits cannot truncate it.
After the Graphile migration, job-mode scans also exclude queued, running, and
terminally failed Graphile clips. [Check those exclusions](media-jobs-release.md#before-any-scan-only-run)
before switching to scan-only mode, including `--once` and filtered runs.

**Run exactly one encoder**, including scanners and targeted repairs. Leases
serialize live job claims, not R2 writes: an already-started request can commit
after lease loss. They do not make multiple replicas or automatic takeover of
a still-running process safe. Stop and confirm the old worker and FFmpeg children
dead before replacement. Existing Compose restart behavior is unchanged, not a
new fencing or takeover guarantee.

### Queue observations

The heartbeat reports the **legacy queue only**. A depth of zero can coincide
with queued Graphile jobs. Check the Graphile encoder's own metrics after
[cutover](media-jobs-release.md#graphile-cutover).

`queue` is absent with the worker gate off or in `--once`/source-filter modes.
`public.gallery_processing_queue_stats()` returns only aggregate counts and
wait time. Restrict access to the service role.

Counts include only incomplete records, including archived jobs awaiting
acknowledgement. A lease is live only when its expiry is strictly in the future.
Among other records, `available_at <=` sample time is runnable; future availability
is delayed. Thus `depth = runnable + delayed + leased`. `expired_leases` includes
expired-but-delayed records and is a subset, not another partition.
`oldest_wait_ms` is the largest floored wait since availability among runnable
records, or null if none. Runnable is per-row eligibility, not an immediate claim
promise while the single consumer has another lease. All fields come from one
database snapshot and are not extrapolated as the cached result ages.

Sampling starts asynchronously after each heartbeat, including startup, without
awaiting or changing encoder activity. It is single-flight with a ten-second
timeout. Even an adapter ignoring abort cannot accumulate requests or accept late
results. `unknown` means no completed attempt; `ok` means a validated sample;
`error` means failure, timeout or invalid response. `age_ms` is monotonic age since
the latest completed attempt, including errors, or null before any completion.
Older than 90 seconds becomes `stale` regardless of the preceding outcome.
Only `ok` has a value; other states use null, never synthetic zeros or old values.
A later successful sample replaces the observation.

Offline coverage: `npm test -- media-worker src/app/api/admin/upload/route.test.ts
src/lib/gallery-processing.test.ts supabase/migrations/gallery-processing-permissions.test.ts`.
`node scripts/test-gallery-processing-postgres.mjs` uses only a cached
`postgres:15-alpine` image in its own `--rm` tmpfs container, with no network,
published ports or persistent volumes. It tests permissions, aggregates, leases,
backoff, row-limit-safe exclusions, concurrent claims and the staged Graphile
producer/RPC contract; it never pulls an image or connects to shared Supabase.

## Deployment boundary

[`media-worker/Dockerfile`](../media-worker/Dockerfile) uses Node 22 and installs
FFmpeg. Build with `media-worker/` as the context. The accompanying
[`docker-compose.yml`](../media-worker/docker-compose.yml) configures a separate
service named `bur1alrites-hls-worker`, with no inbound port, a two-CPU limit and
4 GiB memory limit. Supply its environment from `media-worker/.env`.

Deploy it as a separately approved Coolify Compose resource, not inside the web
application. The resource name/configuration in source is not evidence of its
current live image or health. Keep prior deployment settings for rollback and
verify playback/status after any approved worker change.
The [job-processing release runbook](media-jobs-release.md) specifies migration,
consumer, producer and rollback ordering. Its preparation does not authorize
deployment or enable either gate.

## Bulk ingest

From the repository root, with R2 configuration in `.env.local`:

```bash
node scripts/upload-portfolio-images.mjs <directory>
```

This writes directly to final keys, normalizes filenames to slugs and can
overwrite existing keys without a reservation or confirmation. It neither
creates gallery rows nor runs encoding. Review destination names and collisions
before use; the script skips unsupported extensions and subdirectories.
Prefer the [admin workflow](admin-gallery.md) for ordinary video uploads.
