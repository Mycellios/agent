import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "../../../..");
const pkg = JSON.parse(await readFile(path.join(desktopRoot, "package.json"), "utf8"));
const version = pkg.version;
const require = createRequire(path.join(desktopRoot, "package.json"));

execFileSync(process.execPath, [path.join(desktopRoot, "scripts/build-headless-server.mjs")], {
  stdio: "inherit",
});

const outDir = path.join(desktopRoot, "dist");
const tarballName = `mycellios-server-${version}-linux-x64.tar.gz`;
const tarballPath = path.join(outDir, tarballName);
const stage = await mkdtemp(path.join(tmpdir(), "mycellios-server-pkg-"));

try {
  await mkdir(path.join(stage, "lib"), { recursive: true });
  await mkdir(path.join(stage, "bin"), { recursive: true });
  await mkdir(path.join(stage, "systemd"), { recursive: true });

  await copyFile(
    path.join(desktopRoot, "dist/mycellios-server.mjs"),
    path.join(stage, "lib/mycellios-server.mjs"),
  );
  await chmod(path.join(stage, "lib/mycellios-server.mjs"), 0o755);

  // The host executor loads Koffi for its process and file-handle helpers. Its native binding
  // must travel with the bundle: a server install has no node_modules to resolve it from.
  const koffiRoot = path.dirname(require.resolve("@koromix/koffi-linux-x64/package.json"));
  const koffiTarget = path.join(stage, "lib/node_modules/@koromix/koffi-linux-x64");
  await mkdir(koffiTarget, { recursive: true });
  for (const entry of ["package.json", "index.js", "linux_x64", "musl_x64"]) {
    await cp(path.join(koffiRoot, entry), path.join(koffiTarget, entry), { recursive: true });
  }

  const wrapper = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'INSTALL_DIR="${MYCELLIOS_SERVER_INSTALL_DIR:-/opt/mycellios-server}"',
    'if [ -x "${INSTALL_DIR}/node/bin/node" ]; then',
    '  NODE_BIN="${INSTALL_DIR}/node/bin/node"',
    "else",
    '  NODE_BIN="$(command -v node)"',
    "fi",
    'exec "$NODE_BIN" "${INSTALL_DIR}/lib/mycellios-server.mjs" "$@"',
    "",
  ].join("\n");
  await writeFile(path.join(stage, "bin/mycellios-server"), wrapper, { mode: 0o755 });

  // The installed version, read by the running server (status file) and by the host updater.
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  await writeFile(path.join(stage, "lib/server-version.json"), `${JSON.stringify({ version, revision })}\n`, "utf8");
  // The automatic updater (specs/headless-server-auto-update/spec.md): one script, two units each.
  const updaterRoot = path.join(desktopRoot, "server-updater");
  await copyFile(path.join(updaterRoot, "mycellios-server-update.mjs"), path.join(stage, "bin/mycellios-server-update.mjs"));
  await chmod(path.join(stage, "bin/mycellios-server-update.mjs"), 0o755);

  for (const unit of ["mycellios-server.service", "mycellios-t3-bridge@.socket", "mycellios-t3-bridge@.service"]) {
    await copyFile(path.join(repoRoot, "deploy/systemd", unit), path.join(stage, "systemd", unit));
  }
  for (const unit of [
    "mycellios-server-update-stage.service",
    "mycellios-server-update-stage.timer",
    "mycellios-server-update-install.service",
    "mycellios-server-update-install.timer",
  ]) {
    await copyFile(path.join(updaterRoot, "systemd", unit), path.join(stage, "systemd", unit));
  }

  // Start the staged bundle in isolation: its own directory tree must satisfy every import,
  // including the native module, without the repository's node_modules nearby.
  const probe = spawnSync(
    process.execPath,
    [path.join(stage, "lib/mycellios-server.mjs"), "--help"],
    {
      cwd: stage,
      env: { ...process.env, NODE_PATH: "" },
      encoding: "utf8",
    },
  );
  if (probe.status !== 0) {
    throw new Error(`Staged headless server failed to start:\n${probe.stderr || probe.stdout}`);
  }

  execFileSync("tar", ["-czf", tarballPath, "-C", stage, "."], { stdio: "inherit" });
  const digest = createHash("sha256")
    .update(await readFile(tarballPath))
    .digest("hex");
  await writeFile(`${tarballPath}.sha256`, `${digest}  ${tarballName}\n`, "utf8");
  console.log(`Packaged ${tarballPath} (sha256: ${digest})`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
