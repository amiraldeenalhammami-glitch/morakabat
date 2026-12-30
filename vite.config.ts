import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';
import {transform, browserslistToTargets} from 'lightningcss';
import browserslist from 'browserslist';

/**
 * Build-only CSS compatibility plugin for older browsers (Windows 7 / Chrome 109).
 * - Converts modern Tailwind v4 oklch() colors to automatic #hex / rgb fallbacks
 *   (preserving modern color spaces where supported).
 * - Injects `100vh` directly before `100dvh` / `100svh` declarations.
 * Does not touch dev server or alter modern browser visuals.
 */
function legacyCssFallbacksPlugin(): Plugin {
  const targets = browserslistToTargets(
    browserslist('chrome >= 107, safari >= 15, firefox >= 100')
  );

  const ensureViewportFallbacks = (css: string): string => {
    return css.replace(
      /(?<!100vh;)(min-height|height)\s*:\s*100(dvh|svh)\b/g,
      '$1:100vh;$1:100$2'
    );
  };

  return {
    name: 'legacy-css-fallbacks',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === 'asset' && item.fileName.endsWith('.css')) {
          const rawCss =
            typeof item.source === 'string'
              ? item.source
              : Buffer.from(item.source).toString('utf8');

          const result = transform({
            filename: item.fileName,
            code: Buffer.from(rawCss),
            minify: true,
            targets,
          });

          const processed = ensureViewportFallbacks(Buffer.from(result.code).toString('utf8'));
          item.source = processed;
        }
      }
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');

  return {
    plugins: [
      react(),
      tailwindcss(),
      legacyCssFallbacksPlugin(),
    ],
    build: {
      target: ['es2018', 'chrome109'],
      cssTarget: ['chrome107', 'safari15'],
    },
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
