import { lightModuleDir, readLightConfig, startLightServer } from "../light-server.js";

// Secrets are read once and removed before PostgreSQL or any child process inherits them.
const config = await readLightConfig(process.env, process.cwd(), lightModuleDir());
delete process.env.MYCELLIOS_LIGHT_OWNER_PASSWORD;
delete process.env.MYCELLIOS_LIGHT_DATA_KEY;

const server = await startLightServer(config);
process.stdout.write(
  `${JSON.stringify({ lightServer: "ready", origin: server.origin, listen: `${config.hostname}:${config.port}` })}\n`,
);
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server.close();
  process.exit(0);
}
process.once("SIGTERM", () => void close());
process.once("SIGINT", () => void close());
