# bur1alrites

A video portfolio built with Next.js, React and Three.js. Supabase provides
authentication and gallery metadata; Cloudflare R2 stores media.

## Requirements

- Node.js 22 or later and npm.
- A configured Supabase Auth/Postgres project, R2 bucket and HTTPS media delivery.
- FFmpeg for browser tests and the [media worker](media-worker/README.md).
  Browser tests also require Playwright Chromium. The worker needs `ffprobe`.

## Local development

Run from the repository root:

```bash
npm ci
cp .env.example .env.local
```

Fill in `.env.local` using [configuration and database setup](docs/configuration.md)
before starting. The example contains shared service URLs: use only an authorized
environment, and never put service-role or R2 secrets in `NEXT_PUBLIC_*` variables.

```bash
npm run dev
```

Open `http://localhost:3000`. Sign in at `/admin`. See the
[editor guide](docs/admin-gallery.md) for access, upload recovery, and removal approvals.
Published rooms open at `/?video=<slug>`. Archiving hides the room but leaves
existing media file URLs public.

## Checks

Use a separate checkout with dependencies installed and no Next `.env` files
other than `.env.example`. Run these commands in order because the build and
browser server share `.next`:

```bash
npm run doctor
npm run verify
npm run test:e2e
```

`verify` runs `check:features`, lint, type checks, Vitest, and the offline production build.
`test:e2e` starts its own local fixture server. Both use dummy settings for Next.
They do not isolate the network. Run `npm run test:coverage` for Vitest coverage
of `src/`. Browser interactions are separate.

`npm run check:features` validates the [feature map](verification/features.json),
CMS hashes and browser imports. Update `verification/check.mjs` and
`verification/imports.mjs` together from the infrastructure toolkit.

[Verify](.github/workflows/ci.yml) runs on pushes and pull requests. The `offline`
job runs `verify` and fixture browser tests with Chromium and FFmpeg, without
production secrets. Pull requests to `main` require `offline`, `Vercel`,
`Repair policy` and `Repair release`.

If a push run is missing, GMK Reviews can dispatch `Verify` on `main` with the
full 40-character commit SHA as `revision`. In `Recovery offline`, check that
the `Checked out recovery revision` log matches the missed commit. The GitHub
dispatch is associated with `main`, while the browser fixtures run on the
supplied revision.

`npm run assets:check` compiles the historical Worker. Only
`TheTexta/dextery-infrastructure` publishes `dextery-assets`.

To serve a production build locally with the intended configuration:

```bash
npm run build
npm start
```

## Documentation

- [Configuration and database setup](docs/configuration.md)
- [Admin access and upload workflow](docs/admin-gallery.md)
- [Playback behavior and rendering boundaries](docs/playback.md)
- [Media worker](media-worker/README.md) and [processing operations](docs/media-processing.md)
- [Job-processing release and rollback gates](docs/media-jobs-release.md) (local preparation only)
- [Storage, shared delivery and rollback](docs/storage.md)
- [Retained Cloudflare Worker](cloudflare-assets/README.md) and [historical rollout evidence](cloudflare-assets/ROLLOUT.md)
