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
const release = join(root, 'dist', 'tray');

await mkdir(assets, { recursive: true });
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

execFileSync('dotnet', ['publish', 'tray/OpenToken.csproj', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '--no-restore', '-o', release, '--nologo'], { cwd: root, stdio: 'inherit' });

if (process.argv.includes('--verify')) {
  execFileSync(process.execPath, ['--test', 'test/core.test.mjs', 'test/analytics.test.mjs'], { cwd: root, stdio: 'inherit' });
  const receipt = join(root, 'dist', 'opentoken-tray.json');
  const fixture = await mkdtemp(join(tmpdir(), 'opentoken-native-'));
  try {
    const service = await seedFixture(fixture);
    await writeFile(join(fixture, 'snapshot.json'), JSON.stringify(await service.dashboard()));
    await writeFile(join(fixture, 'insights.json'), JSON.stringify(insightFixture()));
    await service.configure({ repositories: [] });
    await rm(receipt, { force: true });
    execFileSync(join(release, 'OpenToken.exe'), ['--verify', receipt, fixture], { cwd: release, timeout: 150_000, windowsHide: true, stdio: 'inherit' });
    const result = JSON.parse(await readFile(receipt, 'utf8'));
    if (!result.passed) throw new Error(result.error);
    console.log(JSON.stringify(result));
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}
