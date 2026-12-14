# Desktop releases

Mycellios Desktop is released by the workflows in this repository's root
`.github/workflows`. GitHub does not run workflows under `src/agent/.github`.
Nobody picks a version or pushes a release tag by hand.

## How a release happens

1. Each pull request that changes `src/agent` writes its notes in
   `src/agent/changelog.d` ([release notes](../../../docs/DEVELOPMENT.md#desktop-release-notes)).
2. Every day at 05:00 UTC, `desktop-auto-release.yml` turns the waiting notes into
   the next version (major for a breaking change, patch for fixes only, minor
   otherwise), merges that version change to `main` and starts
   `installer-release.yml`.
3. `installer-release.yml` admits the current `main` revision when its version has
   no release yet and builds every platform from that one revision: Windows, Linux
   (DEB and RPM), both Mac architectures and the Android build input.
4. Its `publish` job checks each platform's receipt against that revision and
   publishes the `desktop-v<version>-windows-preview` GitHub release with the
   SHA-256 and size of every file. It never replaces an existing release.
   `verify-promotion` then checks the public catalogs and downloads.
5. The same run builds that revision's self-host images. Once the release is
   public, `self-host-release` adds the `v<version>` tag to its `app`, `computer`
   and `updater` images and tags the commit `v<version>`: the self-host release of
   that version ([published images](./self-host.md#published-images-and-tags)).

`npm run release:patch`, `release:minor` and `release:major` in `src/agent`
prepare a version by hand when one is needed. They publish nothing.

A failed job can be re-run from the same workflow run. Publication never replaces
a published release, file or tag with different content.

## Signing and updates

The default Windows preview is unsigned. Windows can show an unknown publisher
or a SmartScreen prompt. Mac previews use ad-hoc signatures without notarization.
Linux packages are unsigned. The original signing host signs the Android input
before the download page links it.

Desktop checks the official catalog and package SHA-256. Previews require
Restart or the system installer. The first move from an unsigned Windows build
to a signed one still requires Restart. Never bypass a Windows security prompt.

For signed builds the Engine release workflow uses Azure Artifact Signing.
The installer, app, helpers and installed uninstaller must all have trusted
timestamped signatures from the same publisher. Desktop checks the running
app and the staged file independently of the feed. The helper checks again
under the file lock before and after Windows attachment checks and before
reopening. A failed check leaves the manual download path available.

The independent idle installation setting stays off until the signed release
and physical upgrade qualify. On that channel, fresh installations can restart
after a cancellable fifteen-second countdown when local work is idle and the
window confirms it is safe. Existing opt-outs or unreadable preferences keep
automatic installation off. See the [Engine release procedure](https://github.com/Mycellios/mycellios/blob/main/specs/trusted-distribution/spec.md)
for activation and recovery.
