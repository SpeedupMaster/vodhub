import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // 共享包打进产物；其余依赖保持外部（PGlite 需要在运行时读取它自带的 wasm 文件）
  noExternal: ['@vodhub/shared'],
});
