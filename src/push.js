// Web push for wickets. Does nothing until VAPID keys are set.
import webpush from 'web-push';
import { q } from './db.js';

const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: subject = 'mailto:admin@example.com' } = process.env;
export const publicKey = pub && priv ? pub : null;
if (publicKey) webpush.setVapidDetails(subject, pub, priv);

// Only real browser push services, so nobody can make our server call other addresses.
const HOSTS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|web\.push\.apple\.com)$/;
export function validSubscription(sub) {
  try { const u = new URL(sub.endpoint); return u.protocol === 'https:' && HOSTS.test(u.hostname) && Boolean(sub.keys?.p256dh && sub.keys?.auth); }
  catch { return false; }
}
export const saveSubscription = (sub) => q('INSERT INTO push_subs (endpoint, data) VALUES ($1,$2) ON CONFLICT (endpoint) DO UPDATE SET data=$2', [sub.endpoint, sub]);
export const deleteSubscription = (endpoint) => q('DELETE FROM push_subs WHERE endpoint=$1', [endpoint]);

let lastSent = 0;
export async function notifyWicket(ball) {
  if (!publicKey || Date.now() - lastSent < 60_000) return; // at most one per minute
  lastSent = Date.now();
  const payload = JSON.stringify({ title: `Wicket! ${ball.batter} is out`, body: `${ball.score.team} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs})` });
  await Promise.all((await q('SELECT data FROM push_subs')).map(({ data }) =>
    webpush.sendNotification(data, payload, { TTL: 60 }).catch(async (e) => {
      if (e.statusCode === 404 || e.statusCode === 410) await q('DELETE FROM push_subs WHERE endpoint=$1', [data.endpoint]);
    })));
}
