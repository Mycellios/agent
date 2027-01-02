export function storeVersion(version, build) {
  if (!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version)) throw Error('Invalid release version');
  const [major,minor,patch] = version.split('.').map(Number);
  const base = 100000 + major*1000000 + minor*1000 + patch;
  const code = Number(build ?? base);
  if (major > 1999 || !Number.isSafeInteger(code) || code < base || code > 2100000000) throw Error('Invalid store build');
  return {version,code};
}
