// Build an unsigned, per-user Windows x64 installer without installing it locally.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const { name, version, description, main, type, license } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run npm run package:windows');

function runNpm(args, cwd) {
  execFileSync(process.execPath, [npm, ...args], { cwd, stdio: 'inherit' });
}

runNpm(['run', 'build'], root);

const stage = mkdtempSync(path.join(tmpdir(), 'pokeauto-windows-'));
const output = path.join(root, 'release', 'windows');
try {
  cpSync(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true });
  mkdirSync(path.join(stage, 'dist-electron'));
  for (const file of ['main.cjs', 'preload.cjs']) {
    cpSync(path.join(root, 'dist-electron', file), path.join(stage, 'dist-electron', file));
  }
  cpSync(path.join(root, 'LICENSE'), path.join(stage, 'PokeAuto-LICENSE.txt'));
  cpSync(path.join(root, 'src/assets/fonts/LICENSE.txt'), path.join(stage, 'FONT-LICENSES.txt'));

  const build = {
    appId: 'io.antx.pokeauto',
    productName: 'PokeAuto',
    electronVersion,
    npmRebuild: false,
    directories: { output },
    files: ['dist/**/*', 'dist-electron/*.cjs', 'package.json'],
    extraResources: ['PokeAuto-LICENSE.txt', 'FONT-LICENSES.txt'],
    win: { target: ['nsis'], signAndEditExecutable: false },
    nsis: {
      artifactName: 'PokeAuto-Setup-${version}-Windows-${arch}.${ext}',
      perMachine: false,
    },
  };
  writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
    name, version, description, main, type, license, author: 'PokeAuto', build,
  }, null, 2));
  runNpm(['exec', '--yes', '--package', 'electron-builder@26.18.0', '--',
    'electron-builder', '--win', 'nsis', '--x64', '--publish', 'never'], stage);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
