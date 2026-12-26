import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { q, migrate } from './db.js';
import { aiConfigured, aiModels } from './llm.js';
import { createHub } from './hub.js';
import { createSimulator } from './sim.js';
import { startCommentary } from './commentary.js';
import { isAbusive } from './moderation.js';
import { ask } from './ask.js';
import { BUCKETS, TEAMS, inningsStats, openOver, scoreSnapshot } from './cricket.js';
import { publicKey, validSubscription, saveSubscription, deleteSubscription, notifyWicket } from './push.js';

const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) throw new Error('Set JWT_SECRET (16+ characters)');
const MAX_OVERS = Number(process.env.DEMO_OVERS || 10);
const MATCH = 'demo';

await migrate();
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) { // the only way to become admin
  await q(`INSERT INTO users (email, name, pass_hash, role) VALUES ($1,'Admin',$2,'admin')
           ON CONFLICT (email) DO UPDATE SET role='admin', pass_hash=$2`,
    [process.env.ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(process.env.ADMIN_PASSWORD, 10)]);
}

if (process.env.FAN_EMAIL && process.env.FAN_PASSWORD) { // demo fan for testers
  await q(`INSERT INTO users (email, name, pass_hash) VALUES ($1,'Demo Fan',$2) ON CONFLICT (email) DO NOTHING`,
    [process.env.FAN_EMAIL.toLowerCase(), await bcrypt.hash(process.env.FAN_PASSWORD, 10)]);
}

const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
const server = http.createServer(app);

const loadBalls = async (id, since) => (await q('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq', [id, since])).map((r) => r.data);
const hub = await createHub({ server, loadBalls, matchIds: [MATCH] });
const leaderboard = (id) => q(`SELECT u.id, u.name, COALESCE(SUM(p.points),0)::int AS points, COUNT(p.points)::int AS played
  FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=$1 GROUP BY u.id, u.name ORDER BY points DESC, u.name LIMIT 20`, [id]);
const sim = createSimulator({ hub, matchId: MATCH, maxOvers: MAX_OVERS, keepCycles: 20, onWicket: notifyWicket, leaderboard });

const current = () => { const all = hub.balls(MATCH); const cycle = all.at(-1)?.cycle ?? 1; return { cycle, balls: all.filter((b) => b.cycle === cycle) }; };
const bad = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
const session = (user) => ({ token: jwt.sign({ id: user.id, name: user.name, role: user.role }, SECRET, { expiresIn: '7d' }), user: { id: user.id, email: user.email, name: user.name, role: user.role } });
const auth = (req, res, next) => {
  try { req.user = jwt.verify((req.headers.authorization || '').replace(/^Bearer /, ''), SECRET, { algorithms: ['HS256'] }); next(); }
  catch { bad(res, 401, 'Please log in'); }
};
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : bad(res, 403, 'Admins only'));

// Sliding window limiter. Uses Redis when there are several instances.
const hits = new Map();
async function allowed(key, max, windowMs) {
  const now = Date.now();
  if (hub.redis) {
    const k = `rl:${key}`;
    const res = await hub.redis.multi().zremrangebyscore(k, 0, now - windowMs).zadd(k, now, `${now}-${Math.random()}`).zcard(k).pexpire(k, windowMs).exec();
    return res[2][1] <= max;
  }
  const list = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
  if (list.length >= max) { hits.set(key, list); return false; }
  hits.set(key, [...list, now]);
  return true;
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', ai: { configured: aiConfigured, models: aiModels } }));

app.post('/api/auth/signup', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const name = String(req.body?.name ?? '').trim();
  if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 6 || password.length > 72 || !name || name.length > 40) return bad(res, 400, 'Need a valid email, a password of 6+ characters and a name');
  if (await isAbusive(name)) return bad(res, 422, 'Please choose another name');
  const [user] = await q('INSERT INTO users (email, name, pass_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING *', [email, name, await bcrypt.hash(password, 10)]);
  if (!user) return bad(res, 409, 'Email already registered');
  res.status(201).json(session(user));
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!(await allowed(`login:${email}`, 10, 60_000))) return bad(res, 429, 'Too many attempts, wait a minute');
  const [user] = await q('SELECT * FROM users WHERE email=$1', [email]);
  if (!user || !(await bcrypt.compare(String(req.body?.password ?? ''), user.pass_hash))) return bad(res, 401, 'Wrong email or password');
  res.json(session(user));
});

app.get('/api/matches', (_req, res) => {
  const { balls } = current();
  res.json({ matches: [{ id: MATCH, teams: TEAMS.map((t) => t.name), overs: MAX_OVERS, status: 'live', lastSeq: hub.balls(MATCH).at(-1)?.seq ?? 0, score: scoreSnapshot(balls, MAX_OVERS) }] });
});

