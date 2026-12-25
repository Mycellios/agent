// Only the Desktop UI is local. Authentication and account actions use the real service.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { projectLocalEnvironment, projectRoot } from './project-local-env.mjs';

const require = createRequire(import.meta.url);
const profile = path.resolve(process.argv[2] || path.join(projectRoot, 'data', 'production-dev'));
const desktop = path.join(projectRoot, 'apps', 'desktop');
const preference = JSON.parse(await readFile(path.join(profile, 'local-renderer.json'), 'utf8'));
if (preference.schema !== 'mycellios-local-renderer/1' ||
    preference.nativeVersion !== require('../apps/desktop/package.json').version ||
    !/^local-web\/[a-f0-9]{64}$/.test(preference.directory)) {
  throw new Error('Prepare the matching Dev interface before starting Desktop.');
}
// The stack identifies the isolated Dev window. No API, proxy or worker is started.
const stack = JSON.stringify({ web: 5194, api: 13132, ready: 13133, data: path.join(profile, 'data') });
const env = projectLocalEnvironment({ ...process.env, MYCELLIOS_DEV_STACK: stack });
const child = spawn(require('electron'), [desktop, '--lang=es'], {
  cwd: projectRoot,
  env: {
    ...env,
    RAKAZO_WEB_URL: 'https://www.mycellios.com/agent',
    RAKAZO_PERFORMANCE_USER_DATA: profile,
    MYCELLIOS_DEV_LOCAL_RENDERER: '1',
    MYCELLIOS_DEV_BRANCH: 'Producción · datos reales',
    MYCELLIOS_DEV_HUE: '24',
    RAKAZO_DISABLE_AUTO_UPDATE: '1',
  },
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
});
child.once('exit', code => { process.exitCode = code ?? 1; });
