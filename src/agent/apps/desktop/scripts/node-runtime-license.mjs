import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

// https://github.com/nodejs/node/blob/v24.22.2/LICENSE, also shipped in the official tarball.
const packagedVersion = "v24.22.2";
const licenseDigest = "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace";
// The official Windows distribution ships exactly the same text with CRLF.
const windowsLicenseDigest = "ed34dd8e3f0a78dbaf00d0444ce8e285b015b765379c2e17880455f70370f8e9";

function verifyReleaseLicense(bytes, fromDistribution = false) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== licenseDigest && !(fromDistribution && digest === windowsLicenseDigest)) {
    throw new Error(`Invalid Node runtime license for ${packagedVersion}`);
  }
  return bytes.toString("utf8");
}

export async function fetchNodeRuntimeLicense(
  version,
  { request = fetch, sleep = setTimeout, read = readFile } = {},
) {
  if (!/^v\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid Node runtime version");
  if (version === packagedVersion) {
    // The official archive puts node in bin/ on Unix and next to LICENSE on Windows.
    const licensePath = path.resolve(
      path.dirname(process.execPath),
      process.platform === "win32" ? "LICENSE" : "../LICENSE",
    );
    try {
      return verifyReleaseLicense(await read(licensePath), true);
    } catch (error) {
      // Some tool caches contain only the executable. Keep the versioned download
      // for those installations, but fail on unreadable or altered license data.
      if (error?.code !== "ENOENT") throw error;
    }
  }
  const url = `https://raw.githubusercontent.com/nodejs/node/${version}/LICENSE`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await request(url, { signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      if (attempt === 2) throw error;
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (!response.ok) {
      if ((response.status >= 500 || [408, 429].includes(response.status)) && attempt < 2) {
        await response.body?.cancel();
        await sleep(1000 * (attempt + 1));
        continue;
      }
      throw Error(`Could not retain the Node runtime license (HTTP ${response.status})`);
    }
    if (version === packagedVersion)
      return verifyReleaseLicense(Buffer.from(await response.arrayBuffer()));
    const text = await response.text();
    if (!text.includes("Node.js is licensed for use as follows:"))
      throw Error("Invalid Node runtime license response");
    return text;
  }
}
