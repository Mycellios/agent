import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Publisher signing for the Windows installer (Azure Artifact Signing). It is
// opt-in: without MYCELLIOS_WINDOWS_SIGNING=azure the build stays the unsigned
// manual preview, byte-for-byte configured as before. Once enabled, every
// identity value is required and nothing falls back to an unsigned package.

const text = (env, key) => {
  const value = env[key]?.trim();
  if (!value || value.length > 256 || /[\r\n\0]/.test(value)) throw Error(`Missing or invalid ${key}`);
  return value;
};

export function windowsSigningConfiguration(env = process.env) {
  const mode = env.MYCELLIOS_WINDOWS_SIGNING?.trim() || 'unsigned-preview';
  const idle = env.MYCELLIOS_WINDOWS_IDLE_UPDATES?.trim() || 'false';
  if (!['true','false'].includes(idle) || (idle === 'true' && mode !== 'azure'))
    throw Error('Idle updates require a qualified Windows publisher release');
  if (mode === 'unsigned-preview') return { mode, publisher: null, build: { forceCodeSigning: false, win: { signExecutable: false } } };
  if (mode !== 'azure') throw Error('Invalid Windows signing mode');
  const publisher = text(env, 'MYCELLIOS_WINDOWS_PUBLISHER');
  const endpoint = text(env, 'MYCELLIOS_WINDOWS_AZURE_ENDPOINT');
  if (!/^https:\/\/[a-z0-9]+\.codesigning\.azure\.net\/?$/.test(endpoint)) throw Error('Invalid Azure signing endpoint');
  const account = text(env, 'MYCELLIOS_WINDOWS_AZURE_ACCOUNT');
  const profile = text(env, 'MYCELLIOS_WINDOWS_AZURE_PROFILE');
  if (!/^[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]$/.test(account) || account.includes('--') || !/^[a-zA-Z0-9._-]{1,100}$/.test(profile))
    throw Error('Invalid Azure signing account or profile');
  return { mode, publisher, idleUpdates: idle === 'true', build: { forceCodeSigning: true, win: {
    // These two copies are already signed in beforePack and pinned by their final hashes.
    signExts: ['!agent-desktop-win32-x64.exe','!voice-node.exe'], signExecutable: true, azureSignOptions: {
    publisherName: publisher, endpoint, codeSigningAccountName: account, certificateProfileName: profile,
    fileDigest: 'SHA256', timestampRfc3161: 'http://timestamp.acs.microsoft.com', timestampDigest: 'SHA256',
  } } } };
}

/** Only the installed inventory, including NSIS's generated uninstaller, can qualify. */
export function assertWindowsSignatureReceipt(receipt, installerHash, expectedPublisher, version) {
  if (receipt?.schema !== 'mycellios-windows-signature/2' || receipt.mode !== 'authenticode' ||
      !expectedPublisher || receipt.publisher !== expectedPublisher || !Array.isArray(receipt.files) ||
      !/^\d+\.\d+\.\d+$/.test(version ?? '')) throw Error('Missing Windows signature receipt');
  const required = new Map([
    [`Mycellios-Desktop-${version}-windows-x64-pilot.exe`,'installer'],
    ['Mycellios Desktop.exe','application'], ['Uninstall Mycellios Desktop.exe','uninstaller'],
    ['resources/app-control/agent-desktop-win32-x64.exe','helper'],
    ['resources/app.asar.unpacked/dist/voice-node.exe','helper'],
  ]);
  const seen = new Set();
  const subject = receipt.files[0]?.subject;
  for (const file of receipt.files) {
    if (typeof file?.path !== 'string' || !/\.exe$/i.test(file.path) || /[\\:\x00-\x1f]/.test(file.path) ||
        file.path.split('/').some(p => !p || p === '.' || p === '..') || seen.has(file.path.toLowerCase()) ||
        file.role !== (required.get(file.path) ?? 'helper') || !/^[a-f0-9]{64}$/.test(file.sha256 ?? '') ||
        (file.role === 'installer' && file.sha256 !== installerHash) || file.status !== 'Valid' ||
        !/^[a-fA-F0-9]{40}$/.test(file.thumbprint ?? '') || typeof file.timestampSubject !== 'string' ||
        !file.timestampSubject.trim() || typeof subject !== 'string' || !subject || file.subject !== subject ||
        file.publisher !== expectedPublisher) throw Error('Untrusted or mismatched Windows executable');
    seen.add(file.path.toLowerCase());
    required.delete(file.path);
  }
  if (required.size) throw Error('Incomplete Windows executable inventory');
}

// CI preflight: validates the configuration without signing anything or printing credentials.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { mode, idleUpdates } = windowsSigningConfiguration();
  console.log(JSON.stringify({ mode, idleUpdates, signed: false }));
}
