import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import assert from 'node:assert/strict';

// Official win-x64 ZIP and executable digests from Node's v24.24.0 SHASUMS256.txt.
const runtime = 'node-v24.24.0-win-x64';
const zipHash = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc';
const exeHash = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const run = (file, argv) => execFileSync(file, argv, { windowsHide: true, stdio: 'inherit', timeout: 240000 });

async function addRuntime(dist, payload) {
  const archive = join(dist, runtime + '.zip');
  if (!existsSync(archive)) {
    const response = await fetch('https://nodejs.org/dist/v24.24.0/' + basename(archive));
    if (!response.ok) throw new Error('Node.js download failed: ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(sha256(bytes), zipHash, 'Unexpected Node.js download');
    await writeFile(archive, bytes, { flag: 'wx' });
  }
  assert.equal(sha256(await readFile(archive)), zipHash, 'Unexpected cached Node.js archive');
  const extract = name => execFileSync('tar.exe', ['-xOf', archive, runtime + '/' + name],
    { windowsHide: true, maxBuffer: 128 * 1024 * 1024 });
  const exe = extract('node.exe');
  assert.equal(sha256(exe), exeHash, 'Unexpected node.exe');
  await writeFile(join(payload, 'node.exe'), exe);
  await writeFile(join(payload, 'Node-LICENSE.txt'), extract('LICENSE'));
}

async function addNotices(root, payload) {
  await copyFile(join(root, 'LICENSE'), join(payload, 'LICENSE.txt'));
  const caches = Object.keys((await json(join(root, 'tray/obj/project.assets.json'))).packageFolders);
  const deps = await json(join(payload, 'OpenToken.deps.json'));
  for (const library of Object.keys(deps.libraries)) {
    const name = library.replace(/^runtimepack\./, '').toLowerCase();
    const folder = caches.map(cache => join(cache, name)).find(existsSync);
    if (!folder) continue;
    const notices = (await readdir(folder)).filter(file => /(?:license|notice).*\.txt$/i.test(file));
    if (!notices.length) continue;
    const output = join(payload, 'Notices', name);
    await mkdir(output, { recursive: true });
    for (const file of notices) await copyFile(join(folder, file), join(output, file));
  }
}

async function verifySetup(setup, payload, verify, signer) {
  // Use a unique directory. Install twice to exercise upgrades without changing
  // the user's real shortcuts, uninstall entry, preferences or running instance.
  const folder = await mkdtemp(join(dirname(setup), 'verify-'));
  const app = join(folder, 'OpenToken');
  const args = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS'];
  const install = () => run(setup, [...args, '/VERIFYINSTALL=1', '/DIR=' + app]);
  const uninstaller = join(app, 'unins000.exe');
  try {
    install();
    assert(existsSync(uninstaller), 'Expected the isolated uninstaller');
    install();
    const files = await readdir(payload, { recursive: true, withFileTypes: true });
    let count = 0;
    for (const entry of files) {
      if (!entry.isFile()) continue;
      const file = join(entry.parentPath, entry.name);
      const installed = join(app, relative(payload, file));
      assert.equal(sha256(await readFile(installed)), sha256(await readFile(file)), entry.name);
      count++;
    }
    console.log('Verified fresh install, upgrade and ' + count + ' files.');
    await verify(app, join(folder, 'verified.json'));
  } finally {
    if (existsSync(uninstaller)) {
      signer?.verify(uninstaller);
      run(uninstaller, args);
    }
  }
  assert(!existsSync(join(app, 'OpenToken.exe')), 'Uninstall failed');
  console.log('Verified uninstall.');
}

export async function buildInstaller(root, payload, verify, signer) {
  const dist = join(root, 'dist');
  const { version } = await json(join(root, 'package.json'));
  const compiler = process.env.ISCC || [
    join(homedir(), 'AppData/Local/Programs/Inno Setup 6/ISCC.exe'),
    join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Inno Setup 6/ISCC.exe'),
  ].find(existsSync) || 'ISCC.exe';
  const deps = await json(join(payload, 'OpenToken.deps.json'));
  assert(Object.hasOwn(deps.libraries, 'OpenToken/' + version), 'Release version mismatch');
  await addRuntime(dist, payload);
  await addNotices(root, payload);
  for (const name of ['collector.mjs', 'OpenToken.exe', 'OpenToken.pri', 'MainWindow.xbf', 'node.exe']) {
    assert(existsSync(join(payload, name)), 'Missing ' + name);
  }
  // Never mistake an unsigned development build for a signed release of the same version.
  const output = signer ? await mkdtemp(join(dist, 'setup-')) : dist;
  const compiled = join(output, 'OpenToken-Setup-' + version + '-x64.exe');
  run(compiler, ['/Q', '/O' + output, '/DVersion=' + version, '/DPayload=' + payload,
    ...(signer?.compilerArgs ?? []),
    join(root, 'packaging/windows/OpenToken.iss')]);
  signer?.verify(compiled);
  if (verify) await verifySetup(compiled, payload, verify, signer);
  const setup = signer?.testOnly ? join(dist, 'test-signed', 'OpenToken-Local-Test-' + version + '-x64.exe')
    : signer ? join(dist, 'signed', basename(compiled)) : compiled;
  if (signer) {
    await mkdir(dirname(setup), { recursive: true });
    await rename(compiled, setup);
    console.log((signer.testOnly ? 'Test signature only, untrusted on Windows: ' : 'Verified publisher signature and timestamp on ') + setup);
  }
  const digest = sha256(await readFile(setup)) + '  ' + basename(setup) + '\n';
  await writeFile(setup + '.sha256', digest);
  console.log(digest.trim());
}
