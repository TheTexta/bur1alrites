# Media worker

A separate Node.js/FFmpeg process that converts R2 video masters into adaptive
HLS streams and posters, then updates gallery processing status in Supabase.
It is a background service, not an HTTP server.

## Requirements

- Node.js 22 or later.
- `ffmpeg` and `ffprobe` on `PATH`; the supplied Docker image installs both.
- R2 read/write access, a Supabase service-role key and temporary disk space for
  a source plus encoded outputs.

## Local setup

From this directory:

```bash
npm ci
cp .env.example .env
```

Fill in `.env` for an authorized environment. Keep credentials server-side.
Check the working directory, bucket, and source prefix before starting.
The shell takes precedence, then `.env`, then `.env.local`. A later file
cannot override an existing value.

**Running the worker writes R2 output and database status, and cleans abandoned
uploads. A source filter does not disable cleanup.** Complete the
[scan-only checks](../docs/media-jobs-release.md#before-any-scan-only-run) first.
After approval, process one source relative to `HLS_SOURCE_PREFIX`:

```bash
HLS_SOURCE_OBJECT=hero.mov node worker.mjs --once
```

Check `scans_succeeded_total` and `scans_failed_total` in the final heartbeat.
The worker can exit successfully after a cleanup or source failure.

Omit the filter to scan all masters. Omit `--once` to poll continuously.
Root-level `npm run hls:worker` and `npm run hls:worker:once` are equivalent entry
points using the root environment files and dependencies.

See [processing operations](../docs/media-processing.md) for configuration,
publication guarantees, cleanup and the Docker Compose deployment boundary.
Run the offline tests from the repository root after its `npm ci`:
`npm test -- media-worker/process-source.test.mjs`.
