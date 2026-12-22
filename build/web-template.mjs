import {readFile} from 'node:fs/promises';
import {resolveBuildOptions} from './build-config.mjs';

const root = new URL('../analyzer/webui/', import.meta.url);
const inclusion = /<!-- include ((?:pages\/[a-z_]+\/page|settings\/[a-z_]+)\.html) -->/g;

export async function readWebTemplate(options) {
  const includeMascot = options?.includeMascot ?? (await resolveBuildOptions()).includeMascot;
  let shell = await readFile(new URL('resources/index.html', root), 'utf8');
  if (!includeMascot) {
    shell = shell
      .replace(/^\s*<!-- include settings\/mascot\.html -->\r?\n?/m, '')
      .replace(/^\s*<aside id="mascotStage"[^>]*><\/aside>\r?\n?/m, '');
  }
  const paths = [...shell.matchAll(inclusion)].map(match => match[1]);
  const expected = includeMascot ? 21 : 20;
  if (new Set(paths).size !== expected || paths.length !== expected) {
    throw new Error(`Expected thirteen analysis pages and ${includeMascot ? 'eight' : 'seven'} settings panels`);
  }
  const fragments = new Map(await Promise.all(paths.map(async path =>
    [path, (await readFile(new URL(path, root), 'utf8')).replace(/\r?\n$/, '')])));
  return shell.replace(inclusion, (_, path) => fragments.get(path));
}

export async function readWebStyle() {
  const colors = JSON.parse(await readFile(new URL('../../ui/theme-colors.json', root), 'utf8'));
  const themes = ['light', 'dark'].map((theme, index) => {
    const selector = index ? ':root[data-theme="dark"]' : ':root';
    const declarations = Object.entries(colors).map(([name, pair]) => name + ': ' + pair[index]);
    return selector + '{color-scheme:' + theme + ';' + declarations.join(';') + '}';
  });
  return themes.join('\n') + '\n@layer analyzer {\n' + await readFile(new URL('resources/style.css', root), 'utf8') + '\n}';
}
