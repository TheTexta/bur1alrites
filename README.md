# bur1alrites

A video portfolio built with Next.js, React and Three.js. Supabase provides
authentication and gallery metadata; Cloudflare R2 stores media.

- Responsive gallery with desktop hover previews, intent-only mobile previews and adaptive HLS playback.
- Full video rooms with direct links at `/?video=<slug>`.
- An authenticated editor for uploads, metadata, ordering and archive visibility.
- A navigation bridge for previews embedded in the parent portfolio at `dextery.dev`.

## Requirements

- Node.js 22 or later and npm.
- A configured Supabase Auth/Postgres project, R2 bucket and HTTPS media delivery.
- FFmpeg is required only for the separate [media worker](media-worker/README.md).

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

Open `http://localhost:3000`; admin sign-in is at `/admin`.
The shared admin masthead exposes View site, Appearance and Sign out under
**Account**; gallery/upload navigation remains directly available.
The admin footer links to Dexter Young's portfolio in a new tab.
The **Media** section inspects editor-managed R2 originals and derivatives.
Registered clips (including archived direct-link clips) remain protected;
only verified expired, unregistered incoming uploads have a supported removal
path, disabled by default. See [Media safeguards](docs/admin-gallery.md#media-inventory-and-permanent-removal-local-preparation).
For an existing installation, confirm its migrations rather than reapplying them.

## Architecture

- `src/app/` contains the App Router UI, HTML/Three.js rendering and admin API.
- `src/lib/` owns gallery access, media URLs, HLS and the shared preview lifecycle.
- `supabase/migrations/` defines gallery schema, reservations and access policies.
  Server APIs default to the site-specific admin claim before service-role writes;
  optional server-only shadow/shared membership rollout is documented below.
- `media-worker/` processes archival masters separately from the web application.
- `cloudflare-assets/` retains the shared delivery Worker's historical source.
  Publishing belongs to `TheTexta/dextery-infrastructure`, not this checkout.

## Checks

`npm run check:features` validates the [feature map](verification/features.json),
CMS hashes and browser imports. Update `verification/check.mjs` and
`verification/imports.mjs` together from the infrastructure toolkit.

```bash
npm run doctor
npm run check
npm test
npm run test:coverage
npm run test:e2e
npm run verify
npm run assets:check
```

| Command | Scope |
| --- | --- |
| `doctor` | Read-only local Node 22+, dependency resolution and lockfile drift checks. No env values, network, installs or repairs. |
| `check` | Feature checks, ESLint, Next route type generation and TypeScript. |
| `lint:fix` | Apply ESLint's automatic fixes. Pass `-- <path>` to limit the files. |
| `test` / `test:unit` | All deterministic unit/integration tests, including access, uploads, media processing and retained Worker safeguards. Pass `-- <test path>` to run a subset. |
| `test:coverage` | Run the same suite with V8 coverage for `src/`. See the terminal summary and `coverage/index.html`. |
| `test:e2e` | Starts its own loopback Next server and fixture-only database, then checks the CMS, mobile swiping from the WebGL hero into the gallery, playback and navigation. Requires installed Playwright Chromium and FFmpeg. |
| `verify` | `check`, all unit/integration tests and `build:offline`. Browser tests remain a separate command. |

Lint fails on warnings and uses TypeScript types to catch
unhandled or misused promises. React JSX callbacks can handle their own async
errors. Coverage is diagnostic; browser tests cover interactions separately.

`build:offline` uses sanitized dummy configuration and Webpack, disables telemetry,
and refuses any Next `.env` files (except `.env.example`) instead of touching
them. Run it and `test:e2e` in a clean checkout/worktree with dependencies already
available. Neither command installs packages, deploys, uses production credentials
or mutates shared services. Builds/dev servers write local `.next` output and need
adequate disk space; they are not a network sandbox.

[Verify](.github/workflows/ci.yml) runs on pushes and pull requests. The `offline`
job runs `verify` and fixture browser tests with Chromium and FFmpeg, without
production secrets. Pull requests to `main` require `offline`, `Vercel`,
`Repair policy` and `Repair release`.

If a push run is missing, GMK Reviews can dispatch `Verify` on `main` with the
full 40-character commit SHA as `revision`. In `Recovery offline`, check that
the `Checked out recovery revision` log matches the missed commit. The GitHub
dispatch is associated with `main`, while the browser fixtures run on the
supplied revision.

The public gallery reads published items and their descriptions in a single
uncached query, so edits, withdrawals and worker publications are visible on
the next successful server read. Gallery read errors
fail closed rather than displaying a hard-coded historical catalogue. Existing
delivery objects/direct URLs are not revoked by this application-level filtering;
archiving remains gallery withdrawal, not privacy or media deletion.

`assets:check` compiles the retained Worker without deploying. To check and serve
the production application locally, with configuration in place:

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
