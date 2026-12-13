// Bundles the API for Vercel: our own code and @softlink/shared (TypeScript source) go into one ESM file;
// npm packages stay external and are traced into the function by Vercel.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({
  entryPoints: [path.join(serverRoot, 'src/vercel.ts')],
  outfile: path.join(serverRoot, 'dist/vercel.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  logLevel: 'info',
  plugins: [{
    name: 'externals',
    setup(b) {
      b.onResolve({ filter: /^[^./]/ }, (args) => (args.kind === 'entry-point' || path.isAbsolute(args.path) || args.path.startsWith('@softlink/shared') ? undefined : { path: args.path, external: true }));
    },
  }],
});
