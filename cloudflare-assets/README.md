# Retained asset Worker

Use this historical snapshot for local checks only. **Never deploy it.** It
lacks the current `_pending` path exclusion. Publish or roll back `dextery-assets`
only through `TheTexta/dextery-infrastructure` after the
[delivery checks](../docs/storage.md#shared-delivery-contract).

## Local checks

Use Node.js 22 or later and npm. From the application repository root:

```bash
npm ci
npm run assets:check
npm test -- cloudflare-assets/worker.test.ts
```

`assets:check` uses Wrangler's `--dry-run` to compile the retained snapshot
without publishing a Worker or changing routes. It does not prove that the
snapshot matches the currently deployed shared Worker.

## Documentation

- [Storage and shared delivery](../docs/storage.md): routing, provisioning,
  migration and rollback safeguards.
- [October 2026 rollout record](ROLLOUT.md): historical verification and retention
  evidence, not a current deployment command sequence.
- [Application overview](../README.md).
