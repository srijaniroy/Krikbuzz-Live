// WebSocket fan-out + missed-ball replay + optional Redis pub/sub for more than one instance.
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import Redis from 'ioredis';

export async function createHub({ server, loadBalls, matchIds }) {
  const ME = randomUUID();
  const rooms = new Map(matchIds.map((id) => [id, new Set()]));
  const cache = new Map();
  const summaries = new Map(); // last innings summary per match, for fans who join later
  for (const id of matchIds) cache.set(id, await loadBalls(id, 0));

  const send = (ws, msg) => {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > (ws.limit ?? Infinity)) return ws.terminate(); // slow client: drop it, it will replay
    ws.send(msg);
  };
  const fanOut = (matchId, msg) => { const text = JSON.stringify(msg); for (const ws of rooms.get(matchId) ?? []) send(ws, text); };

  function deliver(matchId, msg) {
    if (msg.type === 'ball') {
      const list = cache.get(matchId);
      if (list.length && msg.seq <= list.at(-1).seq) return; // duplicate
      list.push(msg);
    }
    if (msg.type === 'commentary') {
      const ball = cache.get(matchId).find((b) => b.seq === msg.seq);
      if (ball) { ball.commentary = msg.text; ball.commentarySource = 'ai'; }
    }
    if (msg.type === 'summary') summaries.set(matchId, msg);
    fanOut(matchId, msg);
  }

  let pub = null;
  if (process.env.REDIS_URL) {
    pub = new Redis(process.env.REDIS_URL);
    const sub = new Redis(process.env.REDIS_URL);
    pub.on('error', (e) => console.error('redis', e.message));
    sub.on('error', (e) => console.error('redis', e.message));
    await sub.subscribe('kb');
    let chain = Promise.resolve(); // keeps messages in order
    sub.on('message', (_c, raw) => {
      chain = chain.then(async () => {
        const { from, matchId, msg } = JSON.parse(raw);
        if (from === ME) return;
        if (msg.type === 'ball') { // fill any gap from the database first
          const last = cache.get(matchId).at(-1)?.seq ?? 0;
          if (msg.seq > last + 1) for (const b of await loadBalls(matchId, last)) deliver(matchId, b);
        }
        deliver(matchId, msg);
      }).catch((e) => console.error('sub', e.message));
    });
  }

  function publish(matchId, msg) {
    deliver(matchId, msg);
    pub?.publish('kb', JSON.stringify({ from: ME, matchId, msg })).catch((e) => console.error('pub', e.message));
  }

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
  wss.on('connection', (ws, req) => {
    const params = new URL(req.url, 'http://x').searchParams;
    const matchId = params.get('matchId');
    if (!rooms.has(matchId)) return ws.close(1008, 'unknown match');
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});

    // IMPORTANT: no "await" between replay and joining the room, so no ball can be lost or doubled.
    const list = cache.get(matchId);
    const since = params.has('since') ? Number(params.get('since')) || 0 : null;
    if (since !== null) {
      const latest = list.at(-1)?.seq ?? 0;
      if (since > latest) send(ws, JSON.stringify({ type: 'reset' }));
      const missed = list.filter((b) => b.seq > since);
      for (const b of missed) ws.send(JSON.stringify(b)); // no slow-client cutoff during replay
      send(ws, JSON.stringify({
        type: 'synced', since, replayed: missed.length,
        runs: missed.reduce((a, b) => a + b.runs, 0), wickets: missed.filter((b) => b.wicket).length,
      }));
      if (summaries.has(matchId)) send(ws, JSON.stringify(summaries.get(matchId)));
    }
    ws.limit = ws.bufferedAmount + 1_000_000; // the replay backlog does not count against a fan
    rooms.get(matchId).add(ws);
    ws.on('close', () => rooms.get(matchId).delete(ws));
  });

  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000).unref();

  return { publish, balls: (id) => cache.get(id), redis: pub };
}