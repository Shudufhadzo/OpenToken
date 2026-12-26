import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { icon, logo } from './tray-brand.mjs';
import { insightFixture, seedFixture } from '../test/fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = join(root, 'dist', 'tray-assets');
const installer = process.argv.includes('--installer');
const verify = process.argv.includes('--verify');
await mkdir(assets, { recursive: true });
// Never bundle arbitrary files from an earlier publish or the user's installation.
const release = installer ? await mkdtemp(join(root, 'dist', 'payload-')) : join(root, 'dist', 'tray');
async function writeAsset(path, bytes) {
  const previous = await readFile(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!previous?.equals(bytes)) await writeFile(path, bytes);
}
const collector = await build({
  entryPoints: [join(root, 'src/tray-bridge.mjs')], bundle: true, platform: 'node', target: 'node22', format: 'esm', write: false,
});
await Promise.all([
  writeAsset(join(assets, 'OpenToken.ico'), icon()),
  writeAsset(join(assets, 'OpenToken.png'), logo()),
  writeAsset(join(assets, 'collector.mjs'), collector.outputFiles[0].contents),
]);

execFileSync('dotnet', ['publish', 'tray/OpenToken.csproj', '-c', 'Release', '-r', 'win-x64',
  '--self-contained', 'true', '--no-restore', '-o', release, '--nologo',
  ...(installer ? ['-p:DebugType=None', '-p:DebugSymbols=false'] : [])], { cwd: root, stdio: 'inherit' });

async function verifyApp(directory, receipt) {
  execFileSync(process.execPath, ['--test', 'test/core.test.mjs', 'test/analytics.test.mjs', 'test/activity.test.mjs'], { cwd: root, stdio: 'inherit' });
  const fixture = await mkdtemp(join(tmpdir(), 'opentoken-native-'));
  try {
    const service = await seedFixture(fixture);
    const sample = await service.dashboard();
    await writeFile(join(fixture, 'snapshot.json'), JSON.stringify(sample));
    await writeFile(join(fixture, 'insights.json'), JSON.stringify(insightFixture()));
    await service.configure({ repositories: [] });
    await rm(receipt, { force: true });
    const env = installer ? { ...process.env, OPENTOKEN_HOME: fixture, CODEX_HOME: join(fixture, 'empty') } : process.env;
    execFileSync(join(directory, 'OpenToken.exe'), ['--verify', receipt, fixture],
      { cwd: directory, env, timeout: 360_000, windowsHide: true, stdio: 'inherit' });
    const result = JSON.parse(await readFile(receipt, 'utf8'));
    if (!result.passed) throw new Error(result.error);
    console.log(JSON.stringify(result));
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

if (installer) {
  const { buildInstaller } = await import('./windows-installer.mjs');
  await buildInstaller(root, release, verify ? verifyApp : null);
} else if (verify) {
  await verifyApp(release, join(root, 'dist', 'opentoken-tray.json'));
}
