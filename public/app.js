import { connect } from './net.js';

const $ = (id) => document.getElementById(id);
const API = '/api/matches/demo';
let token = localStorage.getItem('token');
let open = null, picked = '', tab = 'live', firstSync = true;

// Always use textContent, never innerHTML, so user text can not run as code.
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { token = null; localStorage.removeItem('token'); showTab(tab); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showTab(name) {
  tab = name;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-pressed', String(b.dataset.tab === name));
  for (const s of document.querySelectorAll('main section')) s.hidden = s.id !== `tab-${name}`;
  $('auth').hidden = Boolean(token) || !['predict', 'chat', 'ask'].includes(name);
  if (name === 'ranks') loadRanks();
  if (name === 'chat') loadChat();
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => showTab(b.dataset.tab);

$('auth').onsubmit = async (e) => {
  e.preventDefault();
  $('authError').textContent = '';
  try {
    const data = await api(`/api/auth/${e.submitter?.value || 'login'}`, { email: $('email').value, password: $('password').value, name: $('name').value });
    token = data.token;
    localStorage.setItem('token', token);
    showTab(tab);
  } catch (err) { $('authError').textContent = err.message; }
};

function renderScore(s) {
  const lines = [
    el('p', `${s.team} · innings ${s.innings}`),
    el('p', `${s.runs}/${s.wickets} (${s.overs})`, 'score'),
    el('p', `Run rate ${s.runRate}${s.target ? ` · Target ${s.target}` : ''}`),
    el('p', s.result || `${s.striker ?? '-'}* and ${s.nonStriker ?? '-'}`),
  ];
  $('board').replaceChildren(...lines);
}

function renderOpen(next) {
  const changed = !open || open.over !== next.over || open.innings !== next.innings || open.cycle !== next.cycle;
  open = next;
  if (!changed) return;
  picked = '';
  $('openOver').textContent = `Predict innings ${open.innings}, over ${open.over}`;
  $('predictMsg').textContent = '';
  for (const b of document.querySelectorAll('[data-bucket]')) { b.disabled = false; b.setAttribute('aria-pressed', 'false'); }
}

function addBall(b) {
  const li = el('li');
  li.dataset.seq = b.seq;
  if (b.wicket) li.className = 'wicket';
  else if (b.runsBat >= 4) li.className = 'big';
  li.append(
    el('div', `Inn ${b.innings} · ${b.over - 1}.${b.ball} · ${b.wicket ? 'W' : b.kind === 'wide' ? 'Wd' : b.kind === 'noball' ? 'Nb' : b.runs} · ${b.bowler} to ${b.batter}`, 'meta'),
    el('div', b.commentary, 'line'),
  );
  $('feed').prepend(li);
  while ($('feed').children.length > 150) $('feed').lastChild.remove();
  $('empty').hidden = true;
  renderScore(b.score);
  renderOpen(b.open);
}

function receipts(seqs) {
  const button = el('button', `Show proof (${seqs.length} balls)`, 'receipt');
  button.type = 'button';
  button.onclick = () => {
    showTab('live');
    for (const li of $('feed').children) li.classList.toggle('lit', seqs.includes(Number(li.dataset.seq)));
    $('feed').querySelector('.lit')?.scrollIntoView({ block: 'center' });
  };
  return button;
}

function addChat(m) {
  if ($('messages').querySelector(`[data-id="${m.id}"]`)) return;
  const li = el('li');
  li.dataset.id = m.id;
  li.append(el('strong', `${m.name}: `), el('span', m.text));
  $('messages').append(li);
  $('messages').scrollTop = $('messages').scrollHeight;
}
async function loadChat() {
  try { (await api(`${API}/chat`)).messages.forEach(addChat); }
  catch (err) { $('chatError').textContent = err.message; }
}

function renderRanks(rows) {
  $('ranks').replaceChildren(...(rows.length
    ? rows.map((r, i) => el('li', `${i + 1}. ${r.name}: ${r.points} points (${r.played} scored)`))
    : [el('li', 'No predictions scored yet. Be the first!')]));
}
async function loadRanks() {
  $('ranks').replaceChildren(el('li', 'Loading…'));
  try { renderRanks((await api(`${API}/leaderboard`)).leaderboard); }
  catch (err) { $('ranks').replaceChildren(el('li', err.message, 'error')); }
}

function onMessage(msg) {
  if (msg.type === 'ball') addBall(msg);
  if (msg.type === 'reset') { $('feed').replaceChildren(); firstSync = true; }
  if (msg.type === 'synced') {
    if (!firstSync && msg.replayed) {
      $('catchup').textContent = `While you were away: ${msg.replayed} balls, ${msg.runs} runs, ${msg.wickets} wickets. All caught up.`;
      $('catchup').hidden = false;
      setTimeout(() => { $('catchup').hidden = true; }, 8000);
    }
    firstSync = false;
  }
  if (msg.type === 'commentary') {
    const line = $('feed').querySelector(`li[data-seq="${msg.seq}"] .line`);
    if (line) line.textContent = msg.text;
  }
  if (msg.type === 'chat') addChat(msg);
  if (msg.type === 'leaderboard') renderRanks(msg.rows);
  if (msg.type === 'over' && picked) $('predictMsg').textContent = `Over ${msg.over} finished: ${msg.runs} runs.`;
  if (msg.type === 'summary') {
    const card = el('div', undefined, 'card');
    card.append(el('h2', msg.headline), el('p', `Innings ${msg.innings}: ${msg.total}`));
    for (const h of msg.highlights) {
      const p = el('p', `${h.text} `);
      p.append(receipts(h.receipts));
      card.append(p);
    }
    $('summary').replaceChildren(card);
  }
}

// Load only recent balls on first open, not the whole history.
const newest = await api('/api/matches').then((d) => d.matches[0].lastSeq).catch(() => 0);
const live = connect('demo', {
  since: Math.max(0, newest - 150),
  onMessage,
  onStatus: (s) => { $('status').textContent = { live: '● Live', connecting: 'Connecting…', offline: 'Offline, reconnecting…' }[s]; },
});
$('drop').onclick = () => live.cut(10000);

for (const b of document.querySelectorAll('[data-bucket]')) {
  b.onclick = async () => {
    if (!token) return showTab('predict');
    if (!open) return;
    try {
      await api(`${API}/predictions`, { innings: open.innings, over: open.over, bucket: b.dataset.bucket });
      picked = b.dataset.bucket;
      b.setAttribute('aria-pressed', 'true');
      for (const other of document.querySelectorAll('[data-bucket]')) other.disabled = true;
      $('predictMsg').textContent = `Locked in ${picked}.`;
    } catch (err) { $('predictMsg').textContent = err.message; }
  };
}

$('chatForm').onsubmit = async (e) => {
  e.preventDefault();
  $('chatError').textContent = '';
  if (!token) return showTab('chat');
  try { addChat((await api(`${API}/chat`, { text: $('chatText').value })).message); $('chatText').value = ''; }
  catch (err) { $('chatError').textContent = err.message; }
};

$('askForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!token) return showTab('ask');
  const question = $('question').value;
  const card = el('div', undefined, 'card');
  const answer = el('p', 'Checking the ball data…');
  card.append(el('strong', question), answer);
  $('answers').prepend(card);
  try {
    const data = await api(`${API}/ask`, { question });
    answer.textContent = data.answer;
    if (data.receipts?.length) card.append(receipts(data.receipts));
  } catch (err) { answer.textContent = err.message; answer.className = 'error'; }
};

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
$('mic').hidden = !Speech;
$('mic').onclick = () => {
  const rec = new Speech();
  rec.lang = 'en-IN';
  rec.onresult = (e) => { $('question').value = e.results[0][0].transcript; $('askForm').requestSubmit(); };
  rec.start();
};

$('notify').onclick = async () => {
  try {
    if (!token) { showTab('chat'); return; }
    const { key } = await api('/api/push/key');
    if (!key) throw new Error('Alerts are not set up on this server');
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push/subscribe', sub.toJSON());
    $('notify').textContent = 'Alerts on';
  } catch (err) { $('notify').textContent = err.message; }
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
// Offline scorecard: show the last saved score while the socket is not connected.
fetch(`${API}/scorecard`).then((r) => r.json()).then((d) => { if (!$('feed').children.length) renderScore(d.score); }).catch(() => {});
