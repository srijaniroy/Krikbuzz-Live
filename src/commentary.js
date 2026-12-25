// One AI line per (outcome, batter, bowler). Lines are cached, so a free API key is enough.
import { TEAMS, KINDS, bowlersOf } from './cricket.js';
import { llm, parseJson } from './llm.js';
import { q } from './db.js';

const TEMPLATES = {
  dot: 'No run. {bowler} keeps {batter} quiet.', one: '{batter} takes a single off {bowler}.',
  two: '{batter} hurries back for a second off {bowler}.', three: 'Three runs for {batter} off {bowler}.',
  four: 'FOUR! {batter} finds the rope off {bowler}.', six: 'SIX! {batter} launches {bowler} into the stands.',
  wicket: 'OUT! {bowler} gets the wicket of {batter}.', wide: 'Wide from {bowler}, an extra run.',
  noball: 'No ball from {bowler}, an extra run.',
};
export const keyOf = (b) => `${b.kind}|${b.batter}|${b.bowler}`;
const fill = (b) => TEMPLATES[b.kind].replace('{batter}', b.batter).replace('{bowler}', b.bowler);

// Guardrail: the AI may not state numbers, or claim a four, six or wicket that did not happen.
export function validLine(kind, line) {
  if (typeof line !== 'string' || line.length < 8 || line.length > 160) return false;
  const t = line.toLowerCase();
  if (/\d|\b(hundred|century|fifty|half-century|hat-?trick|record|career)\b/.test(t)) return false;
  if (kind !== 'six' && /\bsix(es)?\b|\bmaximum\b/.test(t)) return false;
  if (kind !== 'four' && /\bfour\b|\bboundary\b/.test(t)) return false;
  if (kind !== 'wicket' && /\bwicket\b|\bout!|\bbowled him\b|\bcaught\b|\blbw\b|\bstumped\b|\bdismiss/.test(t)) return false;
  return true;
}

const cache = new Map();
const queue = []; // keys that still need an AI line
const waiting = new Map(); // key -> balls shown with a template, to be upgraded

export async function startCommentary(hub, matchId) {
  for (const row of await q('SELECT key, line FROM commentary')) cache.set(row.key, row.line);
  TEAMS.forEach((batting, i) => {
    for (const kind of Object.keys(KINDS)) for (const batter of batting.players) for (const bowler of bowlersOf(TEAMS[1 - i])) {
      const key = `${kind}|${batter}|${bowler}`;
      if (!cache.has(key)) queue.push(key);
    }
  });
  let busy = false;
  setInterval(async () => {
    if (busy || !queue.length) return;
    busy = true;
    const batch = queue.splice(0, 20);
    try {
      const items = batch.map((key, id) => { const [outcome, batter, bowler] = key.split('|'); return { id, outcome, batter, bowler }; });
      const reply = await llm(
        'You write lively cricket commentary. For each item write ONE line under 20 words using only its outcome, batter and bowler. No digits, scores, records or history. Reply with only a JSON array: [{"id":0,"line":"..."}]',
        JSON.stringify(items), { timeout: 30000, low: true });
      for (const out of parseJson(reply ?? '') ?? []) {
        const key = batch[out?.id];
        if (!key || !validLine(key.split('|')[0], out.line)) continue;
        cache.set(key, out.line);
        await q('INSERT INTO commentary (key, line) VALUES ($1,$2) ON CONFLICT DO NOTHING', [key, out.line]);
        for (const ball of waiting.get(key) ?? []) {
          await q(`UPDATE balls SET data = data || $3::jsonb WHERE match_id=$1 AND seq=$2`, [matchId, ball.seq, JSON.stringify({ commentary: out.line, commentarySource: 'ai' })]);
          hub.publish(matchId, { type: 'commentary', seq: ball.seq, text: out.line });
        }
        waiting.delete(key);
      }
    } catch (e) { console.error('commentary', e.message); }
    queue.push(...batch.filter((key) => !cache.has(key)));
    busy = false;
  }, Number(process.env.LLM_BATCH_MS || 20000)).unref();
}

// Synchronous on purpose: the live feed never waits for the AI.
export function commentaryFor(ball) {
  const key = keyOf(ball);
  if (cache.has(key)) return { commentary: cache.get(key), commentarySource: 'ai' };
  const i = queue.indexOf(key);
  if (i >= 0) queue.unshift(...queue.splice(i, 1)); // needed now: move to the front
  waiting.set(key, [...(waiting.get(key) ?? []).slice(-4), { seq: ball.seq }]);
  return { commentary: fill(ball), commentarySource: 'auto' };
}
