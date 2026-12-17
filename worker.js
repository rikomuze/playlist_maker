// tracks for you 用の中継サーバー（Cloudflare Workers に貼り付けて使う）
// iPhone のブラウザから Apple の検索 API を直接呼ぶと失敗することがあるため、
// サーバー側で代わりに取りに行き、結果を1時間キャッシュして返す。

// このサイト以外からは使えないようにする（自分のサイトのURLに合わせて変える）
const ALLOWED = ['https://rikomuze.github.io'];

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (origin && !ALLOWED.includes(origin)) return new Response('forbidden', { status: 403, headers: cors });

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/+/, '');
    if (!['search', 'lookup'].includes(path)) return new Response('not found', { status: 404, headers: cors });
    url.searchParams.delete('callback');
    const target = 'https://itunes.apple.com/' + path + '?' + url.searchParams.toString();

    const cache = caches.default;
    const key = new Request(target);
    let res = await cache.match(key);
    if (!res) {
      const r = await fetch(target, { headers: { 'Accept': 'application/json' } });
      if (!r.ok) return new Response('upstream ' + r.status, { status: 502, headers: cors });
      res = new Response(await r.text(), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      });
      ctx.waitUntil(cache.put(key, res.clone()));
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
