/**
 * 本地演示用的模拟苹果 CMS 资源站（虚构片名，视频流指向公开测试流）。
 *   源A: http://127.0.0.1:8790/a/api.php/provide/vod   播放地址是插了广告的 m3u8，用来演示去广告
 *   源B: http://127.0.0.1:8790/b/api.php/provide/vod   播放地址故意失效，演示自动切换
 */
import { createServer } from 'node:http';
import { adPlaylist, cmsHandler } from '../test/fixtures/cms.ts';

const PORT = Number(process.env.MOCK_CMS_PORT ?? 8790);
const base = `http://127.0.0.1:${PORT}`;
const handlers = { a: cmsHandler('a', { hlsBaseUrl: base }), b: cmsHandler('b', { brokenBaseUrl: base }) };

createServer((req, res) => {
  const url = new URL(req.url ?? '/', base);
  const [, which, ...rest] = url.pathname.split('/');
  res.setHeader('access-control-allow-origin', '*');
  if (which === 'broken') {
    res.writeHead(404).end('gone');
    return;
  }
  if (which === 'hls') {
    res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
    res.end(adPlaylist());
    return;
  }
  const handler = handlers[which as keyof typeof handlers];
  if (!handler || rest.join('/') !== 'api.php/provide/vod') {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(handler(url)));
}).listen(PORT, '127.0.0.1', () => {
  console.log(
    `模拟资源站已启动：\n  源A ${base}/a/api.php/provide/vod（播放地址插了广告，演示去广告）\n  源B ${base}/b/api.php/provide/vod（播放地址失效，演示自动切换）`,
  );
});
