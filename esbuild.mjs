import * as fs from 'node:fs';
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

// A release build starts from an empty dist/, so that no source maps of a development build end up in the package.
if (production) {
  fs.rmSync('dist', { recursive: true, force: true });
}

/** Reports build results in a format the VS Code problem matcher understands. */
const problemMatcherPlugin = {
  name: 'problem-matcher',
  setup(build) {
    build.onStart(() => console.log('[watch] build started'));
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      console.log('[watch] build finished');
    });
  },
};

const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  logLevel: 'silent',
  plugins: [problemMatcherPlugin],
};

const contexts = await Promise.all([
  // Extension host
  esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outfile: 'dist/extension.js',
    external: ['vscode'],
  }),
  // Webviews: one script and one stylesheet per view, in dist/webview
  esbuild.context({
    ...common,
    entryPoints: [
      { in: 'src/webview/commit/main.ts', out: 'commit' },
      { in: 'src/webview/commit/commit.css', out: 'commit' },
      { in: 'src/webview/selectionHistory/main.ts', out: 'selectionHistory' },
      { in: 'src/webview/selectionHistory/selectionHistory.css', out: 'selectionHistory' },
      { in: 'src/webview/log/main.ts', out: 'log' },
      { in: 'src/webview/log/log.css', out: 'log' },
      { in: 'src/webview/push/main.ts', out: 'push' },
      { in: 'src/webview/push/push.css', out: 'push' },
    ],
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    outdir: 'dist/webview',
    loader: { '.ttf': 'file' },
    assetNames: '[name]',
  }),
]);

if (watch) {
  await Promise.all(contexts.map((context) => context.watch()));
} else {
  const results = await Promise.all(contexts.map((context) => context.rebuild()));
  await Promise.all(contexts.map((context) => context.dispose()));
  if (results.some((result) => result.errors.length > 0)) {
    process.exitCode = 1;
  }
}
