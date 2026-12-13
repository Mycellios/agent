# Mycellios Agent split candidate

Keep the application under src/agent and follow its AGENTS.md.
Engine owns the paths listed in engine-inputs.json. Refresh them from one reviewed
Engine commit together, preserve their licenses, and verify the paired checkout.
Never activate inherited workflows or publish from this migration checkout.
For standalone web builds verify the pinned Engine manifest with node --test scripts/engine-identity.test.mjs.
