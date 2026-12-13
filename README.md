# Mycellios Agent

Local split candidate. The application and its notices live in [src/agent](src/agent/README.md).
Use Node 22.22.2+ or 24 and npm. Install the shared dependencies with `npm ci`
here and the application with `npm ci --prefix src/agent`. For a focused check:

```sh
cd src/agent
npx vitest run packages/contracts/src/auth.test.ts packages/contracts/src/credit-units.test.ts apps/web/src/lib/direct-channel.test.ts
```

The shared source snapshot is pinned by [engine-inputs.json](engine-inputs.json).
The root license covers Engine sources. Retain the [Agent license](src/agent/LICENSE)
and [notices](src/agent/NOTICE). The first 902 commits cover Agent history
since import into Mycellios. Earlier upstream history is outside this export.

Web builds require Engine's native provenance. For web, packaging and integration
use the paired checkout described in Engine's README. Nested workflows are historical.
Production and release automation still belong to the original repository.
