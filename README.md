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

For web builds, copy the matching mycellios-native-build-provenance.json from
the Engine build directory into this root. Its verified digest must match
engine-inputs.json. Never regenerate the identity from Agent files.

```sh
node --test scripts/engine-identity.test.mjs
cd src/agent
npm run generate --workspace packages/db
npm run build --workspace apps/web
```

Use the combined checkout described in Engine's README for installer qualification. Nested workflows are historical.
Production and release automation still belong to the original repository.
