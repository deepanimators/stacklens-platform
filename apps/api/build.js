import { build } from 'esbuild';
import { builtinModules } from 'module';
import { copyFileSync, mkdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

console.log('📦 Building API...');

build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: '../../dist/index.js',
  sourcemap: true,
  minify: process.env.NODE_ENV === 'production',
  target: 'node20',
  plugins: [{
    name: 'external-node-modules',
    setup(build) {
      // Mark all non-relative imports as external, unless they are workspace packages
      // Skip entry points (importer === '') to avoid "cannot be marked as external" error
      build.onResolve({ filter: /^[^./].*/ }, args => {
        if (!args.importer) return null; // Skip entry points
        if (args.path.startsWith('@stacklens/') || args.path.startsWith('@shared')) {
          return null; // Let esbuild bundle these
        }
        return { path: args.path, external: true }; // Mark as external
      });
    },
  }],
}).then(() => {
  console.log('✅ API Build complete.');

  // Copy assets
  const distDir = join(__dirname, '../../dist');
  if (!existsSync(distDir)) {
    mkdirSync(distDir, { recursive: true });
  }

  console.log('📄 Copying assets...');
  
  try {
    // Copy error-map.json
    copyFileSync(
      join(__dirname, 'src/services/error-map.json'),
      join(distDir, 'error-map.json')
    );
    console.log('  - error-map.json copied');

    // Copy version-data.json
    copyFileSync(
      join(__dirname, '../../version-data.json'),
      join(distDir, 'version-data.json')
    );
    console.log('  - version-data.json copied');
  } catch (err) {
    console.error('❌ Failed to copy assets:', err);
    process.exit(1);
  }

  console.log('🚀 Build process finished successfully.');
}).catch((err) => {
  console.error('❌ Build failed:', err);
  process.exit(1);
});
