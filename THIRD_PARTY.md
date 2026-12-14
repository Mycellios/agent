# Third-party software

## Mycellios Agent

[Mycellios Agent](https://github.com/Mycellios/agent) incorporates Rakazo, originally published at
https://github.com/elie222/rakazo, based on revision
`2150350db0c90a99871884c1ad8ebdf6ee6156d5`, with Mycellios adaptations.
The [Apache-2.0 license](https://github.com/Mycellios/agent/blob/main/src/agent/LICENSE)
and [upstream notices](https://github.com/Mycellios/agent/blob/main/src/agent/NOTICE)
ship in `src/agent` in the combined release source archive. Paths under
`src/agent` below refer to that archive and the application repository.
Its internal npm packages use the `@mycellios` scope; they are not published to a
registry. The npm migration is not yet release-qualified.

Unless a file states otherwise, Mycellios source code is licensed under the
PolyForm Shield License 1.0.0 (`LICENSE`). Revisions published before
2026-11-21 remain available under `GPL-3.0-only` (repository root) and
`Apache-2.0` (`src/agent`). Code that Mycellios incorporates from Rakazo remains
under Apache-2.0; Mycellios modifications and additions in `src/agent` are
licensed under PolyForm Shield 1.0.0 (see `src/agent/NOTICE`).

Mycellios uses open-source libraries for model loading, tensor execution,
transport and its user interfaces. These dependencies do not replace the
Mycellios planner, scheduler or distributed runtime.

The exact JavaScript dependency graph is recorded in `package-lock.json`. The
portable Python runtime is pinned by platform under `scripts/wheel-locks/`.
Release artifacts include a generated CycloneDX SBOM and provenance evidence;
those machine-readable files are authoritative for a particular build.

Core runtime dependencies include:

| Library | License | Role |
| --- | --- | --- |
| PyTorch | BSD-3-Clause | Tensor execution on supported compute backends |
| Transformers | Apache-2.0 | Model definitions, configuration and tokenizers |
| Accelerate | Apache-2.0 | Device-aware model loading |
| safetensors | Apache-2.0 | Tensor-file loading |
| NumPy | BSD-3-Clause | Numeric and tensor metadata utilities |
| aiohttp | Apache-2.0 | Python runtime transport |
| SentencePiece | Apache-2.0 | Tokenizer support |

The JavaScript application also distributes the packages declared under
`dependencies` in `package.json`; their individual licenses are preserved by
their packages and reported by the release SBOM.

Hardware SDKs and drivers may have separate vendor terms and are not
relicensed by Mycellios. Review the generated SBOM and applicable vendor terms
before redistributing a release artifact.

## Adapted receipt invariant

The fail-closed zero-work invariant in
`src/contracts/distributed-execution-receipt.ts` is adapted from the receipt
coverage verifier in `leyten/shard` at revision
`fcf728096948c7686bcf0897e9acb75d1abda1d5` (`shard/receipt.py`). Shard is
licensed under Apache License 2.0, Copyright 2026 leyten. Mycellios uses its own
typed receipt schema, canonical encoding, trust pins and verification code; no
Shard runtime is included or required.

## Adapted activation-integrity challenge

The commit-first activation sketch in
`python/distributed_runtime/activation_integrity.py` is adapted from
`leyten/shard` at revision
`fcf728096948c7686bcf0897e9acb75d1abda1d5` (`shard/challenge.py`). Shard is
licensed under Apache License 2.0, Copyright 2026 leyten. The Mycellios version
is modified to use a domain-separated hash stream, sampling without
replacement, strict bounded wire validation and explicit fail-closed error
codes. It includes no c0mpute code and does not require either external runtime.

## Design references for the public-quality candidate

The comparison refreshed on 2026-09-18 used the following source snapshots:

| Reference | Revision and license record | Design input |
| --- | --- | --- |
| c0mpute | [`fcd4690fb6b19af51e801069ce6d35ae93b6db7a`](https://github.com/leyten/c0mpute/tree/fcd4690fb6b19af51e801069ce6d35ae93b6db7a); [README license: TBD](https://github.com/leyten/c0mpute/blob/fcd4690fb6b19af51e801069ce6d35ae93b6db7a/README.md#license) | Model-specific availability and worker preparation states. |
| shard | [`fcf728096948c7686bcf0897e9acb75d1abda1d5`](https://github.com/leyten/shard/tree/fcf728096948c7686bcf0897e9acb75d1abda1d5); [Apache-2.0 and third-party NOTICE](https://github.com/leyten/shard/blob/fcf728096948c7686bcf0897e9acb75d1abda1d5/NOTICE) | Bounded transport and run-specific validation. |
| AntSeed | [`aef3462a52d45b4d6734e230f86c0ecd01cb1be5`](https://github.com/AntSeed/antseed/tree/aef3462a52d45b4d6734e230f86c0ecd01cb1be5); [GPLv3 license](https://github.com/AntSeed/antseed/blob/aef3462a52d45b4d6734e230f86c0ecd01cb1be5/LICENSE) | Evidence freshness, retry lifecycle and installed-runtime validation. |

The public-quality candidate implements its UI and reliability patterns
independently in Mycellios. This comparison adds no copied source, visual
assets or bundled dependencies from these repositories; it does not replace
the existing adapted-code notices above. In particular, c0mpute's unspecified
license is not treated as permission to copy its implementation or assets.
The resulting work plan is maintained in [`docs/ROADMAP.md`](docs/ROADMAP.md).


## Mycellios Agent typeface

The web Agent bundles Geist Variable 5.3.0 from `@fontsource-variable/geist`.
Copyright 2024 The Geist Project Authors. Its SIL Open Font License 1.1 is
shipped at `src/agent/apps/web/public/licenses/geist-OFL.txt`.

## Demo-video recorder fonts

`sidecars/demo-video` bundles Fraunces (latin subset) and Manrope
(variable, latin), both under the SIL Open Font License 1.1. Copyright holders and sources are
in `sidecars/demo-video/src/engine/assets/FONT-NOTICE.txt`. The sidecar's seccomp profile
(`deploy/seccomp-chromium.json`) is Docker's default profile from `moby/profiles` (Apache-2.0)
with `clone`, `unshare` and `setns` allowed.

## Desktop video studio

Desktop includes Three.js 0.187.0 and its selected examples (MIT, copyright
2010–2026 Three.js authors), plus the Latin variable fonts Fraunces and Manrope
(SIL Open Font License 1.1). The build copies the licenses and copyright notices
alongside the graphics modules and fonts in `dist/animation/stage`.
On the first approved local render, Desktop downloads a separate FFmpeg executable
from the [ffmpeg-static b6.1.1 release](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1).
The platform, lengths and SHA-256 checksums are pinned in
`src/agent/apps/desktop/src/animation-encoders.json`.

## Word document preview

The web Agent previews Word (.docx) files with mammoth (BSD-2-Clause) and its JSZip
dependency (MIT, chosen from MIT OR GPL-3.0),
then sanitizes the result with DOMPurify (Apache-2.0, chosen from MPL-2.0 OR
Apache-2.0). Their license texts ship inside the installed npm packages and are
reported by the release SBOM.

## Interface sounds

The web Agent synthesizes its task, action and attention sounds with cuelume
(MIT), which generates them live through the Web Audio API without audio files.
Its license text ships inside the installed npm package and is reported by the
release SBOM.

## Platform brand icons

`landing/src/rebrand/PlatformLogo.tsx` includes the Apple, Windows, Linux and
Android brand icons from Font Awesome Free 6.7.2. Copyright 2024 Fonticons, Inc.
(https://fontawesome.com). Licensed under the Creative Commons Attribution 4.0
International License (https://creativecommons.org/licenses/by/4.0/). The marks
identify download platforms only and imply no endorsement.

## agent-desktop

Windows Desktop installers include the `agent-desktop` 1.3.1 command-line binary
(Vercel Labs, [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop),
Apache-2.0), used unmodified for opt-in accessibility control of the owner's own
applications. Its SHA-256 is pinned and verified when packaging and before every
use.

## WhatsApp linked device

The WhatsApp connector needs Baileys 7.0.0-rc14 (WhiskeySockets, MIT), whose Signal
dependencies are `libsignal` 6.0.0 (GPL-3.0) and `whatsapp-rust-bridge` 0.5.4
(WebAssembly that contains AGPL-3.0 code). Those licenses are incompatible with
PolyForm Shield, so Desktop release builds do not include this runtime and report
WhatsApp as unavailable; `verify-release.cjs` refuses to package it. It can be
built only for local, non-distributed testing with
`MYCELLIOS_DESKTOP_WHATSAPP_RUNTIME=local-gpl`. Shipping WhatsApp requires a
Signal implementation under a compatible license. See
`specs/whatsapp-linked-device/spec.md`.

## Integrated development tooling

Desktop development resources may bundle npm and its bundled dependencies from
its build toolchain, including npm's Artistic-2.0 license in the copied npm
resource directory. The managed source copy retains this repository's GPL-3.0
and Agent's upstream Apache-2.0 notices. Development dependencies are installed
separately into per-device app data; they do not replace the stable application.

## Bloub eye artwork and motion

Mycellios avatars adapt the eye geometry, felt pads and pure idle gaze/blink math from
NorbertBodziony/bloub 0.6.4, revision 7983de0bb7e868ac84881581eaa8c2e1f459dd30.
Copyright (c) 2026 Jérémy Perret, MIT License. Full notice:
`src/agent/packages/core/assets/Bloub-LICENSE.txt`. No SolidJS runtime or reference app
application code is included. The mycelium body artwork is generated for Mycellios.
