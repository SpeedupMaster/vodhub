import { defineConfig } from 'tsup';

export default defineConfig({
  // decrypt-backup：恢复加密的异地备份，只依赖 node 内置模块，可以单独拷到别的机器上用
  entry: { main: 'src/main.ts', 'decrypt-backup': 'src/cli/decrypt-backup.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // 共享包打进产物；其余依赖保持外部（PGlite 需要在运行时读取它自带的 wasm 文件）
  noExternal: ['@vodhub/shared'],
});
