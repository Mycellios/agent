import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { windowsSigningConfiguration, assertWindowsSignatureReceipt } from './windows-signing.mjs';

const azure = {MYCELLIOS_WINDOWS_SIGNING: 'azure', MYCELLIOS_WINDOWS_PUBLISHER: 'Verified publisher fixture',
  MYCELLIOS_WINDOWS_AZURE_ENDPOINT: 'https://weu.codesigning.azure.net/', MYCELLIOS_WINDOWS_AZURE_ACCOUNT: 'fixture-signing',
  MYCELLIOS_WINDOWS_AZURE_PROFILE: 'public-trust'};

test('without an explicit opt-in the unsigned preview configuration is unchanged', () => {
  for (const env of [{}, {MYCELLIOS_WINDOWS_SIGNING: ''}, {MYCELLIOS_WINDOWS_SIGNING: 'unsigned-preview'}, {CSC_LINK: 'ignored', AZURE_CLIENT_ID: 'ignored'}])
    assert.deepEqual(windowsSigningConfiguration(env), {mode: 'unsigned-preview', publisher: null, build: {forceCodeSigning: false, win: {signExecutable: false}}});
  for (const mode of ['automatic', 'true', 'certificate-store']) assert.throws(() => windowsSigningConfiguration({MYCELLIOS_WINDOWS_SIGNING: mode}));
});

test('an enabled publisher release forces Azure signing with explicit identity and SHA256 timestamping', () => {
  const c = windowsSigningConfiguration(azure);
  assert.equal(c.build.forceCodeSigning, true);
  assert.equal(c.build.win.signExecutable, true);
  assert.equal(c.build.win.azureSignOptions.publisherName, azure.MYCELLIOS_WINDOWS_PUBLISHER);
  assert.equal(c.build.win.azureSignOptions.fileDigest, 'SHA256');
  assert.equal(c.build.win.azureSignOptions.timestampDigest, 'SHA256');
  for (const key of Object.keys(azure).filter(k => k !== 'MYCELLIOS_WINDOWS_SIGNING'))
    assert.throws(() => windowsSigningConfiguration({...azure, [key]: ''}), new RegExp(key));
  for (const endpoint of ['http://weu.codesigning.azure.net', 'https://attacker.test', 'https://weu.codesigning.azure.net@attacker.test/', 'https://weu.codesigning.azure.net/path'])
    assert.throws(() => windowsSigningConfiguration({...azure, MYCELLIOS_WINDOWS_AZURE_ENDPOINT: endpoint}));
});

test('receipts reject substituted, wrong-publisher, unsigned and untimestamped releases', () => {
  const sha = 'b'.repeat(64), publisher = azure.MYCELLIOS_WINDOWS_PUBLISHER;
  const receipt = {schema: 'mycellios-windows-signature/1', mode: 'authenticode', publisher,
    files: ['installer', 'application'].map(role => ({role, sha256: sha, status: 'Valid', publisher, thumbprint: 'c'.repeat(40), timestampSubject: 'Trusted TSA fixture'}))};
  assert.doesNotThrow(() => assertWindowsSignatureReceipt(receipt, sha, publisher));
  assert.throws(() => assertWindowsSignatureReceipt(receipt, 'd'.repeat(64), publisher));
  assert.throws(() => assertWindowsSignatureReceipt(receipt, sha, 'Another publisher'));
  assert.throws(() => assertWindowsSignatureReceipt(receipt, sha, undefined));
  for (const patch of [{status: 'NotSigned'}, {publisher: 'Another publisher'}, {timestampSubject: null}, {thumbprint: ''}]) {
    const bad = structuredClone(receipt); Object.assign(bad.files[0], patch);
    assert.throws(() => assertWindowsSignatureReceipt(bad, sha, publisher));
  }
  assert.throws(() => assertWindowsSignatureReceipt({...receipt, files: receipt.files.slice(0, 1)}, sha, publisher));
  assert.throws(() => assertWindowsSignatureReceipt({...receipt, mode: 'unsigned-preview'}, sha, publisher));
});

test('the release workflow keeps signing opt-in and never prints credentials', () => {
  const root = new URL('../../../../../', import.meta.url);
  // The standalone checkout verifies the same pinned workflow as inert data.
  const directory = existsSync(new URL('engine-inputs.json', root)) ? 'scripts/engine-inputs' : '.github/workflows';
  const workflow = readFileSync(new URL(directory + '/desktop-windows-release.yml', root), 'utf8');
  assert.match(workflow, /vars\.WINDOWS_SIGNING_ENABLED == 'true' && 'azure' \|\| ''/);
  assert.match(workflow, /vars\.WINDOWS_SIGNING_ENABLED == 'true' && 'windows-signing' \|\| ''/);
  assert.match(workflow, /azure\/login@[0-9a-f]{40}/);
  assert.match(workflow, /codesigning\.azure\.net --output none/);
  assert.match(workflow, /az account clear/);
  assert.doesNotMatch(workflow, /secrets\.WINDOWS_SIGNING/);
});
