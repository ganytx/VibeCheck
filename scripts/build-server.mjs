import fs from 'node:fs/promises';
import path from 'node:path';
import * as esbuild from 'esbuild';

const outFile = path.resolve(process.cwd(), 'dist-server', 'index.cjs');
await fs.mkdir(path.dirname(outFile), { recursive: true });

await esbuild.build({
  entryPoints: [path.resolve(process.cwd(), 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  minify: true,
  keepNames: true,
  outfile: outFile,
  logLevel: 'info',
});

console.log('[build:server] Bundled self-contained backend ->', outFile);
