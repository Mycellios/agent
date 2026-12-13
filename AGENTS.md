# Mycellios Agent

Develop Agent in src/agent and follow its AGENTS.md. Use npm and commit both
lockfiles when changing their dependencies. Keep inherited workflows nested.
The read-only Agent CI in .github/workflows/ci.yml checks the standalone app.

Engine owns the shared paths in engine-inputs.json. Refresh them together from
one reviewed Mycellios/mycellios revision, preserving notices and file modes.
Run node scripts/prepare-engine.mjs, node --test scripts/engine-identity.test.mjs
and the focused checks in README.md. Never generate native identity from Agent.

Put user-visible changes in a fresh src/agent/changelog.d/<branch>.md fragment.
After merge, import the reviewed main revision in Mycellios/mycellios using its
Agent source sync. That repository owns production versions, changelog assembly,
installer signing, coordinated releases and rollback. Do not bump versions here.

When mirroring a coordinated release, use the generated changelog and Desktop
version files from that exact Engine revision. Remove only consumed notes.
After committing the snapshot locally, run node scripts/prepare-engine.mjs --release
to verify the entire src/agent tree matches the pinned release. Keep Engine's
release-only Git attributes and workflows under scripts/engine-inputs, outside
their active paths.
