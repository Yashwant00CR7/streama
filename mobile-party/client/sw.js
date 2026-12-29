// Turns the video player's normal byte-range requests into reads from the other phone.
// The player sees an ordinary seekable file, so any format this phone can play works.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('message', () => {}); // keep-alive pings from the page

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith('/movie/')) return;
  event.respondWith(answer(event));
});

async function answer(event) {
  const client = await self.clients.get(event.clientId);
  if (!client) return new Response('No player', { status: 410 });
  const range = /^bytes=(\d+)-(\d*)$/.exec(event.request.headers.get('range') ?? 'bytes=0-');
  if (!range) return new Response(null, { status: 416 });
  const { port1, port2 } = new MessageChannel();
  const reply = new Promise((resolve) => { port1.onmessage = ({ data }) => resolve(data); });
  client.postMessage({
    t: 'read',
    movie: new URL(event.request.url).pathname.split('/')[2],
    start: Number(range[1]),
    end: range[2] ? Number(range[2]) : undefined,
  }, [port2]);
  const { bytes, start, end, size, type, error } = await reply;
  port1.close();
  if (error) return new Response(error, { status: 503 });
  return new Response(bytes, {
    status: 206,
    headers: {
      'content-type': type,
      'content-length': String(end - start + 1),
      'content-range': `bytes ${start}-${end}/${size}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    },
  });
}
