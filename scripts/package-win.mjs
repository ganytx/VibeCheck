import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));

const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
const frontendDist = path.join(ROOT, 'dist');
const backendBundle = path.join(ROOT, 'dist-server', 'index.cjs');
const pythonAst = path.join(ROOT, 'server', 'analyzers', 'python_ast.py');
const electronSrc = path.join(ROOT, 'electron');

for (const required of [
  path.join(electronDist, 'electron.exe'),
  path.join(frontendDist, 'index.html'),
  backendBundle,
  pythonAst,
]) {
  await fs.access(required);
}

const outDir = path.join(ROOT, 'release', 'VibeCheck-win32-x64');
await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(path.dirname(outDir), { recursive: true });

console.log('[package:win] Copying Electron runtime...');
await fs.cp(electronDist, outDir, { recursive: true });

// Rename electron.exe -> VibeCheck.exe
const srcExe = path.join(outDir, 'electron.exe');
const dstExe = path.join(outDir, 'VibeCheck.exe');
await fs.rename(srcExe, dstExe);

// Remove default_app.asar so Electron boots straight into resources/app
const resourcesDir = path.join(outDir, 'resources');
await fs.rm(path.join(resourcesDir, 'default_app.asar'), { force: true });

// Place Electron main/preload + minimal package.json into resources/app
const appDir = path.join(resourcesDir, 'app');
await fs.mkdir(appDir, { recursive: true });
await fs.cp(electronSrc, path.join(appDir, 'electron'), { recursive: true });
await fs.writeFile(
  path.join(appDir, 'package.json'),
  JSON.stringify(
    {
      name: pkg.name,
      productName: 'VibeCheck',
      version: pkg.version,
      main: 'electron/main.cjs',
    },
    null,
    2
  ),
  'utf8'
);

// Copy frontend static bundle, self-contained backend bundle, and python_ast.py
await fs.cp(frontendDist, path.join(resourcesDir, 'dist'), { recursive: true });
await fs.mkdir(path.join(resourcesDir, 'dist-server'), { recursive: true });
await fs.cp(backendBundle, path.join(resourcesDir, 'dist-server', 'index.cjs'));
await fs.mkdir(path.join(resourcesDir, 'server', 'analyzers'), { recursive: true });
await fs.cp(pythonAst, path.join(resourcesDir, 'server', 'analyzers', 'python_ast.py'));

const exeStat = await fs.stat(dstExe);
console.log(
  `[package:win] Done -> ${dstExe} (${(exeStat.size / 1024 / 1024).toFixed(1)} MB)`
);
