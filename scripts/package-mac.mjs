// Builds PokeAuto.app and installs it in /Applications.
// Usage: npm run package:mac            (build + package + install)
//        npm run package:mac -- --no-install
import { execSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { packager } from '@electron/packager';

const root = path.resolve(import.meta.dirname, '..');
const install = !process.argv.includes('--no-install');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;

execSync('npm run build', { cwd: root, stdio: 'inherit' });

// Only the bundles ship: main/preload are self-contained (esbuild bundles ws), the renderer is static.
const keep = new Set(['', '/package.json', '/dist', '/dist-electron']);
const ignore = (p) => {
  if (keep.has(p)) return false;
  return !(p.startsWith('/dist/') || (p.startsWith('/dist-electron/') && !p.endsWith('.map')));
};

const [appDir] = await packager({
  dir: root,
  out: path.join(root, 'release'),
  overwrite: true,
  // Bundle and window name. app.getName() keeps reading package.json "name" ("pokeauto"),
  // so userData and the "pokeauto Safe Storage" keychain item stay the same as in dev.
  name: 'PokeAuto',
  executableName: 'PokeAuto',
  appBundleId: 'io.antx.pokeauto',
  appVersion: pkg.version,
  appCategoryType: 'public.app-category.games',
  icon: path.join(root, 'build/icon.icns'),
  electronVersion,
  platform: 'darwin',
  arch: process.arch,
  asar: true,
  prune: false,
  ignore,
});

const built = path.join(appDir, 'PokeAuto.app');
console.log(`\nPacote: ${built}`);
if (install) {
  const target = '/Applications/PokeAuto.app';
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  cpSync(built, target, { recursive: true, verbatimSymlinks: true });
  console.log(`Instalado em ${target}`);
}
