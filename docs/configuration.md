# Configuration and database setup

Follow [local setup](../README.md#local-development). The URLs in
[`.env.example`](../.env.example) point to shared services. Select an authorized
development target before using the editor. Never commit credentials.

## Application environment

Use `.env.example` for the variable names and optional flags.

- Match the Supabase URL, anon key, and service-role key to one project.
  Keep service-role keys, media tokens, and Cloudflare credentials out of `NEXT_PUBLIC_*`.
- Set `NEXT_PUBLIC_SITE_URL` to the intended upload origin. Include the project
  prefix in both HTTPS delivery URLs. Omit credentials, query strings, and fragments.
  Use the bare HTTPS origin for the S3 endpoint.
- Match the app's R2 bucket and `NEXT_PUBLIC_PORTFOLIO_IMAGE_BASE_PATH` to the
  [worker's](../media-worker/README.md) bucket and `HLS_SOURCE_PREFIX`.
  Starting the web app does not start the encoder.
- Review [access, shared video, and removal approvals](admin-gallery.md)
  before enabling optional CMS settings. Follow the [job rollout](media-jobs-release.md)
  before setting `HLS_JOBS_ENABLED` in either process.
- Keep provisioning credentials and the legacy `SUPABASE_PORTFOLIO_BUCKET`
  setting separate from runtime configuration. Check the
  [storage procedure](storage.md) before running either tool.

## Database initialization

For a new, approved installation, review the [migrations](../supabase/migrations/)
in filename order. Use the installation's approved SQL workflow. The full set
requires Supabase Auth, Storage, and roles.

For an existing installation, check the migration ledger and actual objects
before applying missing files. **Never replay the full set against the shared
project.** Confirm version availability even for previously reviewed migrations.

- Check the R2 upload reservation and the legacy bucket's write restrictions
  together. Confirm that legacy reads and other buckets still work.
- Apply `20261014213549_restrict_gallery_rpc_execution.sql` as the function owner
  or an authorized role. Verify that only the service role among the app roles
  can execute `create_gallery_item` and `move_gallery_item`. Use privilege checks.
  Calling either function changes data.
- Apply `202612120005_gallery_processing_jobs.sql` in one transaction as the
  owning role before enabling either job gate. Follow the separate
  [Graphile cutover](media-jobs-release.md#graphile-cutover) for `202612210002`.

Schema setup does not copy assets. A failed gallery read leaves the public
collection empty. Check the database and media delivery before importing clips.
Use the [editor](admin-gallery.md) for new uploads. Legacy imports and storage
cutovers require separate approval.
