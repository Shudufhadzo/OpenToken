import { createServer } from 'node:http';
import { buildUi } from './build.mjs';
import { createService, dispatch } from '../src/service.mjs';

export async function startPreview(port = 0, service = createService()) {
  const html = await buildUi();
  const server = createServer(async (req, res) => {
    const address = `127.0.0.1:${server.address().port}`;
    const fail = (code, error) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error }));
    try {
      if (req.headers.host !== address) return fail(403, 'Use the local OpenToken address.');
      if (req.method === 'GET' && req.url.split('?')[0] === '/') {
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' }).end(html);
      }
      if (req.method !== 'POST' || !/^\/api\/(snapshot|review|configure)$/.test(req.url)) return fail(404, 'OpenToken route not found.');
      if (req.headers.origin !== `http://${address}` || !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return fail(403, 'Use the OpenToken dashboard to submit this request.');
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 128_000) return fail(413, 'Request is too large.');
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const result = await dispatch(service, req.url.slice(5), input);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result));
    } catch (error) { fail(400, error.message); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}`, server };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/scripts/dev.mjs')) {
  const { url } = await startPreview(Number(process.env.OPENTOKEN_PORT || 4317));
  console.log(`OpenToken: ${url}`);
}
