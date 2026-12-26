# Admin gallery and uploads

Complete [configuration and database setup](configuration.md) first.
The editor supports video uploads, metadata changes, ordering and
published/archive visibility.

## Access

Use a confirmed Supabase email/password account and sign in at `/admin`.
An authorized operator can grant or revoke this site's admin claim from the
repository root, with the target Supabase URL and service-role key configured:

```bash
npm run admin:access -- <email> grant
npm run admin:access -- <email> revoke
```

These commands change Auth metadata; they are not diagnostic checks.
The helper searches the first 1,000 Auth users. It preserves other app metadata
and sets `app_metadata.bur1alrites_admin` to `true` or `false`.
By default, admin APIs validate the Supabase user and this site-specific claim;
mutation routes also check request origins. The authenticated client verifies the
bearer JWT with `auth.getUser(token)`, not client-supplied user metadata.

### Optional shared membership rollout

The **server-only** `CMS_ACCESS_MODE` setting is opt-in:

| Setting | Access decision |
| --- | --- |
| Unset or `legacy` | Existing `app_metadata.bur1alrites_admin === true` claim only; no membership RPC. |
| `shadow` | The legacy decision remains authoritative. Compare it with shared membership; log only `mismatch` or `unavailable` and the constant project name, never user identifiers or credentials. |
| `shared` | Require an exact boolean `true` from `cms_has_access({p_project: 'bur1alrites'})`. Missing RPC, errors, malformed results or exceptions deny access; no legacy fallback. |
| Any other value | Deny access (configuration error). |

Membership uses a request-scoped Supabase client with the public anon key and
**the verified user's JWT**, never the service-role key. All guarded admin entry
points (`me`, gallery listing, metadata/visibility, reordering, and every multipart
operation) use the same guard. Service-role gallery writes still run only after
authorization. Shared identity does not grant access to another project's CMS.

This app change neither creates shared membership SQL nor grants anyone access.
Keep the mode unset until the separately owned shared RPC/membership is deployed,
tested for this project, and its rollout is explicitly approved. Start with
`shadow` and reconcile differences before enabling `shared`. Returning to unset
or `legacy` restores the existing claim-based decision without removing claims,
memberships, media or upload sessions.

