import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  minify: true,
  splitting: true,
  sourcemap: false,
  // 纯 JS 依赖全部打包并 tree-shake，Docker 运行时无需携带 node_modules；
  // PGlite（含 wasm，供本机开发/测试用）与 sharp（可选原生模块）保持外部
  noExternal: [/^(?!@electric-sql\/pglite(?:\/|$)|sharp(?:\/|$))/],
  external: ['@electric-sql/pglite', '@electric-sql/pglite/*', 'sharp'],
  banner: {
    js: 'import { createRequire as __vodhubCreateRequire } from "node:module"; const require = __vodhubCreateRequire(import.meta.url);',
  },
});
