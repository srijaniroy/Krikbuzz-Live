// The ball simulator: stores a ball, pushes it to fans, then does the slower follow-up work.
import { BUCKETS, TEAMS, bucketOf, nextDelivery, scoreSnapshot, openOver, overFinished, inningsStats } from './cricket.js';
import { commentaryFor } from './commentary.js';
import { llm } from './llm.js';
import { q } from './db.js';

export function createSimulator({ hub, matchId, maxOvers, keepCycles, onWicket, leaderboard }) {
  let queue = Promise.resolve();

  async function scoreOver(balls) {
    const { cycle, innings, over } = balls.at(-1);
    const runs = balls.filter((b) => b.innings === innings && b.over === over).reduce((a, b) => a + b.runs, 0);
    const right = bucketOf(runs);
    const near = BUCKETS.filter((_, i) => Math.abs(i - BUCKETS.indexOf(right)) === 1);
    await q(`UPDATE predictions SET points = CASE WHEN bucket=$5 THEN 10 WHEN bucket = ANY($6) THEN 3 ELSE 0 END
             WHERE match_id=$1 AND cycle=$2 AND innings=$3 AND over_no=$4 AND points IS NULL`, [matchId, cycle, innings, over, right, near]);
    hub.publish(matchId, { type: 'over', innings, over, runs, bucket: right });
    hub.publish(matchId, { type: 'leaderboard', rows: await leaderboard(matchId) });
  }

  async function summarise(balls) {
    const inn = balls.at(-1).innings;
    const list = balls.filter((b) => b.innings === inn);
    const s = inningsStats(list);
    const [bat, bp] = Object.entries(s.batters).sort((a, b) => b[1].runs - a[1].runs)[0];
    const [bowl, wp] = Object.entries(s.bowlers).sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
    const overs = [...new Set(list.map((b) => b.over))].map((o) => list.filter((b) => b.over === o));
    const total = (o) => o.reduce((a, b) => a + b.runs, 0);
    const big = overs.sort((a, b) => total(b) - total(a))[0];
    const highlights = [
      { text: `${bat} top scored with ${bp.runs} off ${bp.balls}.`, receipts: bp.seqs },
      { text: `${bowl} finished with ${wp.wickets} for ${wp.runs}.`, receipts: wp.seqs },
      { text: `Biggest over: number ${big[0].over}, worth ${total(big)} runs.`, receipts: big.map((b) => b.seq) },
    ];
    const line = await llm('Write one exciting headline under 15 words about this cricket innings. Use no digits or number words. Reply with the headline only.',
      JSON.stringify({ team: TEAMS[inn - 1].name, topBatter: bat, topBowler: bowl }), { timeout: 10000 });
    const headline = line && !/\d/.test(line) && line.length < 140 ? line : `${TEAMS[inn - 1].name} close their innings`;
    hub.publish(matchId, { type: 'summary', innings: inn, headline, total: `${s.runs}/${s.wickets}`, highlights });
  }

  async function step() {
    const all = hub.balls(matchId);
    const last = all.at(-1);
    let cycle = last?.cycle ?? 1;
    let current = all.filter((b) => b.cycle === cycle);
    let delivery = nextDelivery(current, maxOvers);
    if (!delivery) { // match finished: loop forever
      cycle += 1;
      current = [];
      delivery = nextDelivery(current, maxOvers);
      await q('DELETE FROM balls WHERE match_id=$1 AND cycle <= $2', [matchId, cycle - keepCycles]);
      while (all.length && all[0].cycle <= cycle - keepCycles) all.shift();
    }
    const ball = { type: 'ball', matchId, seq: (last?.seq ?? 0) + 1, cycle, ...delivery };
    Object.assign(ball, commentaryFor(ball));
    const soFar = [...current, ball];
    ball.score = scoreSnapshot(soFar, maxOvers);
    ball.open = openOver(soFar, maxOvers, cycle);
    ball.ts = Date.now();
    await q('INSERT INTO balls (match_id, seq, cycle, data) VALUES ($1,$2,$3,$4)', [matchId, ball.seq, cycle, ball]);
    hub.publish(matchId, ball);

    const { overOver, inningsOver } = overFinished(soFar, maxOvers);
    if (overOver) scoreOver(soFar).catch((e) => console.error('score', e.message));
    if (inningsOver) summarise(soFar).catch((e) => console.error('summary', e.message));
    if (ball.wicket) onWicket(ball).catch((e) => console.error('push', e.message));
    return ball;
  }

  // One ball at a time, even if the timer and the admin endpoint fire together.
  const produce = () => {
    const result = queue.then(step);
    queue = result.catch((e) => console.error('sim', e.message));
    return result;
  };
  return { produce };
}
