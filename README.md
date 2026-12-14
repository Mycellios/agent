# Mycellios Agent

Build and run **Micos**, personal AI agents that keep their conversations,
use tools and work on tasks across sessions. Use the web or desktop app,
connect a model provider or host the service yourself.

[Open Agent](https://www.mycellios.com/agent/) · [Download Desktop](https://www.mycellios.com/downloads/desktop) · [Self-host](src/agent/docs/self-host.md) · [Mycellios Engine](https://github.com/Mycellios/mycellios)

This is the application repository. [Mycellios Engine](https://github.com/Mycellios/mycellios)
is the distributed inference runtime, with its own coordinator, compute nodes and API.

## Build from source

Use Git, Node.js 24 and npm. Run these commands from a clean checkout.
The first command fetches the shared contracts and build tools from one
[reviewed Engine revision](engine-inputs.json) and checks its native identity.
Only the application is tracked under `src`. The generated Engine inputs stay
outside Agent Git. Repeat the first step after updating the checkout.

```sh
node scripts/prepare-engine.mjs
npm ci --ignore-scripts
npm ci --prefix src/agent --ignore-scripts
npm --prefix src/agent run db:generate
npm --prefix src/agent run build --workspace @mycellios/web
```

The same build command accepts `@mycellios/api`, `@mycellios/worker` or
`@mycellios/desktop`. To run the services, follow the
[database and local setup guide](src/agent/README.md#local-development-source-checkout).
Launching Electron requires its native dependencies and install scripts.
For an existing local Engine clone, pass its path to `node scripts/prepare-engine.mjs`.
The pinned commit is checked out in a temporary directory. Your Engine clone stays
intact. Preparation can refresh unchanged generated files. It stops if one has
local edits. Keep changes to those files in the Engine repository.

For a local Compose image, run the preparation step first and use this repository
root as the Docker build context. The image needs the verified Engine identity
and shared modules alongside the application.

## Contribute

- [Web and mobile UI](src/agent/apps/web), [Desktop](src/agent/apps/desktop),
  [API](src/agent/apps/api), [worker](src/agent/apps/worker) and [packages](src/agent/packages)
  live here. Open application issues and pull requests in this repository.
- Run `node --test scripts/engine-identity.test.mjs` and `node scripts/check-agent.mjs`
  after setup. Also run the tests for the feature you changed. Linux CI builds
  the four applications and starts the packaged standalone server in isolation.
- [Engine inputs](engine-inputs.json) lists the shared modules, tools and deployment
  fixtures needed to build the app. Propose changes to those files in Engine.
- The [release repository](https://github.com/Mycellios/mycellios) pins a
  reviewed Agent commit for coordinated web and installer releases. Existing
  download URLs and self-host upgrade paths stay there. See the
  [release notes](https://www.mycellios.com/changelog).
- Report vulnerabilities through the [security policy](src/agent/SECURITY.md).

## Check a coordinated release

The Desktop version, lockfile and changelog come from the coordinated release.
In a clean release checkout, run `node scripts/prepare-engine.mjs --release`.
This checks the complete Git tree of `src/agent`, including file modes, against
the sealed application tree in that exact Engine revision. It also checks the
version in both npm manifests. Use the normal preparation command on branches
with unreleased changes.

## History and licensing

The first 902 commits preserve Agent history since its import into Mycellios.
See the [Agent notice](src/agent/NOTICE) for upstream attribution and the scope of
the [Apache License](src/agent/LICENSE) and [PolyForm Shield](LICENSE).
Keep the [third-party notices](THIRD_PARTY.md) with the application and its shared Engine inputs.
