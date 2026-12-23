import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const shared = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  charset: 'utf8',
  legalComments: 'inline',
  define: { __VERSION__: JSON.stringify(version) },
  // yaml is CommonJS and calls require() for node built-ins.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
  },
};

await build({ ...shared, target: 'node20', entryPoints: ['src/main.ts'], outfile: 'dist/cli.js',
  banner: { js: `#!/usr/bin/env node\n${shared.banner.js}` } });
await build({ ...shared, target: 'node24', entryPoints: ['action/main.ts'], outfile: 'action/dist/index.mjs' });
