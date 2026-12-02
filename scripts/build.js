// Bundles main, preload and the renderer with esbuild.
const esbuild = require('esbuild');
const path = require('path');
const core = require('@neriftafu/app-core/build');
const root = path.join(__dirname, '..');
const version = 'v' + require('../package.json').version;
const common = { ...core.esbuildOptions, bundle: true, sourcemap: true, logLevel: 'warning', define: { __APP_VERSION__: JSON.stringify(version) } };
core.copyCss(root);
const node = { ...common, platform: 'node', target: 'node22', external: ['electron'] };
Promise.all([
  esbuild.build({ ...node, entryPoints: [path.join(root, 'src/main/main.ts')], outfile: path.join(root, 'dist/main/main.js') }),
  esbuild.build({ ...node, entryPoints: [path.join(root, 'src/preload.ts')], outfile: path.join(root, 'dist/preload.js') }),
  esbuild.build({ ...common, entryPoints: { app: path.join(root, 'src/ui/app.ts') }, outdir: path.join(root, 'dist/ui'), platform: 'browser', format: 'iife', target: 'chrome120' }),
  // The browser copy of the app: its link to the show PC, loaded before the app's own code.
  esbuild.build({ ...common, entryPoints: { bridge: path.join(root, 'src/web/bridge.ts') }, outdir: path.join(root, 'dist/web'), platform: 'browser', format: 'iife', target: 'es2020' }),
]).then(() => console.log('built', version), () => process.exit(1));
