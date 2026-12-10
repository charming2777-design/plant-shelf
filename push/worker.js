// 내 식물 선반 · 물 주는 날 알림 서버 (Cloudflare Worker)
// 앱이 식물별 다음 물 줄 날짜를 보내 두면, 15분마다 확인해서 정한 시각에 웹 푸시를 보내요.
// 푸시는 내용 없이 보내고, 휴대폰의 서비스 워커가 /msg 로 오늘 알림 문구를 받아 가요(암호화 불필요).
const ORIGIN = 'https://charming2777-design.github.io';
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = async s => b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).slice(0, 32);
const cors = o => ({ 'access-control-allow-origin': o === ORIGIN || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o || '') ? o : ORIGIN, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', 'vary': 'origin' });
const json = (d, o, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', ...cors(o) } });

// 그 사용자 시간대의 오늘 날짜(YYYY-MM-DD)와 지금 몇 분째인지
function local(tz, t = Date.now()) {
  let p;
  try { p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(t); }
  catch { return local('Asia/Seoul', t); }
  const g = k => p.find(x => x.type === k).value;
  return { day: `${g('year')}-${g('month')}-${g('day')}`, min: +g('hour') * 60 + +g('minute') };
}
// 물 줄 날이 됐거나 지난 식물 (물을 주면 앱이 날짜를 새로 보내요)
const dueToday = (s, day) => (s.items || []).filter(i => i.d <= day);
function message(s, day) {
  const due = dueToday(s, day);
  if (!due.length) return { title: '내 식물 선반', body: '오늘은 물 줄 식물이 없어요.', count: 0 };
  const names = due.map(i => i.n), late = due.filter(i => i.d < day).length;
  const anyW = due.some(i => !i.h), anyH = due.some(i => i.h);
  const verb = anyW && anyH ? '물 주기·물 갈기' : anyH ? '물 갈기' : '물 주기';
  return {
    title: `오늘 ${verb}: ${names.length}개`,
    body: (names.length > 4 ? names.slice(0, 4).join(', ') + ` 외 ${names.length - 4}개` : names.join(', ')) + (late ? ` · ${late}개는 날짜가 지났어요` : ''),
    count: names.length,
  };
}

async function vapidJwt(env, aud) {
  // 비밀값은 개인 키 d 만 두고, x·y 는 공개 키(04|x|y)에서 꺼내요
  const raw = Uint8Array.from(atob(env.VAPID_PUBLIC.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(raw.slice(1, 33)), y: b64u(raw.slice(33, 65)), d: env.VAPID_PRIVATE.trim() };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']).catch(e => { throw new Error('VAPID 키를 읽지 못했어요: ' + e.name + ' ' + e.message + ' / ' + raw.length + ' / ' + jwk.d.length); });
  const enc = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const data = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://charming2777-design.github.io/plant-shelf/' });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data));
  return data + '.' + b64u(sig);
}
async function push(env, sub) {
  const ep = sub.endpoint, jwt = await vapidJwt(env, new URL(ep).origin);
  return fetch(ep, { method: 'POST', headers: { TTL: '43200', Urgency: 'high', Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC}`, 'Content-Length': '0' } });
}
// 보내고, 구독이 없어졌으면(404·410) 지워요
async function send(env, key, s) {
  const r = await push(env, s.sub);
  if (r.status === 404 || r.status === 410) { await env.SUBS.delete(key); return 'gone'; }
  return r.ok ? 'ok' : 'err ' + r.status;
}

export default {
  async fetch(req, env) {
    const o = req.headers.get('origin'), url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(o) });
    if (url.pathname === '/key') return json({ key: env.VAPID_PUBLIC }, o);
    if (url.pathname === '/msg' && req.method === 'GET') {
      const s = await env.SUBS.get('s:' + (url.searchParams.get('id') || '').slice(0, 40), 'json');
      if (!s) return json({ title: '내 식물 선반', body: '오늘 물 줄 식물을 확인해 보세요.', count: 0 }, o);
      return json(message(s, local(s.tz).day), o);
    }
    if (req.method !== 'POST') return json({ error: 'not found' }, o, 404);
    if (o && cors(o)['access-control-allow-origin'] !== o) return json({ error: 'origin' }, o, 403);
    const text = await req.text();
    if (text.length > 20000) return json({ error: 'too big' }, o, 413);
    let b; try { b = JSON.parse(text) } catch { return json({ error: 'json' }, o, 400) }
    const ep = b.sub && b.sub.endpoint;
    if (typeof ep !== 'string' || !/^https:\/\//.test(ep)) return json({ error: 'sub' }, o, 400);
    const key = 's:' + await sha(ep);
    if (url.pathname === '/unsub') { await env.SUBS.delete(key); return json({ ok: true }, o); }
    if (url.pathname === '/sub') {
      const old = await env.SUBS.get(key, 'json');
      const time = /^\d\d:\d\d$/.test(b.time) ? b.time : '08:00';
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 300)
        .filter(i => i && /^\d{4}-\d\d-\d\d$/.test(i.d)).map(i => ({ d: i.d, n: String(i.n || '식물').slice(0, 20), h: i.h ? 1 : 0 }));
      const s = { sub: { endpoint: ep, keys: b.sub.keys || {} }, tz: String(b.tz || 'Asia/Seoul').slice(0, 40), time, items, last: old && old.time === time ? old.last : '' };
      await env.SUBS.put(key, JSON.stringify(s));
      return json({ ok: true, id: key.slice(2) }, o);
    }
    if (url.pathname === '/test') {
      const s = await env.SUBS.get(key, 'json');
      if (!s) return json({ error: 'no sub' }, o, 404);
      return json({ result: await send(env, key, s) }, o);
    }
    return json({ error: 'not found' }, o, 404);
  },

  // 15분마다: 정한 시각부터 1시간 안이고, 오늘 아직 안 보냈고, 물 줄 식물이 있으면 보내요
  async scheduled(ev, env, ctx) {
    let cursor;
    do {
      const l = await env.SUBS.list({ prefix: 's:', cursor });
      for (const k of l.keys) {
        const s = await env.SUBS.get(k.name, 'json'); if (!s) continue;
        const { day, min } = local(s.tz), [h, m] = s.time.split(':').map(Number), at = h * 60 + m;
        if (s.last === day || min < at || min >= at + 60) continue;
        if (!dueToday(s, day).length) { s.last = day; await env.SUBS.put(k.name, JSON.stringify(s)); continue; }
        const r = await send(env, k.name, s);
        if (r !== 'gone') { s.last = day; await env.SUBS.put(k.name, JSON.stringify(s)); }
      }
      cursor = l.list_complete ? null : l.cursor;
    } while (cursor);
  },
};
