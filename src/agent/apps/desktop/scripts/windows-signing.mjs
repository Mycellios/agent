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
  if (mode === 'unsigned-preview') return { mode, publisher: null, build: { forceCodeSigning: false, win: { signExecutable: false } } };
  if (mode !== 'azure') throw Error('Invalid Windows signing mode');
  const publisher = text(env, 'MYCELLIOS_WINDOWS_PUBLISHER');
  const endpoint = text(env, 'MYCELLIOS_WINDOWS_AZURE_ENDPOINT');
  if (!/^https:\/\/[a-z0-9]+\.codesigning\.azure\.net\/?$/.test(endpoint)) throw Error('Invalid Azure signing endpoint');
  const account = text(env, 'MYCELLIOS_WINDOWS_AZURE_ACCOUNT');
  const profile = text(env, 'MYCELLIOS_WINDOWS_AZURE_PROFILE');
  if (!/^[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]$/.test(account) || account.includes('--') || !/^[a-zA-Z0-9._-]{1,100}$/.test(profile))
    throw Error('Invalid Azure signing account or profile');
  return { mode, publisher, build: { forceCodeSigning: true, win: { signExecutable: true, azureSignOptions: {
    publisherName: publisher, endpoint, codeSigningAccountName: account, certificateProfileName: profile,
    fileDigest: 'SHA256', timestampRfc3161: 'http://timestamp.acs.microsoft.com', timestampDigest: 'SHA256',
  } } } };
}

/** A signed release must carry a receipt for these exact installer bytes, timestamped, from the expected publisher. */
export function assertWindowsSignatureReceipt(receipt, installerHash, expectedPublisher) {
  if (receipt?.schema !== 'mycellios-windows-signature/1' || receipt.mode !== 'authenticode' || !Array.isArray(receipt.files))
    throw Error('Missing Windows signature receipt');
  const installer = receipt.files.find(file => file.role === 'installer');
  if (!installer || installer.sha256 !== installerHash) throw Error('Signature receipt belongs to another installer');
  if (!expectedPublisher || receipt.publisher !== expectedPublisher ||
      !receipt.files.some(file => file.role === 'application') || receipt.files.some(file =>
        file.status !== 'Valid' || !/^[a-fA-F0-9]{40}$/.test(file.thumbprint ?? '') || !file.timestampSubject ||
        (['application', 'installer'].includes(file.role) && file.publisher !== expectedPublisher)))
    throw Error('Untrusted, untimestamped or wrong-publisher Windows release');
}

// CI preflight: validates the configuration without signing anything or printing credentials.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { mode, publisher } = windowsSigningConfiguration();
  console.log(JSON.stringify({ mode, publisher, signed: false }));
}
