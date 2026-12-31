import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { resolve } from 'node:path';

/** Authoring tool bundle → studio/. It is NOT part of the wallpaper/ folder. */
export default defineConfig({
  root: __dirname,
  base: './',
  publicDir: false,
  plugins: [preact()],
  build: {
    outDir: 'studio',
    emptyOutDir: true,
    target: ['chrome100'],
    cssCodeSplit: false,
    sourcemap: false,
    minify: 'esbuild',
    // Shared modules include the 12 wallpaper locale packs; expected size.
    chunkSizeWarningLimit: 700,
    assetsInlineLimit: 0,
    reportCompressedSize: false,
    rollupOptions: {
      input: resolve(__dirname, 'src/studio/main.tsx'),
      output: {
        format: 'iife',
        name: 'CLTOrbitalStudio',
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
