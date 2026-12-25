// Live connection with automatic reconnect. It remembers the last seq and asks for everything after it.
export function connect(matchId, { since = 0, onMessage, onStatus }) {
  let ws, timer, lastSeq = since, tries = 0;
  function open() {
    clearTimeout(timer);
    onStatus('connecting');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${scheme}://${location.host}/ws?matchId=${matchId}&since=${lastSeq}`);
    ws.onopen = () => { tries = 0; onStatus('live'); };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'reset') lastSeq = 0;
      if (msg.type === 'ball') {
        if (msg.seq <= lastSeq) return;
        lastSeq = msg.seq;
      }
      onMessage(msg);
    };
    ws.onclose = () => retry(Math.min(10000, 500 * 2 ** tries++) + Math.random() * 500);
  }
  function retry(wait) { onStatus('offline'); clearTimeout(timer); timer = setTimeout(open, wait); }
  function cut(ms) { ws.onclose = null; ws.onmessage = null; ws.close(); retry(ms); }
  addEventListener('online', () => { if (ws.readyState !== 1) { cut(0); } });
  addEventListener('offline', () => cut(10000));
  open();
  return { cut };
}
