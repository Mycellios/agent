// Only the Desktop UI is local. Authentication and account actions use the real service.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { projectLocalEnvironment, projectRoot } from './project-local-env.mjs';

const require = createRequire(import.meta.url);
const profile = path.resolve(process.argv[2] || path.join(projectRoot, 'data', 'production-dev'));
const desktop = path.join(projectRoot, 'apps', 'desktop');
// The stack identifies the isolated Dev window. No API, proxy or worker is started.
const stack = JSON.stringify({ web: 5194, api: 13132, ready: 13133, data: path.join(profile, 'data') });
const env = projectLocalEnvironment({ ...process.env, MYCELLIOS_DEV_STACK: stack });
// Vite only serves UI files. Electron retains the official origin and its session.
for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
Object.assign(process.env, env, {
  APP_BASE_PATH: '/agent/', VITE_DEFAULT_UI_LOCALE: 'es',
  MYCELLIOS_DEV_HMR_CLIENT_PORT: String(env.WEB_PORT),
});
process.chdir(path.join(projectRoot, 'apps/web'));
const { createServer } = await import('vite');
const key = randomBytes(32).toString('hex');
const vite = await createServer({
  // Bundle the two large barrel exports so Chromium does not exhaust pending protocol requests.
  optimizeDeps: { include: ["@mycellios/contracts", "@mycellios/core"] },
  server: { host: '127.0.0.1', port: Number(env.WEB_PORT), strictPort: true, cors: false },
  plugins: [{
    name: 'desktop-private-dev',
    configResolved(config) { config.server.proxy = undefined; },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.headers['x-dev-ui'] !== key || !['GET', 'HEAD'].includes(req.method)) {
          res.writeHead(403).end();
          return;
        }
        delete req.headers['x-dev-ui'];
        next();
      });
    },
  }],
});
await vite.listen();
const child = spawn(require('electron'), [desktop, '--lang=es'], {
  cwd: projectRoot,
  env: {
    ...env,
    MYCELLIOS_WEB_URL: 'https://www.mycellios.com/agent',
    MYCELLIOS_PERFORMANCE_USER_DATA: profile,
    MYCELLIOS_DEV_LOCAL_RENDERER: '1',
    MYCELLIOS_DEV_VITE_KEY: key,
    MYCELLIOS_DEV_BRANCH: 'Producción · datos reales',
    MYCELLIOS_DEV_HUE: '24',
    MYCELLIOS_DISABLE_AUTO_UPDATE: '1',
  },
  stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
});
child.once('exit', async code => { await vite.close(); process.exitCode = code ?? 1; });
