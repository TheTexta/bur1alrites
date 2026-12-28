# Admin gallery and uploads

Complete [database setup](configuration.md#database-initialization). Sign in at
`/admin` with a confirmed Supabase email and password.

## Access

**These commands change Auth metadata.** Obtain approval for the target project
and account first. Verify the URL and service-role key belong to that project.
The helper reads the shell, `.env`, then `.env.local`. The first nonempty value
wins, so the target can differ from the web app.

Run one command from the repository root. Replace `<email>` with the account address.

```bash
npm run admin:access -- <email> grant
npm run admin:access -- <email> revoke
```

The helper changes the legacy `app_metadata.bur1alrites_admin` claim only.
It searches the first 1,000 Auth users. Check the project and user list before
treating a missing result as a missing account.

### Optional shared membership rollout

1. Leave `CMS_ACCESS_MODE` unset until the membership owner has deployed and
   tested `cms_has_access` for `bur1alrites`. Obtain rollout approval separately.
2. Set the server variable to `shadow`. Reconcile `mismatch` and `unavailable`
   reports while the legacy claim still controls access. Keep credentials and
   user identifiers out of logs.
3. Verify access for members and denial for nonmembers and other projects.
   Use the verified user's JWT for membership checks. Never use the service role.
4. Switch to `shared` only after those checks pass. For rollback, restore `legacy`
   or unset the variable. Leave claims, memberships, media, and sessions intact.

## Gallery

Save or discard each clip's edits before refreshing or reordering. Other editors
can change the same field, so refresh before editing an old tab. A long drag
saves several moves. If one fails, select **Refresh gallery** and check the
order before moving the clip again.

If the clip changed, review your edits before selecting **Save changes** again.
Restore a field to its original value to keep the other editor's change to that field.
If the original clip is gone, copy any edits you need and select **Discard edits**.
Your drafts on other clips stay open. A new upload with the same slug is a separate clip.

If a save is unconfirmed, check the visibility you want. **Save changes** retries
the fields you tried to save, including any you restored to their original values.
**Discard edits** reloads the clip without undoing saved changes or canceling a
request still in progress. To reverse a publication, select **Archived** and **Save changes**.

Archiving removes the clip from the next public gallery read. New visits to
`/?video=<slug>` no longer open the room. **Media file URLs remain public.**
Archiving keeps the original and cannot revoke cached files or stop an existing player.

The shared workspace design reference is `QccgILPVCw0Uofge2n2i3e`, nodes
`117:645`, `133:1005`, `133:1129`, and `117:708`. Keep CMS styles scoped to `.cms`.

## Upload recovery

Choose a unique, stable slug. Check the local preview and keep the original.
The clip publishes automatically once processing succeeds. Keep the tab open
until confirmation. Reloading or signing out loses the local draft and retry session.
A confirmation already sent can still succeed after you leave.

| What happened | What to do |
| --- | --- |
| Sign-in expired | Use the sign-in link in a new tab. Return to the original tab and follow the upload message. If cleanup is uncertain, contact an administrator first. |
| Confirmation is uncertain | Select **Retry confirmation** in the same tab. This reuses the upload without sending the video again. The clip may already appear in **Media**. |
| The session expired, the slug conflicts, or cleanup is uncertain | Ask an administrator to check the reservation, incoming object, and final master before uploading again. **Discard draft** clears only the local form. |
| Confirmation succeeded but the gallery did not refresh | Save or discard gallery edits, then select **Refresh gallery**. Skip a second upload. |
| Processing failed | Keep the original. Ask the operator to inspect the job before retrying. Do not reuse the slug. |

Before enabling job processing, follow the [release sequence](media-jobs-release.md).
Verify the bucket's incomplete multipart expiry rule separately. The
[worker cleanup](media-processing.md) covers completed incoming objects.
Keep incoming uploads outside [public delivery](storage.md#shared-delivery-contract).

## Media inventory and permanent removal (local preparation)

**Shared catalogue** uses a separately approved, project-scoped token and
temporary private previews. Configure `DEXTERY_MEDIA_ENABLED`,
`DEXTERY_MEDIA_ORIGIN`, and `DEXTERY_MEDIA_TOKEN` on the server. **Add clip**
and the R2 inventory still use this site's storage.

**Keep `CMS_MEDIA_DELETE_ENABLED` off until the target passes these checks.**
Inspection requires gallery read access and R2 list and metadata access.

1. Obtain approval for the bucket, prefix, and disposable test objects.
2. Verify conditional `DELETE` with `If-Match` on the target. Confirm a stale
   ETag prevents deletion and a matching ETag permits it. Leave removal off
   if either result is uncertain.
3. Confirm that only unused editor uploads in `incoming/` older than 48 hours
   qualify. Protect every registered clip, including archived, processing, and
   failed clips. Missing files never justify removing a row.
4. Check the exact filename before typing `DELETE <filename>`. Removal is
   permanent. If the result is unclear, refresh **Media** and reconcile the
   object before another attempt.

Keep unregistered final masters, posters, and streams. A scanner can process
a master without a job lease. Before any separate orphan cleanup, stop writers,
confirm the worker and its children have exited, and reconcile references.

## Offline verification

Use the [managed browser checks](../README.md#checks). Set `CMS_BROWSER_ARTIFACTS`
to choose the parent directory for screenshots and diagnostics. Standalone
`npm run test:cms` requires a manually started loopback server with dummy settings.
The browser checks the hostname but cannot verify the server's credentials.

Run the [isolated SQL checks](../scripts/test-gallery-processing-postgres.mjs)
separately with local Docker and an existing `postgres:15-alpine` image.
Fixtures cannot establish live membership, upload CORS, R2 behavior, encoder
readiness, screen reader support, or physical device behavior.

## Separate bulk ingest

Read the [bulk ingest warnings](media-processing.md#bulk-ingest) before using
[`upload-portfolio-images.mjs`](../scripts/upload-portfolio-images.mjs).
It bypasses the editor's upload recovery workflow.
