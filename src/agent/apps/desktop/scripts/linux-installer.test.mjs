import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile, readlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { prepareLinuxInstaller } from './linux-installer.mjs';

test('Linux packages share the app identity and bundle only a verified runtime, with licenses', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'mycellios-linux-'));
  try {
    const runtimeDeb = path.join(root, 'runtime.deb'); const bytes = Buffer.from('not a real runtime; packaging fixture');
    await mkdir(path.join(root, 'scripts')); await writeFile(path.join(root, 'scripts/install-runtime.sh'), '#!/bin/sh\nexit 0\n');
    await writeFile(path.join(root, 'scripts/describe-runtime.sh'), '#!/bin/sh\nexit 0\n');
    await writeFile(runtimeDeb, bytes);
    const runtimeSha256 = createHash('sha256').update(bytes).digest('hex');
    const scripts = ['install-runtime.sh', 'describe-runtime.sh'];
    const originals = await Promise.all(scripts.map(name => stat(path.join(root, 'scripts', name))));
    const config = await prepareLinuxInstaller({ desktopRoot: root, runtimeDeb, runtimeSha256, output: path.join(root, 'out'), version: '0.3.9', development: {source: path.join(root,'source'),npm: path.join(root,'npm')} });
    for (const [i, name] of scripts.entries()) {
      const source = path.join(root, 'scripts', name);
      const packaged = config.extraResources.find(file => file.to === 'contribution/' + name).from;
      assert.equal((await stat(source)).mode, originals[i].mode, 'packaging must preserve the pinned source mode');
      assert.notEqual(packaged, source);
      assert.deepEqual(await readFile(packaged), await readFile(source));
      if (process.platform === 'linux') assert.equal((await stat(packaged)).mode & 0o777, 0o755);
    }
    assert.equal(config.deb.fpm, undefined);
    assert.ok(!config.deb.depends.includes('python3'));
    assert.ok(!config.extraResources.some(resource => resource.to.includes('turbo')));
    const staged = path.dirname(config.extraResources.find(file => file.to === 'contribution/install-runtime.sh').from);
    await assert.rejects(stat(path.join(staged, 'system')), { code: 'ENOENT' });

    await t.test('only the explicit Turbo pilot stages the system service and helpers', { skip: process.platform === 'win32' }, async () => {
      const pilot = await prepareLinuxInstaller({
        desktopRoot: root, runtimeDeb, runtimeSha256, output: path.join(root, 'pilot'), version: '0.3.9', turboPilot: true,
      });
      assert.ok(pilot.deb.depends.includes('python3'));
      assert.equal(path.basename(pilot.deb.fpm[1]), 'turbo-prerm');
      const system = pilot.deb.fpm[2].split('=')[0];
      assert.equal(pilot.deb.fpm[0], '--before-remove');
      assert.equal((await stat(path.join(system, 'usr/lib/mycellios/turbo'))).mode & 0o777, 0o755);
      assert.equal((await stat(path.join(system, 'usr/lib/mycellios/turbo-build'))).mode & 0o777, 0o755);
      assert.equal((await stat(path.join(system, 'usr/lib/mycellios/turbo-python'))).mode & 0o777, 0o755);
      assert.match(await readFile(path.join(system, 'usr/lib/mycellios/turbo-requirements.txt'), 'utf8'), /^torch==2\.9\.1 --hash=sha256:/m);
      assert.equal(await readlink(path.join(system, 'usr/lib/systemd/system/multi-user.target.wants/mycellios-turbo.service')), '../mycellios-turbo.service');
    });
    assert.equal(config.appId, 'com.mycellios.agent.desktop');
    assert.deepEqual(config.linux.target.map(t => t.target), ['AppImage', 'deb']);
    assert.deepEqual(config.publish, []);
    assert.equal(config.extraResources.some(r=>r.to==='development-source'),true);
    assert.ok(config.extraResources.find(x=>x.to==='cli/mycellios-cli.mjs')?.from.endsWith(path.join('scripts','mycellios-cli.mjs')));
    assert.equal(config.extraResources.some(r=>r.to==='development-tools/npm'),true);
    assert.equal(config.extraResources.some(r => r.to === 'contribution/mycellios-runtime.deb'), true);
    assert.equal(config.extraResources.filter(r => r.to.startsWith('licenses/')).length, 3);
    assert.equal(/apiKey|enrollmentToken|--no-sandbox/.test(JSON.stringify(config)), false);
    assert.equal(JSON.parse(await readFile(path.join(root, 'out/runtime.json'))).sha256, runtimeSha256);
    await assert.rejects(prepareLinuxInstaller({ desktopRoot: root, runtimeDeb, runtimeSha256: '0'.repeat(64), output: path.join(root, 'out'), version: '0.3.9' }), /hash mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

