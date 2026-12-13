import {createRequire} from 'node:module';
import {cp, mkdir, open, readdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const binary = /\.(?:node|exe|dll|so(?:\.\d+)*|dylib|wasm)$/i;
const unixExecutableHeaders=new Set(['7f454c46','feedface','feedfacf','cefaedfe','cffaedfe','cafebabe','bebafeca','cafebabf','bfbafeca']);

async function nativeFile(root,file) {
  if(binary.test(file))return true;
  // Prisma's schema-engine and other Unix tools have no executable extension.
  // Inspect their format, not execute permission (JS CLIs also have that bit).
  if(path.posix.extname(file)!=='')return false;
  const handle=await open(path.join(root,file),'r');
  try{
    const header=Buffer.alloc(4),{bytesRead}=await handle.read(header,0,4,0);
    return bytesRead===4&&unixExecutableHeaders.has(header.toString('hex'));
  }finally{await handle.close();}
}

async function filesIn(root) {
  const files = [];
  async function walk(relative) {
    for (const entry of await readdir(path.join(root, relative), {withFileTypes:true})) {
      const name = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw Error('Compact resources require a relocated tree without links: '+name);
      if (entry.isDirectory()) await walk(name);
      else if (entry.isFile()) files.push(name.split(path.sep).join('/'));
    }
  }
  await walk(''); return files.sort();
}

function packageRoot(file) {
  const parts = file.split('/'), i = parts.lastIndexOf('node_modules');
  if (i < 0 || !parts[i+1]) throw Error('Native resource is outside a package: '+file);
  return parts.slice(0, i + (parts[i+1].startsWith('@') ? 3 : 2)).join('/');
}

export async function compactPlan(source) {
  // Test/build tools that production dependencies declare (better-auth -> vitest ->
  // vite/rolldown/esbuild, @sentry/node -> bundler plugins -> oxc) are never loaded
  // by the server; leave them out entirely, including their native binaries.
  const files = (await filesIn(source)).filter(file => !developmentTool.test(file));
  const nativeFiles=[];
  for(const file of files)if(await nativeFile(source,file))nativeFiles.push(file);
  const nativeRoots = [...new Set(nativeFiles.map(packageRoot))]
    .sort((a,b)=>a.length-b.length)
    .filter((p,i,all)=>!all.slice(0,i).some(parent=>p.startsWith(parent+'/')));
  const external = file => file==='package.json' || file==='prisma.config.mjs' ||
    file.startsWith('prisma/') || nativeRoots.some(p=>file===p || file.startsWith(p+'/'));
  // Third-party source maps only improve stack traces and are about a quarter of the
  // server's bytes. Keep our own bundle's map for diagnostics; nothing loads the rest.
  // Node never runs TypeScript inside node_modules, so dependency type declarations
  // and .ts sources are dead weight too (typescript itself reads its lib .d.ts files).
  const omitted = file => !external(file) && (dependencySourceMap.test(file) || dependencyTypeScript(file));
  const packed = files.filter(f=>!external(f) && !omitted(f));
  return {files,nativeRoots,packed,external,omitted};
}
const dependencySourceMap = /(^|\/)node_modules\/.+\.map$/;
const developmentTool = /(^|\/)node_modules\/(?:vitest|@vitest\/[^/]+|vite|rolldown|@rolldown\/[^/]+|esbuild|@esbuild\/[^/]+|@sentry\/bundler-plugins|oxc-parser|@oxc-parser\/[^/]+)\//;
function dependencyTypeScript(file) {
  if (!/\.[cm]?ts$/.test(file)) return false;
  const parts = file.split('/'), i = parts.lastIndexOf('node_modules');
  if (i < 0 || !parts[i+1]) return false;
  const name = parts[i+1].startsWith('@') ? parts.slice(i+1, i+3).join('/') : parts[i+1];
  return !name.startsWith('@mycellios/') && name !== 'typescript';
}

export async function compactServer(source, target) {
  await mkdir(target, {recursive:true});
  const {files,nativeRoots,packed,external,omitted}=await compactPlan(source);
  const archive = path.join(target, 'runtime.asar');
  await asar.createPackageFromFiles(source, archive, packed.map(f=>path.join(source,f)));
  for (const file of files.filter(external)) {
    const destination = path.join(target,file);
    await mkdir(path.dirname(destination),{recursive:true});
    await cp(path.join(source,file), destination);
  }
  await cp(fileURLToPath(new URL('./compact-resource-preload.cjs',import.meta.url)),path.join(target,'compact-resource-preload.cjs'));
  await cp(fileURLToPath(new URL('./compact-server-entry.cjs',import.meta.url)),path.join(target,'compact-server-entry.cjs'));
  // Check byte-for-byte preservation, including native modules and licenses.
  const digest = createHash('sha256');
  for (const file of files) {
    if (omitted(file)) continue;
    const input = await readFile(path.join(source,file));
    const output = external(file) ? await readFile(path.join(target,file)) : asar.extractFile(archive,path.normalize(file));
    if (!input.equals(output)) throw Error('Compact resource differs: '+file);
    digest.update(file+'\n').update(createHash('sha256').update(input).digest());
  }
  const receipt = {schema:'mycellios-compact-resources/1',sourceFiles:files.length,
    packedFiles:packed.length,omittedSourceMaps:files.filter(file=>omitted(file)&&dependencySourceMap.test(file)).length,
    omittedTypeScript:files.filter(file=>omitted(file)&&dependencyTypeScript(file)).length,
    physicalFiles:files.filter(external).length+4,nativeRoots,
    preservedTreeSha256:digest.digest('hex')};
  await writeFile(path.join(target,'compact-resources.json'),JSON.stringify(receipt,null,2));
  return receipt;
}

export async function compactDirectory(source, destination) {
  await mkdir(path.dirname(destination),{recursive:true});
  await asar.createPackage(source,destination);
}

export async function verifyCompactServer(root) {
  const receipt=JSON.parse(await readFile(path.join(root,'compact-resources.json'),'utf8'));
  const files=await filesIn(root);
  if(receipt.schema!=='mycellios-compact-resources/1' || files.length!==receipt.physicalFiles ||
      files.length>3000 || files.includes('dist/desktop-local-entry.js'))
    throw Error(`Packaged compact server contains a duplicate or unexpected loose tree (expected ${receipt.physicalFiles}, found ${files.length})`);
  return receipt;
}

export async function stageCompactResources(desktopRoot, development, output, { parallel = false } = {}) {
  const destination=path.join(output,'compact-resources');
  const server=path.join(destination,'local-server');
  const source = path.join(destination,'development-source.asar');
  const npm = path.join(destination,'development-npm.asar');
  const archiveDevelopment = async () => {
    // Electron copies the source directory inside the archive, not the archive file itself.
    const files = await filesIn(development.source);
    await asar.createPackageFromFiles(path.dirname(development.source),source,files.map(f=>path.join(development.source,f)));
    await compactDirectory(development.npm,npm);
  };
  const stageServer = compactServer(path.join(desktopRoot,'local-server'),server).then(receipt => {
    if (receipt.physicalFiles > 3000) throw Error('Local server exceeds the compact physical-file budget');
    return receipt;
  });
  const developmentArchives = parallel ? archiveDevelopment() : stageServer.then(archiveDevelopment);
  const [receipt] = await Promise.all([stageServer, developmentArchives]);
  return {server,source,npm,receipt};
}
