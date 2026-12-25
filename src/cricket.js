// Pure cricket rules. No database, no network. Everything is computed from a list of balls.
export const TEAMS = [
  { name: 'Kolkata Tigers', players: ['Arjun Sen', 'Rohan Das', 'Vikram Bose', 'Imran Ali', 'Sourav Paul', 'Nikhil Roy', 'Aman Gupta', 'Ravi Nair', 'Kunal Shah', 'Deepak Yadav', 'Farhan Khan'] },
  { name: 'Mumbai Waves', players: ['Sahil Mehta', 'Yash Patil', 'Aditya Rao', 'Karan Malhotra', 'Ishan Joshi', 'Manish Kulkarni', 'Tarun Iyer', 'Pranav Desai', 'Vivek Menon', 'Harsh Chavan', 'Zaid Shaikh'] },
];
export const bowlersOf = (team) => team.players.slice(6);
export const BUCKETS = ['0-5', '6-10', '11+'];
export const KINDS = { dot: 32, one: 35, two: 8, three: 1, four: 11, six: 5, wicket: 5, wide: 2, noball: 1 };
const RUNS_OFF_BAT = { one: 1, two: 2, three: 3, four: 4, six: 6 };

export const bucketOf = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

function pickKind(rng) {
  let r = rng() * Object.values(KINDS).reduce((a, b) => a + b, 0);
  for (const [kind, weight] of Object.entries(KINDS)) if ((r -= weight) < 0) return kind;
  return 'dot';
}

export function inningsStats(balls) {
  const s = { runs: 0, wickets: 0, legalBalls: 0, extras: 0, batters: {}, bowlers: {} };
  for (const b of balls) {
    const bat = (s.batters[b.batter] ??= { runs: 0, balls: 0, fours: 0, sixes: 0, out: false, seqs: [] });
    const bowl = (s.bowlers[b.bowler] ??= { balls: 0, runs: 0, wickets: 0, seqs: [] });
    s.runs += b.runs;
    s.extras += b.extras;
    bat.runs += b.runsBat;
    if (b.kind !== 'wide') bat.balls += 1;
    if (b.runsBat === 4) bat.fours += 1;
    if (b.runsBat === 6) bat.sixes += 1;
    if (b.runsBat > 0) bat.seqs.push(b.seq);
    bowl.runs += b.runs;
    bowl.seqs.push(b.seq);
    if (b.legal) { s.legalBalls += 1; bowl.balls += 1; }
    if (b.wicket) { s.wickets += 1; bowl.wickets += 1; bat.out = true; }
  }
  s.overs = `${Math.floor(s.legalBalls / 6)}.${s.legalBalls % 6}`;
  s.runRate = s.legalBalls ? Number(((s.runs * 6) / s.legalBalls).toFixed(2)) : 0;
  return s;
}

// Where is the match now? `balls` = all balls of ONE cycle (one full match).
export function matchState(balls, maxOvers) {
  const first = inningsStats(balls.filter((b) => b.innings === 1));
  const second = inningsStats(balls.filter((b) => b.innings === 2));
  const done1 = first.wickets >= 10 || first.legalBalls >= maxOvers * 6;
  const target = done1 ? first.runs + 1 : null;
  const done2 = done1 && (second.wickets >= 10 || second.legalBalls >= maxOvers * 6 || second.runs >= target);
  return { first, second, done1, done2, target };
}

// Who is on strike for the next ball of this innings.
function crease(inningsBalls) {
  let striker = 0, other = 1, next = 2, legal = 0;
  for (const b of inningsBalls) {
    if (b.wicket) striker = next++;
    else if (b.runsBat % 2 === 1) [striker, other] = [other, striker];
    if (b.legal && ++legal % 6 === 0) [striker, other] = [other, striker];
  }
  return { striker, other };
}

// Returns the next delivery, or null when the match is over.
export function nextDelivery(balls, maxOvers, rng = Math.random) {
  const st = matchState(balls, maxOvers);
  if (st.done2) return null;
  const innings = st.done1 ? 2 : 1;
  const inn = balls.filter((b) => b.innings === innings);
  const stats = st.done1 ? st.second : st.first;
  const batting = TEAMS[innings - 1];
  const bowling = TEAMS[2 - innings];
  const over = Math.floor(stats.legalBalls / 6) + 1;
  const kind = pickKind(rng);
  const runsBat = RUNS_OFF_BAT[kind] ?? 0;
  const extras = kind === 'wide' || kind === 'noball' ? 1 : 0;
  return {
    innings, over, ball: (stats.legalBalls % 6) + 1,
    batter: batting.players[crease(inn).striker],
    bowler: bowlersOf(bowling)[(over - 1) % 5],
    kind, runsBat, extras, runs: runsBat + extras, legal: extras === 0, wicket: kind === 'wicket',
  };
}

export function scoreSnapshot(balls, maxOvers) {
  const st = matchState(balls, maxOvers);
  const innings = balls.at(-1)?.innings ?? 1;
  const s = innings === 2 ? st.second : st.first;
  const c = crease(balls.filter((b) => b.innings === innings));
  const players = TEAMS[innings - 1].players;
  let result = null;
  if (st.done2) {
    if (st.second.runs >= st.target) result = `${TEAMS[1].name} won by ${10 - st.second.wickets} wickets`;
    else if (st.second.runs === st.first.runs) result = 'Match tied';
    else result = `${TEAMS[0].name} won by ${st.first.runs - st.second.runs} runs`;
  }
  return {
    innings, team: TEAMS[innings - 1].name, runs: s.runs, wickets: s.wickets, overs: s.overs, runRate: s.runRate,
    target: innings === 2 ? st.target : null, striker: players[c.striker] ?? null, nonStriker: players[c.other] ?? null, result,
  };
}

// The only over fans may predict now: the next one that has not started.
export function openOver(balls, maxOvers, cycle = 1) {
  const last = balls.at(-1);
  if (!last) return { cycle, innings: 1, over: 1 };
  const st = matchState(balls, maxOvers);
  const inningsOver = last.innings === 1 ? st.done1 : st.done2;
  if (!inningsOver && last.over < maxOvers) return { cycle, innings: last.innings, over: last.over + 1 };
  if (last.innings === 1) return { cycle, innings: 2, over: 1 };
  return { cycle: cycle + 1, innings: 1, over: 1 };
}

// True when this ball finished its over, so predictions for it can be scored.
export function overFinished(balls, maxOvers) {
  const last = balls.at(-1);
  const st = matchState(balls, maxOvers);
  const s = last.innings === 1 ? st.first : st.second;
  const inningsOver = last.innings === 1 ? st.done1 : st.done2;
  return { inningsOver, overOver: inningsOver || (last.legal && s.legalBalls % 6 === 0) };
}
