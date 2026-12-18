// tracks for you（Spotify 版）の中継サーバー。Cloudflare Workers で動かす。
// Spotify の鍵（Client ID / Client Secret）はページに書けないので、ここで預かって Spotify に問い合わせる。
// 鍵は Cloudflare の「変数とシークレット」に SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET として入れる。

const ALLOWED = ['https://rikomuze.github.io'];
const API = 'https://api.spotify.com/v1';

let token = null; // { value, until }

async function getToken(env) {
  if (token && Date.now() < token.until) return token.value;
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) throw new Error('missing_credentials');
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + btoa(env.SPOTIFY_CLIENT_ID + ':' + env.SPOTIFY_CLIENT_SECRET),
    },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('token_' + r.status);
  const d = await r.json();
  token = { value: d.access_token, until: Date.now() + (d.expires_in - 60) * 1000 };
  return token.value;
}

async function sp(env, path) {
  const t = await getToken(env);
  const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + t } });
  if (r.status === 401) { token = null; }
  if (!r.ok) throw new Error('spotify_' + r.status);
  return r.json();
}

const key = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');

// Personal 区分では検索は1回10件まで。ページをずらして何回か取ってまとめる。
async function searchTracks(env, q, pages) {
  const runs = [];
  for (let i = 0; i < pages; i++) {
    runs.push(sp(env, `/search?type=track&market=JP&limit=10&offset=${i * 10}&q=${encodeURIComponent(q)}`)
      .then(d => d.tracks?.items || []).catch(() => []));
  }
  return (await Promise.all(runs)).flat();
}

async function search(env, q) {
  // アーティスト名ぴったりなら、その人の曲を先に並べる
  const [artists, general] = await Promise.all([
    sp(env, `/search?type=artist&market=JP&limit=3&q=${encodeURIComponent(q)}`).then(d => d.artists?.items || []).catch(() => []),
    searchTracks(env, q, 3),
  ]);
  const a = artists.find(x => key(x.name) === key(q));
  let own = [];
  if (a) {
    own = (await searchTracks(env, `artist:"${a.name}"`, 5))
      .filter(t => (t.artists || []).some(x => x.id === a.id));
  }
  return { tracks: [...own, ...general] };
}

async function tracks(env, ids) {
  // まとめて取る（使えなければ1曲ずつ）
  try {
    const d = await sp(env, `/tracks?market=JP&ids=${ids.join(',')}`);
    return { tracks: d.tracks || [] };
  } catch (e) {
    const list = await Promise.all(ids.map(id => sp(env, `/tracks/${id}?market=JP`).catch(() => null)));
    return { tracks: list };
  }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0], Vary: 'Origin' };
    const json = (body, status = 200, cache = 0) => new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', ...(cache ? { 'Cache-Control': `public, max-age=${cache}` } : {}) },
    });
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (origin && !ALLOWED.includes(origin)) return json({ error: 'forbidden' }, 403);

    const url = new URL(request.url);
    try {
      if (url.pathname === '/search') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
        if (!q) return json({ tracks: [] });
        return json(await search(env, q), 200, 600);
      }
      if (url.pathname === '/tracks') {
        const ids = (url.searchParams.get('ids') || '').split(',').filter(x => /^[A-Za-z0-9]{22}$/.test(x)).slice(0, 30);
        if (!ids.length) return json({ tracks: [] });
        return json(await tracks(env, ids), 200, 3600);
      }
      if (url.pathname === '/health') {
        await getToken(env);
        return json({ ok: true });
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  },
};