Application server requests use the service role only after authorization.
The `create_gallery_item` and `move_gallery_item` SECURITY DEFINER RPCs must not
be callable directly by `anon` or `authenticated`; retain the grant restrictions
described in [database setup](configuration.md#database-initialization).

## Upload lifecycle

- The browser sends MOV/MP4 files up to 5 GiB directly to R2, in 32 MiB parts
  with at most three concurrent transfers. The source does not pass through the
  application server, and service credentials never go to the browser.
- Failed parts use freshly signed URLs and bounded retries. Upload sessions bind
  the object key, multipart ID, metadata, size and expiry.
- Keep the page open until completion: sessions are not restored after a reload.
  On the same page, finalization can be retried without resending the source.
- The server reserves the gallery row and promotes the completed incoming object
  to its final key. The HLS worker generates delivery objects and publishes status.
  Finalization verifies the final object's upload ownership, length and media
  type. With the server-only `HLS_JOBS_ENABLED=true` producer enabled, it durably
  enqueues that upload identity before deleting staging or acknowledging success.
  The producer is off by default and must follow the [release gates](media-jobs-release.md).

Promotion and enqueue are not a cross-service transaction. A failed/uncertain
enqueue retains staging and returns an error; retry finalization on the same page
with the same signed session, not a new source upload. An already-owned final
object is re-enqueued without another copy. Duplicate enqueue does not reset
leases, backoff or completed work. A crash between promotion and enqueue remains
repairable by the periodic worker scan. This does not add upload resume; an
expired 24-hour session needs operator reconciliation rather than token renewal.

The `/api/admin/upload` protocol uses POST to initialize, PATCH to sign parts,
PUT to complete/queue the clip, and DELETE to abort. Signed sessions expire after
24 hours; part URLs last 15 minutes.

Completed abandoned incoming objects are cleaned after 48 hours by the
[media worker](media-processing.md). R2's automatic multipart expiry handles
incomplete abandoned transfers. Incoming objects must remain excluded from
public delivery; see [storage safeguards](storage.md#shared-delivery-contract).

## Workspace workflows

- `/admin` and `/admin/dashboard` use the supplied shared CMS workspace, Red Hat
  Text/Display fonts, monochrome square controls, and System/Light/Dark appearance.
  Appearance is a local preference (`dextery.cms.theme.v1`); no credentials or
  upload sessions are stored by the workspace. CMS styles are scoped to `.cms`;
  public gallery styling remains unchanged.
  The Infrastructure Figma reference (`QccgILPVCw0Uofge2n2i3e`, nodes `117:645`,
  `133:1005`, `133:1129`, `117:708`) supplies the ruled 32/60px masthead,
  centred navigation and 48/20px body gutters. The active tab labels Gallery
  and Add clip; Media extends the same workspace without changing its visual system.
  Open **Account** for View site, Appearance and the existing guarded Sign out
  action. The host sign-out wrapper uses `clip-account`; `cms-account` belongs
  only to the shared disclosure tray. Refresh gallery and Sign out use `cms-link`
  text controls without changing their handlers, disabled states or recovery.
- Gallery status filters separate published, archived, processing and failed
  clips. The status badge shows **saved** visibility, not an unsaved selection.
  Metadata and visibility are saved per clip, with explicit unsaved/discard states.
  Save failures retain the edits. Refresh/reordering are blocked while edits or
  another operation are in progress.
- In **All clips**, drag the Move handle onto another clip to move to that
  position. Up/Down buttons work with keyboard or touch; Alt + Arrow Up/Down on
  the handle also works, and keyboard focus returns to that handle. Order saves
  immediately through the existing guarded adjacent-move API. A long drop is a
  sequence, **not an atomic reorder**: after an uncertain response it stops,
  reloads current state, and asks you to refresh/confirm before trying again.
  Failed non-idempotent order moves are never automatically retried.
- Playback previews fetch generated HLS only after Play. They have sound and
  controls, an explicit Stop action, and a retry for playback errors. They stop
  when leaving the Gallery view. Inspect generated poster opens the existing
  worker-generated poster. There is only one generated poster per clip, so no
  unsupported frame chooser, poster replacement or reprocessing action is shown.
- **Archiving is not privacy or deletion.** It hides the clip from the gallery,
  but existing direct links at `/?video=<slug>` and delivery objects remain public.
  The archived card explicitly exposes and explains this direct link. The
  archival master is never changed by metadata, order or visibility edits.
- Add clip validates MOV/MP4, nonempty size and the 5 GiB limit before allocating
  an upload. It reads local dimensions/duration, offers a local source preview,
  and explains source retention and automatic publication after processing.
  Every metadata field is required; choose a unique stable direct-link slug.
- Transfer feedback distinguishes preparation, byte transfer, confirmation and
  server processing. While busy, the dashboard blocks tab changes and sign-out.
  Otherwise, switching tabs retains the source, entered details, and any pending
  confirmation. If login expires while you have unsaved work, sign in from the
  offered link in a new tab, then return and retry.
- If confirmation is uncertain, **Retry confirmation** uses the same upload
  session without resending the source. A success response must identify the
  expected clip. If the upload session can no longer be used, ask an
  administrator to reconcile the clip before uploading it again. If confirmation
  succeeded but the gallery did not refresh, retry the gallery refresh.
- Leaving the dashboard stops local transfer requests and retry waits. A
  confirmation request already sent can still succeed. The browser does not send
  cleanup on departure or after confirmation starts. A failed transfer before
  confirmation can request cleanup and reports when cleanup is unconfirmed.
  Sign-out warns about unsaved work and uncertain confirmation. Browser unload
  warnings are best-effort: reloading cannot recover the source or session.
- Processing/failed clips cannot be published or archived by the editor. Refresh
  to inspect worker progress; failures explain keeping the master and contacting
  the operator rather than uploading a duplicate slug.

## Media inventory and permanent removal (local preparation)

With `DEXTERY_MEDIA_ENABLED=true` and server-side `DEXTERY_MEDIA_ORIGIN` and
`DEXTERY_MEDIA_TOKEN` for `bur1alrites`, **Media → Shared catalogue** browses and
searches shared videos and opens an on-demand signed preview. These previews
are private and temporary. The existing **Add clip** upload, gallery metadata,
and managed R2 inventory continue to use the site's own workflow.

The **Media** section inspects the configured R2 source prefix and the complete
gallery, not bundled files, external embeds or legacy Supabase buckets. Registered
clips show saved status, dimensions, original/poster/manifest links when found,
and file keys, bytes, modification timestamps and ETags. Sources are inspected
with HEAD; content type is explicitly unavailable for derived files supplied by
LIST only. No private incoming delivery URLs are exposed.

Every registered clip is **in use**, including archived direct-link clips and
processing/failed reservations. All its masters and derivatives are protected.
Missing media is not permission to remove its row. Unregistered final masters,
posters and stream trees are also protected: the legacy worker can process an
unregistered final master without a job lease. Removing an apparent orphan or
its derivatives safely requires separate operator reconciliation and worker
fencing; this release does not pretend absence from the gallery proves non-use.

The only supported removable object is an expired editor-owned **incoming
original** older than 48 hours (signed upload sessions last 24 hours), with matching
UUID/key, upload metadata, destination, content type, ETag, size and timestamp.
There must be no registered destination or session and no corresponding final
master, poster or stream objects. Counted pagination and an exact identity lookup
fail closed if any reference read is incomplete. Processing jobs have a foreign
key to gallery rows; protecting all rows also protects pending/leased jobs.
No derivative exists in this eligible case. Finalized originals and derivatives
cannot currently be removed from this UI.

Removal is **off by default** (`CMS_MEDIA_DELETE_ENABLED=false`). Inspection
requires existing service-role gallery-read and R2 list/head permissions but
does not change schema, storage, reservations or jobs. Before separately enabling
removal on a target, obtain approval and verify its R2 conditional DELETE
(`If-Match`) behavior, including stale-ETag rejection, using approved disposable
test objects. This has not been tested against live R2 here. Do not enable if the
provider cannot enforce the condition.

When enabled, the editor requires an explicit typed `DELETE <filename>`
confirmation. The server binds a ten-minute signed review to the R2 endpoint, bucket,
identity, destination and file fingerprint, rereads inventory/references and
uses a conditional deletion followed by HEAD absence verification on the same
client. Only an object-not-found 404 counts. The shared R2 listing helper rejects
missing pagination evidence and repeated continuation tokens. Media never
deletes a gallery row or arbitrary client-supplied path. Removal and origin checks
run behind the existing site-specific guard; no cross-project access is added.
An uncertain result is never automatically retried (including by the S3 SDK,
whose deletion client has `maxAttempts: 1`): refresh/reconcile first.
This is permanent storage removal, not revocation of already cached public URLs.

Section navigation preserves unsaved gallery edits and the in-memory source/
confirmation retry. Removal is locked while edits, a selected source, upload
retry or active work remain. If upload completion occurs while gallery edits
remain, automatic gallery replacement is skipped: save/discard edits and refresh
to see the new clip. Active inventory/removal operations also lock navigation
and sign-out; the existing unload warning remains.

Local acceptance for this addition: `npm run check`, `npm test` (304 tests),
`npm run test:e2e` (fixture-only Chromium), and `git diff --check`. Browser coverage
includes media read failure/recovery, archived/public link inspection, protected
registered/processing/failed/orphan groups, cancel and exact confirmation,
successful synthetic removal, uncertain-outcome retry blocking, preserved edits/
upload retry, and 320px overflow. Media desktop/mobile screenshots were reviewed
against the incumbent monochrome CMS. No build (disk constraint), live requests,
production enablement, deployment, real uploads or real deletion were performed.

## Offline verification

`npm run check` runs lint and generated-route/TypeScript checks; `npm test` runs
all unit/integration tests. `npm run verify` adds a dummy-config, offline build.
The standalone `npm run test:e2e` owns a loopback fixture database and Next server,
runs the existing CMS acceptance below, then tests mobile intent-only playback
and lazy direct-link room navigation. Both offline commands require a clean
checkout without Next `.env` files; neither loads production credentials.

The tests cover legacy/shadow/shared authorization, caller-JWT membership, shared
fail-closed behavior, sequential order movement/interruption and source validation,
alongside the existing guarded multipart/master lifecycle suite.

The fixture browser acceptance test needs Playwright's locally installed Chromium
and FFmpeg. Start a server with **dummy configuration only**, in a checkout
without real `.env.local` settings. Webpack avoids Turbopack's external
`node_modules` symlink restriction in temporary worktrees:

```bash
NEXT_TELEMETRY_DISABLED=1 \
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:43199 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=offline-public-key \
NEXT_PUBLIC_SITE_URL=http://127.0.0.1:4313 \
NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL=https://cms-media.invalid/bur1alrites \
NEXT_PUBLIC_CLOUDFLARE_R2_MEDIA_URL=https://cms-media.invalid/bur1alrites \
npm run dev -- --webpack --hostname 127.0.0.1 --port 4313
```

In another terminal run `npm run test:cms`. The script refuses non-loopback targets,
mocks every admin/media operation and blocks other outbound browser requests.
Both browser commands print the path to a new directory for each run's
screenshots and diagnostics. Set `CMS_BROWSER_ARTIFACTS` to choose the parent
directory; otherwise they use the system temporary directory. Synthetic
video/poster/HLS files are generated separately and cleaned up when no longer
needed, including after failures or interruptions. Coverage:
load/save/order errors, drag and keyboard order/focus, saved visibility and archive
links, actual fixture HLS playback, local upload preparation, uncertain finalization
and same-session retry without another POST/part transfer, navigation retention,
theme persistence, keyboard Account disclosure, a 320px open Account tray,
mobile overflow, sign-in and browser runtime errors.

This is not live Supabase/R2/CORS/worker or production-membership acceptance.
No migrations, grants, production writes, deployment or real uploads are exercised.

### Consumer controls on CMS 1.4.0

The pinned client remains unchanged. Editable Visibility uses a bound shared
Select; processing/failed records retain their disabled, read-only progress field
and distinct hint. Save changes reserves its pending label through Action.

Sign-in has a synchronous submit latch as well as disabled inputs. Its existing
manual `Checking...` presentation retains ArrowRight in both states; Action's
string-only loading label would hide that persistent arrow. The form and action
expose busy state without changing the existing membership check, unauthorized
sign-out or destination handling.

The upload Action uses its actual pending stage, not a generic saving label.
An aria-hidden, invisible copy of its longest label reserves intrinsic text width,
including during reading and same-session confirmation retry. This is a local
label layout, not a fixed pixel width or a replacement transfer state machine.
The wider reserved action can place Open gallery on the next line on narrow
screens; both actions remain reachable. Source/Transfer details, fieldset locks,
the signed session and confirmation retry protocol are unchanged.

`npm run test:e2e` also runs `scripts/test-cms-adoption-browser.mjs` after the
existing CMS fixtures. Its 12 integration cases cover same-task sign-in submits,
rejected/unauthorized/successful local Auth, persistent arrow and destination,
Visibility labeling/native keyboard/read-only branches, eight width/theme save
cases, and all upload labels with a long synthetic source name. The upload case
asserts one preparation, one source transfer and four confirmations using one
session (three failed automatic attempts, then an explicit retry).
Artifacts include `cms-adoption-results.json`. All browser operations are local
fixtures; this does not establish screen-reader, physical-device or live-provider
acceptance. The standalone `test:cms` command remains the existing CMS harness;
use `test:e2e` for the additional adoption regressions.

### Local acceptance — 2026-12-12

- `npm test`: 249 tests passed across 27 files.
- `npm run lint`, `npx next typegen`, `npx tsc --noEmit`, and
  `git diff --check`: passed.
- `npm run test:cms`: fixture-only Chromium acceptance passed at desktop
  1440 × 1000 and mobile 390 × 844, including actual generated-fixture HLS
  playback and a failed-confirmation sequence of three PUT attempts followed
  by one same-session retry, with exactly one source POST/part transfer.
- Desktop light/dark, mobile gallery/upload and expired-session sign-in
  screenshots were visually reviewed; narrow-screen upload wrapping was fixed.
- The shared CMS release is pinned at 1.2.0. Its footer opens Dexter Young's
  portfolio in a new tab to preserve in-progress edits and uploads. No public UI, worker,
  storage lifecycle or database schema changes were made.
- `npm run build -- --webpack` passed using the dummy configuration above.
  Webpack avoids this worktree's external `node_modules` symlink restriction.

## Separate bulk ingest

The CLI [`upload-portfolio-images.mjs`](../scripts/upload-portfolio-images.mjs)
is a separate bulk-ingest tool, not the retry-safe admin workflow. Its
[operational warnings](media-processing.md#bulk-ingest) apply before use.
