import { build as bundle } from 'esbuild';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, 'dist');
const marketplace = join(dist, 'codex');
const codex = join(marketplace, 'plugins', 'open-token');
const vscode = join(dist, 'vscode');

export async function buildUi({ mcp = true } = {}) {
  const [{ outputFiles }, template, css, dm, outfit] = await Promise.all([
    bundle({ entryPoints: [join(root, 'ui/app.mjs')], bundle: true, write: false, minify: true, format: 'iife', target: 'es2022', define: { __MCP__: JSON.stringify(mcp) } }),
    readFile(join(root, 'ui/index.html'), 'utf8'),
    readFile(join(root, 'ui/style.css'), 'utf8'),
    readFile(join(root, 'node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2')),
    readFile(join(root, 'node_modules/@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2')),
  ]);
  const font = (name, file) => `@font-face{font-family:"${name}";font-style:normal;font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64,${file.toString('base64')}) format("woff2");}`;
  const script = outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  return template
    .replace('<!-- style -->', () => `<style>${font('DM Sans', dm)}${font('Outfit', outfit)}${css}</style>`)
    .replace('<!-- script -->', () => `<script>${script}</script>`);
}

const json = (value) => JSON.stringify(value, null, 2) + '\n';
export async function buildPackages({ vsix = false } = {}) {
  const [html, editorHtml] = await Promise.all([buildUi(), buildUi({ mcp: false })]);
  const fontNotices = await Promise.all(['dm-sans', 'outfit'].map(async (font) => {
    const license = await readFile(join(root, 'node_modules/@fontsource-variable', font, 'LICENSE'), 'utf8');
    return `${font}\n\n${license}`;
  }));
  const config = join(marketplace, '.agents', 'plugins', 'marketplace.json');
  await Promise.all([mkdir(codex, { recursive: true }), mkdir(vscode, { recursive: true }), mkdir(dirname(config), { recursive: true })]);
  await Promise.all([
    writeFile(join(dist, 'dashboard.html'), html),
    writeFile(join(codex, 'dashboard.html'), html),
    writeFile(join(vscode, 'dashboard.html'), editorHtml),
    cp(join(root, 'packaging/codex'), codex, { recursive: true }),
    cp(join(root, 'packaging/vscode'), vscode, { recursive: true }),
    cp(join(root, 'LICENSE'), join(vscode, 'LICENSE')),
    cp(join(root, 'LICENSE'), join(codex, 'LICENSE')),
    writeFile(join(vscode, 'THIRD-PARTY-FONTS.txt'), fontNotices.join('\n\n')),
    writeFile(join(codex, 'THIRD-PARTY-FONTS.txt'), fontNotices.join('\n\n')),
    writeFile(config, json({
      name: 'opentoken-local',
      plugins: [{ name: 'open-token', source: { source: 'local', path: './plugins/open-token' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }],
    })),
    writeFile(join(codex, '.mcp.json'), json({ mcpServers: {
      'open-token': { type: 'stdio', command: process.execPath, args: [join(codex, 'server.cjs')] },
    } })),
    bundle({
      entryPoints: [join(root, 'src/mcp.mjs')], bundle: true, platform: 'node', target: 'node22', format: 'cjs',
      outfile: join(codex, 'server.cjs'),
    }),
    bundle({
      entryPoints: [join(root, 'src/extension.mjs')], bundle: true, platform: 'node', target: 'node20', format: 'cjs',
      external: ['vscode'], outfile: join(vscode, 'extension.cjs'),
    }),
  ]);
  if (vsix) {
    execFileSync(process.execPath, [join(root, 'node_modules/@vscode/vsce/vsce'), 'package', '--no-dependencies', '--out', join(dist, 'open-token-0.7.0.vsix')], { cwd: vscode, stdio: 'inherit' });
  }
  return { dist, codex, marketplace, vscode };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPackages({ vsix: true });
}
