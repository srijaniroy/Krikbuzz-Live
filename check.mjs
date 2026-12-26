// Contract checker. Usage: node check.mjs http://localhost:3000 [adminEmail adminPassword]
// Needs Node 22+, no packages.
const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const [adminEmail, adminPassword] = process.argv.slice(3);
const M = `${BASE}/api/matches/demo`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name} ${cond ? '' : extra}`); if (!cond) failed++; };

async function call(path, { body, token } = {}) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const fan = async (tag) => {
  const email = `${tag}${Date.now()}${Math.floor(Math.random() * 1e6)}@test.dev`;
  const r = await call(`${BASE}/api/auth/signup`, { body: { email, password: 'secret123', name: tag } });
  return { email, token: r.data.token, user: r.data.user, status: r.status };
};
function socket(since) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?matchId=demo${since === undefined ? '' : `&since=${since}`}`);
  const c = { ws, balls: [], times: new Map() };
  c.open = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws failed')); });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'ball') { c.balls.push(m.seq); c.times.set(m.seq, Date.now()); } };
  return c;
}
const contiguous = (a) => a.every((s, i) => i === 0 || s === a[i - 1] + 1);

const health = await call(`${BASE}/api/health`);
ok(health.data.status === 'ok', 'health');
const a = await fan('Siya');
ok(a.token && a.user?.role === 'fan', 'signup returns token and fan role', a.status);
ok((await call(`${BASE}/api/auth/login`, { body: { email: a.email, password: 'secret123' } })).data.token, 'login');
ok((await call(`${BASE}/api/auth/login`, { body: { email: a.email, password: 'wrong-pass' } })).status === 401, 'wrong password is 401');
ok((await call(`${M}/chat`, { body: { text: 'hi' } })).status === 401, 'chat without token is 401');
ok((await call(`${BASE}/api/matches`)).status === 200, 'list matches');

const clients = Array.from({ length: 50 }, () => socket());
await Promise.all(clients.map((c) => c.open));
await sleep(10000);
const seqs = clients[0].balls;
const common = seqs.slice(0, -1);
ok(seqs.length >= 3, 'at least one ball every 3 seconds', `got ${seqs.length} in 10s`);
ok(clients.every((c) => contiguous(c.balls) && common.every((s) => c.times.has(s))), '50 clients get every ball in order');
const spread = Math.max(0, ...common.map((s) => { const t = clients.map((c) => c.times.get(s)).filter(Boolean); return Math.max(...t) - Math.min(...t); }));
ok(spread < 1000, 'all clients get a ball within 1s of each other', `${spread}ms`);
const last = seqs.at(-1);
clients.forEach((c) => c.ws.close());

await sleep(6000);
const back = socket(last);
await back.open;
await sleep(3500);
ok(back.balls[0] === last + 1 && back.balls.length >= 3 && contiguous(back.balls), 'reconnect replays missed balls in order', `${last} -> ${back.balls}`);
back.ws.close();

const rest = (await call(`${M}/balls?since=${last}`)).data.balls ?? [];
ok(rest.length && rest[0].seq === last + 1 && contiguous(rest.map((b) => b.seq)), 'GET balls?since');
ok(rest.every((b) => b.commentary), 'every ball has commentary');

const latest = (await call(`${M}/balls?since=${last}`)).data.balls.at(-1);
const open = latest.open;
const good = await call(`${M}/predictions`, { token: a.token, body: { innings: open.innings, over: open.over, bucket: '6-10' } });
ok(good.status === 201, 'predict next over', JSON.stringify(good.data));
const dup = await call(`${M}/predictions`, { token: a.token, body: { innings: open.innings, over: open.over, bucket: '0-5' } });
ok(dup.status === 409, 'second prediction for same over is 409', dup.status);
const locked = await call(`${M}/predictions`, { token: a.token, body: { innings: latest.innings, over: latest.over, bucket: '0-5' } });
ok(locked.status === 409, 'started over is locked', locked.status);
ok((await call(`${M}/predictions`, { token: a.token, body: { innings: 1, over: 1, bucket: '99' } })).status === 400, 'bad bucket is 400');
ok(Array.isArray((await call(`${M}/leaderboard`)).data.leaderboard), 'leaderboard');

const chatter = await fan('Kabir');
const statuses = [];
for (let i = 0; i < 6; i++) statuses.push((await call(`${M}/chat`, { token: chatter.token, body: { text: `nice shot ${i}` } })).status);
ok(statuses.slice(0, 5).every((s) => s === 201) && statuses[5] === 429, 'rate limit 5 per 10s', statuses.join());
const rude = await fan('Reyansh');
ok((await call(`${M}/chat`, { token: rude.token, body: { text: 'you are a fucking idiot' } })).status === 422, 'abuse is 422');

const top = await call(`${M}/ask`, { token: a.token, body: { question: 'Who is the top scorer?' } });
ok(typeof top.data.answer === 'string' && top.data.answer.length > 5, 'ask answers');
console.log('      ->', top.data.answer);
const no = await call(`${M}/ask`, { token: a.token, body: { question: 'How many runs did Kohli score in 2016?' } });
ok(/can't answer/i.test(no.data.answer ?? ''), 'ask refuses unknown data', no.data.answer);

ok((await call(`${M}/simulate`, { token: a.token, body: { balls: 1 } })).status === 403, 'simulate is 403 for fans');
if (adminEmail) {
  const admin = await call(`${BASE}/api/auth/login`, { body: { email: adminEmail, password: adminPassword } });
  ok((await call(`${M}/simulate`, { token: admin.data.token, body: { balls: 1 } })).status === 200, 'simulate works for admin');
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL CHECKS PASSED');
process.exit(failed ? 1 : 0);
