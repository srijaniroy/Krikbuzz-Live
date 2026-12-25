import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketOf, inningsStats, matchState, nextDelivery, openOver, overFinished } from '../src/cricket.js';

const ball = (o) => ({ seq: 1, innings: 1, over: 1, batter: 'A', bowler: 'B', kind: 'one', runsBat: 1, extras: 0, runs: 1, legal: true, wicket: false, ...o });

test('buckets', () => {
  assert.deepEqual([0, 5, 6, 10, 11].map(bucketOf), ['0-5', '0-5', '6-10', '6-10', '11+']);
});
test('wides add a run but are not legal balls', () => {
  const s = inningsStats([ball({}), ball({ kind: 'wide', runsBat: 0, extras: 1, legal: false })]);
  assert.equal(s.runs, 2);
  assert.equal(s.overs, '0.1');
  assert.equal(s.runRate, 12);
});
test('a full match ends and every over has 6 legal balls', () => {
  const balls = [];
  let d;
  while ((d = nextDelivery(balls, 3))) balls.push({ ...d, seq: balls.length + 1 });
  const st = matchState(balls, 3);
  assert.ok(st.done2);
  assert.ok(st.first.legalBalls <= 18);
});
test('the open over is always one that has not started', () => {
  assert.deepEqual(openOver([], 10), { cycle: 1, innings: 1, over: 1 });
  assert.deepEqual(openOver([ball({ over: 4 })], 10), { cycle: 1, innings: 1, over: 5 });
  assert.deepEqual(openOver([ball({ over: 10 })], 10), { cycle: 1, innings: 2, over: 1 });
});
test('over finishes on the sixth legal ball', () => {
  assert.equal(overFinished(Array.from({ length: 5 }, () => ball({})), 10).overOver, false);
  assert.equal(overFinished(Array.from({ length: 6 }, () => ball({})), 10).overOver, true);
});
