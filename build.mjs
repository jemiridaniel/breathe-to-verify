// Bundles the renderer (browser IIFE) and the preload (sandboxed CJS).
import { build } from 'esbuild';

await build({
  entryPoints: ['src/renderer/main.ts'],
  bundle: true,
  outfile: 'dist/renderer.js',
  platform: 'browser',
  format: 'iife',
  target: 'chrome130',
  sourcemap: true,
  logLevel: 'warning',
});

await build({
  entryPoints: ['src/preload.ts'],
  bundle: true,
  outfile: 'dist/preload.js',
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  logLevel: 'warning',
});

console.log('Built dist/renderer.js and dist/preload.js');
