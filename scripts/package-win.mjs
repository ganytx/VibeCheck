import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version || '0.1.0';

const frontendDist = path.join(ROOT, 'dist');
const backendBundle = path.join(ROOT, 'dist-server', 'index.cjs');
const pythonAst = path.join(ROOT, 'server', 'analyzers', 'python_ast.py');
const csprojPath = path.join(ROOT, 'desktop-win', 'VibeCheck.csproj');
const desktopOut = path.join(ROOT, 'desktop-win', 'bin', 'Release', 'net48');

for (const required of [path.join(frontendDist, 'index.html'), backendBundle, pythonAst, csprojPath]) {
  await fs.access(required);
}

console.log('[package:win] Building native WebView2 desktop shell...');
execFileSync(
  'dotnet',
  ['build', csprojPath, '-c', 'Release', '-o', desktopOut, '--nologo'],
  { stdio: 'inherit' }
);

const exeCheck = path.join(desktopOut, 'VibeCheck.exe');
await fs.access(exeCheck);

async function assembleVariant(variantDir, includeNodeRuntime) {
  await fs.rm(variantDir, { recursive: true, force: true });
  await fs.mkdir(variantDir, { recursive: true });

  // Copy native WebView2 host executable + required DLLs (skip debug symbols & XML docs)
  const entries = await fs.readdir(desktopOut, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name.endsWith('.pdb') || ent.name.endsWith('.xml')) continue;
    const src = path.join(desktopOut, ent.name);
    const dst = path.join(variantDir, ent.name);
    await fs.cp(src, dst, { recursive: true });
  }

  // Drop non-Windows runtimes from WebView2 SDK output if present
  const runtimesDir = path.join(variantDir, 'runtimes');
  try {
    const rtEntries = await fs.readdir(runtimesDir, { withFileTypes: true });
    for (const rt of rtEntries) {
      if (rt.name !== 'win-x64') {
        await fs.rm(path.join(runtimesDir, rt.name), { recursive: true, force: true });
      }
    }
  } catch {
    // no runtimes subfolder
  }

  // Copy frontend static bundle, minified backend bundle, and python_ast.py
  const resourcesDir = path.join(variantDir, 'resources');
  await fs.cp(frontendDist, path.join(resourcesDir, 'dist'), { recursive: true });
  await fs.mkdir(path.join(resourcesDir, 'dist-server'), { recursive: true });
  await fs.cp(backendBundle, path.join(resourcesDir, 'dist-server', 'index.cjs'));
  await fs.mkdir(path.join(resourcesDir, 'server', 'analyzers'), { recursive: true });
  await fs.cp(pythonAst, path.join(resourcesDir, 'server', 'analyzers', 'python_ast.py'));

  if (includeNodeRuntime) {
    const runtimeDir = path.join(variantDir, 'runtime');
    await fs.mkdir(runtimeDir, { recursive: true });
    await fs.cp(process.execPath, path.join(runtimeDir, 'node.exe'));
  }
}

function createZip(srcDir, zipPath) {
  const srcPattern = path.join(srcDir, '*').replace(/'/g, "''");
  const safeZip = zipPath.replace(/'/g, "''");
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `if (Test-Path '${safeZip}') { Remove-Item -Force '${safeZip}' }; Compress-Archive -Path '${srcPattern}' -DestinationPath '${safeZip}' -CompressionLevel Optimal`,
    ],
    { stdio: 'inherit' }
  );
}

const releaseDir = path.join(ROOT, 'release');
await fs.mkdir(releaseDir, { recursive: true });

// 1. Ultra-lightweight lite variant (uses system Node.js 18+)
const liteDir = path.join(releaseDir, 'VibeCheck-win64-lite');
const liteZip = path.join(releaseDir, `VibeCheck-v${version}-win64-lite.zip`);
console.log('[package:win] Assembling lite package (requires system Node.js 18+)...');
await assembleVariant(liteDir, false);
createZip(liteDir, liteZip);

// 2. Zero-prerequisite standalone variant (bundles node.exe)
const standaloneDir = path.join(releaseDir, 'VibeCheck-win64-standalone');
const standaloneZip = path.join(releaseDir, `VibeCheck-v${version}-win64-standalone.zip`);
console.log('[package:win] Assembling standalone package (bundled node.exe)...');
await assembleVariant(standaloneDir, true);
createZip(standaloneDir, standaloneZip);

const liteStat = await fs.stat(liteZip);
const standaloneStat = await fs.stat(standaloneZip);
console.log(
  `[package:win] Done!\n  - Lite:       ${liteZip} (${(liteStat.size / 1024 / 1024).toFixed(2)} MB)\n  - Standalone: ${standaloneZip} (${(standaloneStat.size / 1024 / 1024).toFixed(2)} MB)`
);