app.param('id', (req, res, next, id) => (id === MATCH ? next() : bad(res, 404, 'No such match')));

app.get('/api/matches/:id/balls', async (req, res) => res.json({ balls: await loadBalls(MATCH, Math.max(0, parseInt(req.query.since, 10) || 0)) }));

app.get('/api/matches/:id/scorecard', (_req, res) => {
  const { balls } = current();
  const innings = [1, 2].map((n) => ({ innings: n, team: TEAMS[n - 1].name, ...inningsStats(balls.filter((b) => b.innings === n)) }));
  res.json({ score: scoreSnapshot(balls, MAX_OVERS), innings });
});

app.post('/api/matches/:id/predictions', auth, async (req, res) => {
  const { innings, over, bucket } = req.body ?? {};
  if (!Number.isInteger(innings) || !Number.isInteger(over) || !BUCKETS.includes(bucket)) return bad(res, 400, 'Send innings, over (numbers) and bucket 0-5, 6-10 or 11+');
  const { cycle, balls } = current();
  const open = openOver(balls, MAX_OVERS, cycle);
  if (innings !== open.innings || over !== open.over) return bad(res, 409, 'That over is locked or not open yet', { open });
  const rows = await q(`INSERT INTO predictions (match_id, cycle, innings, over_no, user_id, bucket) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT DO NOTHING RETURNING innings, over_no AS over, bucket`, [MATCH, open.cycle, innings, over, req.user.id, bucket]);
  if (!rows.length) return bad(res, 409, 'You already predicted this over');
  res.status(201).json({ prediction: rows[0] });
});

app.get('/api/matches/:id/leaderboard', async (_req, res) => res.json({ leaderboard: await leaderboard(MATCH) }));

app.get('/api/matches/:id/chat', async (_req, res) => {
  const rows = await q('SELECT id, name, text FROM chat WHERE match_id=$1 ORDER BY id DESC LIMIT 50', [MATCH]);
  res.json({ messages: rows.reverse() });
});

app.post('/api/matches/:id/chat', auth, async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  if (!text || text.length > 300) return bad(res, 400, 'Message must be 1 to 300 characters');
  if (!(await allowed(`chat:${req.user.id}`, 5, 10_000))) return bad(res, 429, 'Slow down: 5 messages per 10 seconds');
  if (await isAbusive(text)) return bad(res, 422, 'Message blocked by moderation');
  const [msg] = await q('INSERT INTO chat (match_id, user_id, name, text) VALUES ($1,$2,$3,$4) RETURNING id, name, text', [MATCH, req.user.id, req.user.name, text]);
  hub.publish(MATCH, { type: 'chat', ...msg });
  res.status(201).json({ message: msg });
});

app.post('/api/matches/:id/ask', auth, async (req, res) => {
  const question = String(req.body?.question ?? '').trim();
  if (!question || question.length > 200) return bad(res, 400, 'Question must be 1 to 200 characters');
  if (!(await allowed(`ask:${req.user.id}`, 10, 60_000))) return bad(res, 429, 'Too many questions, wait a minute');
  res.json(await ask(question, current().balls, MAX_OVERS));
});

app.post('/api/matches/:id/simulate', auth, adminOnly, async (req, res) => {
  if (process.env.RUN_SIMULATOR === 'false') return bad(res, 409, 'This instance does not run the simulator');
  const n = Math.min(30, Math.max(1, parseInt(req.body?.balls, 10) || 1));
  const balls = [];
  for (let i = 0; i < n; i++) balls.push(await sim.produce());
  res.json({ balls });
});

app.get('/api/push/key', (_req, res) => res.json({ key: publicKey }));
app.post('/api/push/subscribe', auth, async (req, res) => {
  if (!validSubscription(req.body)) return bad(res, 400, 'Invalid subscription');
  await saveSubscription(req.body);
  res.status(201).json({ ok: true });
});
app.delete('/api/push/subscribe', auth, async (req, res) => {
  const endpoint = String(req.body?.endpoint ?? '').trim();
  if (!endpoint) return bad(res, 400, 'Subscription endpoint is required');
  await deleteSubscription(endpoint);
  res.json({ ok: true });
});

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return bad(res, 400, 'Invalid JSON');
  console.error(err);
  bad(res, 500, 'Something went wrong');
});

await startCommentary(hub, MATCH);
if (process.env.RUN_SIMULATOR !== 'false') setInterval(() => sim.produce().catch(() => {}), Number(process.env.TICK_MS || 2500));
server.listen(PORT, () => console.log(`Krikbuzz Live on http://localhost:${PORT}`));
