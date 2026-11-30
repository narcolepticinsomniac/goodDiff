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
  const monacoEntryCache = resolve(cacheDir, 'monaco.v2.esm.js');
  const monacoCssCache = resolve(cacheDir, 'monaco.v2.esm.css');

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
              target: 'es2022',
              outfile: outFile,
              logLevel: 'silent'
            })
          );
        }
      }

      if (!existsSync(monacoEntryCache) || !existsSync(monacoCssCache)) {
        jobs.push(
          esbuild({
            entryPoints: [resolve(rootDir, 'node_modules/monaco-editor/esm/vs/editor/editor.main.js')],
            bundle: true,
            format: 'esm',
            target: 'es2022',
            outfile: monacoEntryCache,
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
        return { id: './monaco.v2.esm.js', external: true };
      }
      return null;
    },
    closeBundle() {
      const distDir = resolve(rootDir, 'dist');
      const distAssets = resolve(distDir, 'assets');
      const distWorkers = resolve(distAssets, 'workers');
      mkdirSync(distWorkers, { recursive: true });

      copyFileSync(monacoEntryCache, resolve(distAssets, 'monaco.v2.esm.js'));
      if (existsSync(monacoCssCache)) {
        copyFileSync(monacoCssCache, resolve(distAssets, 'monaco.v2.esm.css'));
      }
      for (const outName of Object.keys(WORKER_MAP)) {
        copyFileSync(resolve(cacheDir, outName), resolve(distWorkers, outName));
      }

      // Inject Monaco's stylesheet into dist/editor.html before editor.css
      const htmlPath = resolve(distDir, 'editor.html');
      if (existsSync(htmlPath)) {
        let html = readFileSync(htmlPath, 'utf8');
        if (!html.includes('monaco.v2.esm.css')) {
          html = html.replace(
            '</head>',
            '  <link rel="stylesheet" href="./assets/monaco.v2.esm.css">\n</head>'
          );
          writeFileSync(htmlPath, html);
        }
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
    minify: false,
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
        // 2. Copy your icons folder into dist/icons
        cpSync(
          resolve(import.meta.dirname, 'src/icons'),
          resolve(import.meta.dirname, 'dist/icons'),
          { recursive: true }
        );
      }
    }
  ]
});
