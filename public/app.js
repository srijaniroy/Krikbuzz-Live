import { connect } from './net.js';

const $ = (id) => document.getElementById(id);
const API = '/api/matches/demo';
let token = localStorage.getItem('token');
let open = null, picked = '', tab = 'live', firstSync = true;
let authMode = 'login';

// Always use textContent, never innerHTML, so user text can not run as code.
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

async function api(path, body, method) {
  const res = await fetch(path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { token = null; localStorage.removeItem('token'); setAccountState(); showTab(tab); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showTab(name) {
  tab = name;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-pressed', String(b.dataset.tab === name));
  for (const s of document.querySelectorAll('main section')) s.hidden = s.id !== `tab-${name}`;
  if (['predict', 'chat', 'ask'].includes(name) && !token) {
    const reasons = { predict: 'Predictions require you to log in.', chat: 'Sending chat messages requires you to log in.', ask: 'Ask the match requires you to log in.' };
    openAuth('login', reasons[name]);
  }
  else $('auth').hidden = true;
  if (name === 'ranks') loadRanks();
  if (name === 'chat') loadChat();
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => showTab(b.dataset.tab);

function setAccountState() {
  $('topLogin').hidden = Boolean(token);
  $('topSignup').hidden = Boolean(token);
  $('topLogout').hidden = !token;
  $('chatSend').title = token ? 'Send chat message' : 'Sending chat requires you to log in.';
  $('askSubmit').title = token ? 'Ask the match' : 'Ask the match requires you to log in.';
  $('mic').title = token ? 'Ask by voice' : 'Voice questions require you to log in.';
  for (const b of document.querySelectorAll('[data-bucket]')) b.title = token ? 'Submit this runs prediction' : 'Predictions require you to log in.';
  if (token) $('status').title = 'Logged in';
  else $('status').removeAttribute('title');
}

function openAuth(mode = 'login', reason = '') {
  authMode = mode;
  $('auth').hidden = false;
  $('nameField').hidden = mode !== 'signup';
  $('name').required = mode === 'signup';
  $('authTitle').textContent = mode === 'signup' ? 'Create account' : 'Log in';
  $('authHint').textContent = reason || (mode === 'signup' ? 'Create an account to predict, chat and ask.' : 'Log in to predict, chat and ask.');
  $('authSubmit').value = mode;
  $('authSubmit').textContent = mode === 'signup' ? 'Create account' : 'Log in';
  $('authAlt').textContent = mode === 'signup' ? 'Use existing account' : 'Create account';
  $('authError').textContent = '';
  setTimeout(() => $(mode === 'signup' ? 'name' : 'email').focus(), 0);
}

$('topLogin').onclick = () => openAuth('login');
$('topSignup').onclick = () => openAuth('signup');
$('authClose').onclick = () => { $('auth').hidden = true; };
$('authAlt').onclick = () => openAuth(authMode === 'signup' ? 'login' : 'signup');
$('topLogout').onclick = () => {
  token = null;
  localStorage.removeItem('token');
  setAccountState();
  showTab('live');
};
setAccountState();

$('auth').onsubmit = async (e) => {
  e.preventDefault();
  $('authError').textContent = '';
  try {
    const data = await api(`/api/auth/${e.submitter?.value || 'login'}`, { email: $('email').value, password: $('password').value, name: $('name').value });
    token = data.token;
    localStorage.setItem('token', token);
    setAccountState();
    showTab(tab);
  } catch (err) { $('authError').textContent = err.message; }
};

function renderScore(s) {
  const lines = [
    el('p', `${s.team} · Innings ${s.innings}`, 'scoreTeam'),
    el('p', `${s.runs}/${s.wickets} (${s.overs}) · RR ${s.runRate}`, 'scoreCompact'),
    el('p', s.result || `${s.striker ?? '-'}* · ${s.nonStriker ?? '-'}`, 'scorePlayers'),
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
$('drop').onclick = () => {
  if ($('drop').disabled) return;
  live.cut(10000);
  let remaining = 10;
  $('drop').disabled = true;
  $('drop').classList.add('isActive');
  $('drop').textContent = `Network offline · ${remaining}s`;
  $('dropStatus').hidden = false;
  $('dropStatus').dataset.kind = 'warning';
  $('dropStatus').textContent = 'Network simulation active. Live updates will reconnect automatically.';
  const countdown = setInterval(() => {
    remaining -= 1;
    if (remaining > 0) $('drop').textContent = `Network offline · ${remaining}s`;
  }, 1000);
  setTimeout(() => {
    clearInterval(countdown);
    $('drop').disabled = false;
    $('drop').classList.remove('isActive');
    $('drop').textContent = 'Cut my network for 10s';
    $('dropStatus').dataset.kind = 'success';
    $('dropStatus').textContent = 'Network simulation finished. Reconnecting to live updates.';
    setTimeout(() => { $('dropStatus').hidden = true; }, 4000);
  }, 10000);
};

for (const b of document.querySelectorAll('[data-bucket]')) {
  b.title = token ? 'Submit this runs prediction' : 'Predictions require you to log in.';
  b.onclick = async () => {
    if (!token) {
      $('predictMsg').textContent = 'Predictions are unavailable because you are not logged in.';
      showTab('predict');
      return;
    }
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
  if (!token) {
    $('chatError').textContent = 'Message sending is unavailable because you are not logged in.';
    showTab('chat');
    return;
  }
  if (!$('chatText').value.trim()) {
    $('chatError').textContent = 'Enter a message before sending.';
    $('chatText').focus();
    return;
  }
  try {
    const message = await api(`${API}/chat`, { text: $('chatText').value.trim() });
    addChat(message.message);
    $('chatText').value = '';
    $('chatText').focus();
  }
  catch (err) { $('chatError').textContent = err.message; }
};

$('askForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!token) {
    const answers = $('answers');
    answers.replaceChildren(el('p', 'Asking the match is unavailable because you are not logged in.', 'error'));
    showTab('ask');
    return;
  }
  if (!$('question').value.trim()) {
    $('answers').replaceChildren(el('p', 'Enter a question before asking.', 'error'));
    $('question').focus();
    return;
  }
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
  if (!token) {
    $('answers').replaceChildren(el('p', 'Voice questions are unavailable because you are not logged in.', 'error'));
    showTab('ask');
    return;
  }
  const rec = new Speech();
  rec.lang = 'en-IN';
  rec.onresult = (e) => { $('question').value = e.results[0][0].transcript; $('askForm').requestSubmit(); };
  rec.start();
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js');
}
// Offline scorecard: show the last saved score while the socket is not connected.
fetch(`${API}/scorecard`).then((r) => r.json()).then((d) => { if (!$('feed').children.length) renderScore(d.score); }).catch(() => {});
