import { defineConfig } from 'vite';
import { resolve } from 'path';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { build as esbuild } from 'esbuild';

const WORKER_MAP = {
  'editor.worker.js': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js',
  'json.worker.js': 'node_modules/monaco-editor/esm/vs/language/json/json.worker.js',
  'css.worker.js': 'node_modules/monaco-editor/esm/vs/language/css/css.worker.js',
  'html.worker.js': 'node_modules/monaco-editor/esm/vs/language/html/html.worker.js',
  'ts.worker.js': 'node_modules/monaco-editor/esm/vs/language/typescript/ts.worker.js'
};

function fastMonacoPlugin() {
  const rootDir = import.meta.dirname;
  const cacheDir = resolve(rootDir, 'node_modules/.vite/monaco-fast');
  const monacoScriptCache = resolve(cacheDir, 'monaco.v2.iife.js');
  const monacoCssCache = resolve(cacheDir, 'monaco.v2.iife.css');
  const VIRTUAL_ID = '\0virtual:monaco-global';

  return {
    name: 'fast-monaco',
    enforce: 'pre',
    async buildStart() {
      mkdirSync(cacheDir, { recursive: true });
      const jobs = [];

      for (const [outName, relPath] of Object.entries(WORKER_MAP)) {
        const outFile = resolve(cacheDir, outName);
        if (!existsSync(outFile)) {
          jobs.push(
            esbuild({
              entryPoints: [resolve(rootDir, relPath)],
              bundle: true,
              format: 'iife',
              minify: true,
              target: 'es2022',
              outfile: outFile,
              logLevel: 'silent'
            })
          );
        }
      }

      if (!existsSync(monacoScriptCache) || !existsSync(monacoCssCache)) {
        jobs.push(
          esbuild({
            entryPoints: [resolve(rootDir, 'node_modules/monaco-editor/esm/vs/editor/editor.main.js')],
            bundle: true,
            format: 'iife',
            globalName: 'monaco',
            minify: true,
            target: 'es2022',
            outfile: monacoScriptCache,
            loader: { '.ttf': 'dataurl' },
            define: { 'import.meta.url': '"/"' },
            logLevel: 'silent'
          })
        );
      }

      if (jobs.length) await Promise.all(jobs);
    },
    resolveId(source) {
      if (source === 'monaco-editor') {
        return VIRTUAL_ID;
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_ID) {
        return `
          const m = window.monaco;
          export const editor = m.editor;
          export const languages = m.languages;
          export const Range = m.Range;
          export const Position = m.Position;
          export const Selection = m.Selection;
          export const KeyMod = m.KeyMod;
          export const KeyCode = m.KeyCode;
          export const Uri = m.Uri;
          export const MarkerSeverity = m.MarkerSeverity;
          export default m;
        `;
      }
      return null;
    },
    closeBundle() {
      const distDir = resolve(rootDir, 'dist');
      const distAssets = resolve(distDir, 'assets');
      const distWorkers = resolve(distAssets, 'workers');
      mkdirSync(distWorkers, { recursive: true });

      copyFileSync(monacoScriptCache, resolve(distAssets, 'monaco.v2.iife.js'));
      if (existsSync(monacoCssCache)) {
        copyFileSync(monacoCssCache, resolve(distAssets, 'monaco.v2.iife.css'));
      }
      for (const outName of Object.keys(WORKER_MAP)) {
        copyFileSync(resolve(cacheDir, outName), resolve(distWorkers, outName));
      }

      const htmlPath = resolve(distDir, 'editor.html');
      if (existsSync(htmlPath)) {
        let html = readFileSync(htmlPath, 'utf8');
        if (!html.includes('monaco.v2.iife.css')) {
          html = html.replace(
            '</head>',
            '  <link rel="stylesheet" href="./assets/monaco.v2.iife.css">\n</head>'
          );
        }
        if (!html.includes('monaco.v2.iife.js')) {
          html = html.replace(
            /(<script\b[^>]*type="module"[^>]*>)/i,
            '<script src="./assets/monaco.v2.iife.js"></script>\n  $1'
          );
        }
        writeFileSync(htmlPath, html);
      }
    }
  };
}

export default defineConfig({
  root: resolve(import.meta.dirname, 'src'),
  publicDir: false,
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    minify: true,
    rollupOptions: {
      input: {
        editor: resolve(import.meta.dirname, 'src/editor.html'),
        background: resolve(import.meta.dirname, 'src/background.js')
      },
      output: {
        entryFileNames: (chunk) =>
          (chunk.name === 'background' ? '[name].js' : 'assets/[name]-[hash].js'),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]'
      }
    }
  },
  plugins: [
    fastMonacoPlugin(),
    {
      name: 'copy-manifest',
      closeBundle() {
        copyFileSync(
          resolve(import.meta.dirname, 'src/manifest.json'),
          resolve(import.meta.dirname, 'dist/manifest.json')
        );
        copyFileSync(
          resolve(import.meta.dirname, 'src/theme-preload.js'),
          resolve(import.meta.dirname, 'dist/theme-preload.js')
        );
        if (existsSync(resolve(import.meta.dirname, 'src/icons'))) {
          cpSync(
            resolve(import.meta.dirname, 'src/icons'),
            resolve(import.meta.dirname, 'dist/icons'),
            { recursive: true }
          );
        }
      }
    }
  ]
});
