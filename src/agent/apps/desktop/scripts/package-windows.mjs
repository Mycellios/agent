import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { withWindowsCopyRetry } from './windows-copy-retry.mjs';
import { stageDevelopmentResources } from './development-resources.mjs';
import { stageCompactResources, verifyCompactServer } from './compact-resources.mjs';
import { prepareWindowsInstaller, writeStandaloneWindowsConfig } from './windows-installer.mjs';
import { writeBuildIdentity } from './desktop-release.mjs';
import { writeWindowsPayloadBlockmap } from './windows-payload-blockmap.mjs';
import { execFileSync } from 'node:child_process';
import { verifySignedHelperPins } from './windows-signed-helpers.mjs';
import { windowsSigningConfiguration } from './windows-signing.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argument = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
const runtimeMsi = argument('--runtime');
const runtimeSha256 = argument('--sha256');
if (!runtimeMsi || !runtimeSha256) throw new Error('Use --runtime <verified MSI> --sha256 <pinned hash>');
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const output = argument('--out') ?? path.join(root, 'release');
const signing = windowsSigningConfiguration();
const buildIdentity = await writeBuildIdentity(root, output);
const development = await stageDevelopmentResources(root);
const compact = await stageCompactResources(root, development, output);
// Accessibility control of the user's apps (specs/desktop-accessibility-control).
const appControlBinary = path.resolve(root, '../../node_modules/agent-desktop/bin/agent-desktop-win32-x64.exe');
const config = await prepareWindowsInstaller({separateRuntime:!process.argv.includes('--bundle-runtime'), desktopRoot: root, runtimeMsi, runtimeSha256, output, version, development, compact, buildIdentity, appControlBinary });
const configFile = await writeStandaloneWindowsConfig(root,config,output);
await withWindowsCopyRetry(async () => {
  const { Arch, build, Platform } = await import('electron-builder');
  await build({ targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), projectDir: root, config:configFile, publish: 'never' });
});
// Check all packaged executables before the installer runs. The installed
// uninstaller is checked during qualification, before issuing the final receipt.
if (signing.mode !== 'unsigned-preview') {
  await verifySignedHelperPins(path.join(output,'win-unpacked/resources'), signing);
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'scripts/verify-windows-signature.ps1'),
    '-Directory', path.resolve(output), '-Version', version, '-Publisher', signing.publisher], {stdio: 'inherit', windowsHide: true, timeout: 300_000});
}
// Keep the release's standard blockmap without forcing a 7z payload. This writes
// a sidecar only; the qualified installer bytes and manual-update policy stay intact.
await writeWindowsPayloadBlockmap(path.join(output, `Mycellios-Desktop-${version}-windows-x64-pilot.exe`));
console.log(JSON.stringify({compactServer:await verifyCompactServer(path.join(output,'win-unpacked/resources/local-server'))}));

