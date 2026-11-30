import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite';

/** 构建完成后自动把 dist/sw.js 中的缓存 VERSION 替换为本次产物的哈希版本，避免旧资源滞留 */
function swVersionPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'vodhub-sw-version',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle(_options, bundle) {
      const swPath = resolve(outDir, 'sw.js');
      if (!existsSync(swPath)) return;
      const hash = createHash('sha256')
        .update(Object.keys(bundle).sort().join('\n'))
        .digest('hex')
        .slice(0, 12);
      const src = readFileSync(swPath, 'utf8');
      const next = src.replace(/const VERSION = ['"][^'"]+['"];/, `const VERSION = 'vodhub-${hash}';`);
      if (next !== src) writeFileSync(swPath, next, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [vue(), swVersionPlugin()],
  server: {
    port: 5173,
    // 字符串简写会默认 changeOrigin: true，把 Host 改成 127.0.0.1:8787，
    // 和浏览器的 Origin（localhost:5173）对不上，后端 CSRF 守卫会拒掉所有写请求
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules') && id.includes('hls.js')) return 'hls';
        },
      },
    },
  },
});
