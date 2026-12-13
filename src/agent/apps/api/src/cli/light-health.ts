// Health check for the light self-hosted server: exits 0 only when the API answers /ready
// (database reachable). Used by the Compose healthcheck and by operators.
const port = Number(process.env.MYCELLIOS_LIGHT_PORT ?? 3100);
try {
  const response = await fetch(`http://127.0.0.1:${port}/ready`, {
    signal: AbortSignal.timeout(5000),
    headers: { accept: "application/json" },
  });
  process.exit(response.ok ? 0 : 1);
} catch {
  process.exit(1);
}
