import {stageContributionComponent} from './contribution-component.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Linux x64 pilot; the same hosted frontend and existing headless service, no second engine. */
export async function prepareLinuxInstaller({ desktopRoot, runtimeDeb, runtimeSha256, output, version, development, separateRuntime=false, turboPilot = false }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid Desktop version');
  if (!/^[a-f0-9]{64}$/.test(runtimeSha256)) throw new Error('A pinned runtime hash is required');
  const info = await lstat(runtimeDeb);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Runtime payload must be a regular DEB');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(runtimeDeb)) hash.update(chunk);
  if (hash.digest('hex') !== runtimeSha256) throw new Error('Runtime payload hash mismatch');
  await mkdir(output, { recursive: true });
  let manifest = path.join(output, 'runtime.json');
  // The RPM source archive checks the original Git modes after Electron packaging.
  const stagedScripts = await mkdtemp(path.resolve(output, 'runtime-scripts-'));
  for (const name of ['install-runtime.sh', 'describe-runtime.sh']) {
    const target = path.join(stagedScripts, name);
    await copyFile(path.join(desktopRoot, 'scripts', name), target);
    if (process.platform === 'linux') await chmod(target, 0o755);
  }
  // Keep privileged files out of public builds until physical qualification.
  const fpm = turboPilot === true ? await stageTurboPilot(stagedScripts) : undefined;
  await writeFile(manifest, JSON.stringify({ schema: 'mycellios-desktop-runtime/1', file: 'mycellios-runtime.deb', sha256: runtimeSha256 }, null, 2));
  if(separateRuntime)manifest=await stageContributionComponent({file:runtimeDeb,sha256:runtimeSha256,output,extension:'deb'});
  const agentRoot = path.resolve(desktopRoot, '../..');
  const repository = path.resolve(agentRoot, '../..');
  return {
    beforePack: path.join(desktopRoot, 'scripts/verify-release.cjs'),
    appId: 'com.mycellios.agent.desktop', productName: 'Mycellios Desktop',
    artifactName: 'Mycellios-Desktop-' + version + '-linux-x64-pilot.${ext}',
    directories: { output: path.resolve(output), buildResources: path.join(desktopRoot, 'assets') },
    files: ['dist/**/*', '!dist/**/*.map', 'package.json'],
    extraMetadata: { name: 'mycellios-desktop', version, main: 'dist/main.js', homepage: 'https://www.mycellios.com', desktopName: 'mycellios-desktop.desktop' },
    extraResources: [
      { from: path.join(agentRoot, 'scripts/mycellios-cli.mjs'), to: 'cli/mycellios-cli.mjs' },
      { from: path.join(desktopRoot, 'local-server'), to: 'local-server', filter: ['**/*', '!node_modules{,/**/*}'] },
      { from: path.join(desktopRoot, 'local-server/node_modules'), to: 'local-server/node_modules', filter: ['**/*', '!**/.bin{,/**/*}'] },
      ...(development ? [{from:development.source,to:'development-source'}, {from:development.npm,to:'development-tools/npm'}] : []),
      ...(!separateRuntime ? [{ from: path.resolve(runtimeDeb), to: 'contribution/mycellios-runtime.deb' }] : []),
      { from: manifest, to: 'contribution/runtime.json' },
      { from: path.join(stagedScripts, 'install-runtime.sh'), to: 'contribution/install-runtime.sh' },
      { from: path.join(stagedScripts, 'describe-runtime.sh'), to: 'contribution/describe-runtime.sh' },
      { from: path.join(desktopRoot, 'scripts/runtime-public-status.cjs'), to: 'contribution/runtime-public-status.cjs' },
      { from: path.join(desktopRoot, '../web/dist'), to: 'web', filter: ['**/*', '!**/*.map'] },
      { from: path.join(agentRoot, 'infra/compose/docker-compose.images.yml'), to: 'stack/docker-compose.images.yml' },
      { from: path.join(agentRoot, 'infra/compose/stack-env.example'), to: 'stack/stack-env.example' },
      { from: path.join(repository, 'LICENSE'), to: 'licenses/Mycellios-PolyForm-Shield-1.0.0.txt' },
      { from: path.join(agentRoot, 'LICENSE'), to: 'licenses/Agent-upstream-Apache-2.0.txt' },
      { from: path.join(repository, 'THIRD_PARTY.md'), to: 'licenses/THIRD_PARTY.md' },
    ],
    linux: { target: [{ target: 'AppImage', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }], executableName: 'mycellios-desktop', syncDesktopName: true, icon: path.join(desktopRoot, 'assets/icon.png'), category: 'Utility', maintainer: 'Mycellios <support@mycellios.com>' },
    deb: { compression: 'gz', ...(fpm ? { fpm } : {}), depends: [...(fpm ? ['python3'] : []), 'libgtk-3-0 | libgtk-3-0t64', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libasound2 | libasound2t64', 'libgbm1', 'libsecret-1-0', 'systemd', 'policykit-1', 'shared-mime-info'] },
    appImage: { compression: 'gzip' },
    publish: [],
  };
}

async function stageTurboPilot(stagedScripts) {
  // Only the system DEB may supply the privileged helper, never the AppImage.
  const scripts = path.dirname(fileURLToPath(import.meta.url));
  const system = path.join(stagedScripts, 'system');
  const lib = path.join(system, 'usr/lib/mycellios');
  const units = path.join(system, 'usr/lib/systemd/system');
  const wants = path.join(units, 'multi-user.target.wants');
  await mkdir(lib, { recursive: true });
  await mkdir(wants, { recursive: true });
  for (const dir of [system, path.join(system, 'usr'), path.join(system, 'usr/lib'), lib,
    path.dirname(units), units, wants]) await chmod(dir, 0o755);
  for (const name of ['turbo', 'turbo-build', 'turbo-python', 'turbo-requirements.txt']) {
    await copyFile(path.join(scripts, name), path.join(lib, name));
    await chmod(path.join(lib, name), name.endsWith('.txt') ? 0o644 : 0o755);
  }
  await copyFile(path.join(scripts, 'mycellios-turbo.service'), path.join(units, 'mycellios-turbo.service'));
  await chmod(path.join(units, 'mycellios-turbo.service'), 0o644);
  await symlink('../mycellios-turbo.service', path.join(wants, 'mycellios-turbo.service'));
  return ['--before-remove', path.join(scripts, 'turbo-prerm'), system + '/=/'];
}
