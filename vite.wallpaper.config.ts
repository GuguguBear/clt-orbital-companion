import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';

/**
 * Builds the Wallpaper Engine runtime into `wallpaper/` as classic, offline assets:
 *   wallpaper/index.html + assets/app.js + assets/app.css + assets/fonts/*.woff2
 * IIFE output (not ES modules) avoids any file:// CORS surprises in CEF.
 */
export default defineConfig({
  root: __dirname,
  base: './',
  publicDir: false,
  plugins: [preact()],
  build: {
    outDir: 'wallpaper',
    emptyOutDir: true,
    target: ['chrome100'],
    cssCodeSplit: false,
    sourcemap: false,
    minify: 'esbuild',
    // A single offline IIFE bundles all 12 locale packs; ~600 kB is expected.
    chunkSizeWarningLimit: 700,
    assetsInlineLimit: 0,
    reportCompressedSize: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/runtime/main.tsx'),
      output: {
        format: 'iife',
        name: 'CLTOrbitalHud',
        inlineDynamicImports: true,
        entryFileNames: 'assets/app.js',
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] ?? assetInfo.name ?? 'asset';
          if (name.endsWith('.css')) return 'assets/app.css';
          if (/\.(png|jpe?g|webp|gif|svg)$/i.test(name)) return 'assets/[name][extname]';
          return 'assets/fonts/[name][extname]';
        },
      },
    },
  },
});
