/* GodField 결투 - client */
const socket = io();

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ---------------- sound effects (원작 효과음) ---------------- */
let soundOn = localStorage.getItem('ad_mute') !== '1';
const _audioCache = {};
function sfx(name) {
  if (!soundOn || !name) return;
  try {
    let a = _audioCache[name];
    if (!a) { a = _audioCache[name] = new Audio(`sounds/${name}.mp3`); a.volume = 0.55; }
    a.currentTime = 0;
    a.play().catch(() => {});
  } catch {}
}
function toggleSound() {
  soundOn = !soundOn;
  localStorage.setItem('ad_mute', soundOn ? '0' : '1');
  const b = $('#soundFab'); if (b) b.textContent = soundOn ? '🔊' : '🔇';
  if (soundOn) sfx('button_down');
}

/* ---------------- rules mirror (속성/방어/상태) ---------------- */
const ELEMENT_LABEL = { neutral: '무', fire: '火', water: '水', wood: '木', earth: '土', light: '光', dark: '暗' };
const ELEMENT_COLOR = { neutral: '#7c87ad', fire: '#ff7a45', water: '#2f9bff', wood: '#37b24d', earth: '#b07d2f', light: '#e0c000', dark: '#9b5fe0' };
// 원작 속성 아이콘 파일명 (wood=tree, earth=soil)
const ATTR_FILE = { fire: 'fire', water: 'water', wood: 'tree', earth: 'soil', light: 'light', dark: 'dark' };
function attrIcon(el, cls = '') { return ATTR_FILE[el] ? `<img class="attr-ico ${cls}" src="img/attr/${ATTR_FILE[el]}.png" alt="${ELEMENT_LABEL[el]}" onerror="this.remove()">` : ''; }
// 원작 숫자 스프라이트 (hp 초록 / mp 파랑 / yen 금)
function numImg(n, kind) { let h = ''; for (const d of String(Math.max(0, Math.floor(n || 0)))) h += `<img class="ndig" src="img/num/${kind}_${d}.png" alt="${d}">`; return h; }
const DEFEND_MAP = { fire: ['water', 'light'], water: ['fire', 'light'], wood: ['earth', 'light'], earth: ['wood', 'light'], light: ['dark'] };
function canDefend(atk, def) {
  if (atk == null) return false;
  if (atk === 'neutral' || atk === 'dark') return true;
  if (!def || def === 'neutral') return false;
  return DEFEND_MAP[atk]?.includes(def) ?? false;
}
const DISEASE_INFO = {
  COLD: { label: '감기', emoji: '🤧' }, FEVER: { label: '발열', emoji: '🥵' },
  HELL: { label: '지옥', emoji: '👿' }, HEAVEN: { label: '천국', emoji: '😇' },
};
const HARM_INFO = {
  FOG: { label: '안개', emoji: '🌫️' }, ILLUSION: { label: '환각', emoji: '🌀' },
  GLORY: { label: '영광', emoji: '✨' }, DARK_CLOUD: { label: '먹구름', emoji: '☁️' },
};
const PLANET_INFO = {
  MARS: { label: '화성', emoji: '🔴' }, MERCURY: { label: '수성', emoji: '🟤' }, JUPITER: { label: '목성', emoji: '🟠' },
  SATURN: { label: '토성', emoji: '🟡' }, URANUS: { label: '천왕성', emoji: '🔵' }, PLUTO: { label: '명왕성', emoji: '🟣' },
  NEPTUNE: { label: '해왕성', emoji: '🌊' }, VENUS: { label: '금성', emoji: '💛' }, EARTH: { label: '지구', emoji: '🌍' }, MOON: { label: '달', emoji: '🌙' },
};

/* card classification helpers (engine 와 일치) */
const COMBO_EXTRAS = ['INCREASE_ATK', 'DOUBLE_ATK', 'WIDE_ATK', 'ADD_ATTRIBUTE', 'MAGIC_FREE'];
const PASSIVE_EXTRAS = ['REVIVE', 'MORTAR', 'DYING_ATTACK'];
const ENEMY_KINDS = ['ADD_HARM', 'ABSORB_YEN', 'REMOVE_ITEMS', 'REMOVE_ABILITIES', 'ADD_ITEM'];
const SELF_KINDS = ['INCREASE_HP', 'INCREASE_MP', 'INCREASE_YEN', 'SCATTER_YEN', 'REMOVE_LOWER_HARMS', 'REMOVE_ALL_HARMS', 'SET_ASSISTANT', 'INCREASE_OR_DECREASE_HP', 'MYSTERY'];

function isComboPiece(c) { return c.type === 'weapon' && COMBO_EXTRAS.includes(c.attackExtra); }
function isPassiveCard(c) { return PASSIVE_EXTRAS.includes(c.attackExtra); }
function isAttackCard(c) { return c.attackKind === 'ATK' && (c.type === 'weapon' || c.type === 'magic') && !isComboPiece(c) && c.attackExtra !== 'PESTLE'; }
function cardRole(c) {
  if (c.type === 'protector') return 'defense';
  if (c.type === 'trade') return c.attackKind === 'EXCHANGE' ? 'exchange' : 'tradeTarget';
  if (isPassiveCard(c)) return 'passive';
  if (c.attackExtra === 'PESTLE') return 'selfUse';
  if (isComboPiece(c)) return 'combo';
  if (isAttackCard(c)) return 'attack';
  if (ENEMY_KINDS.includes(c.attackKind)) return 'enemyUse';
  if (SELF_KINDS.includes(c.attackKind)) return 'selfUse';
  return 'passive';
}
// 방어 시 이 방어구로 응수할 수 있는가?
function defenseUsable(card, pending) {
  if (card.type !== 'protector') return false;
  const de = card.defenseExtra;
  if (pending.kind === 'trade') return ['REFLECT_ANY', 'REFLECT_WEAPON', 'REFLECT_MAGIC'].includes(de);
  const isMagic = pending.firstType === 'magic';
  const isWeapon = pending.firstType === 'weapon';
  if (de === 'REFLECT_ANY' || de === 'REMOVE_ATTRIBUTE') return true;
  if ((de === 'REFLECT_WEAPON' || de === 'FLICK_WEAPON' || de === 'BLOCK_WEAPON') && isWeapon) return true;
  if ((de === 'REFLECT_MAGIC' || de === 'FLICK_MAGIC' || de === 'BLOCK_MAGIC') && isMagic) return true;
  if (card.defenseKind === 'COUNTER') return true;
  if (card.defenseKind === 'DFS') return canDefend(pending.element, card.element);
  return false;
}

let me = { name: '', id: null, isGuest: true, kr: null };
let lobby = null;
let state = null;
let selectedCard = null;      // 손패 인덱스
let selectedAbility = null;   // 습득 기술(마법 key)
let comboAddons = [];
let defenseSel = [];          // 방어 시 선택한 방어구 인덱스들 (여러 장 겹치기)
const SPECIAL_DEF = ['REFLECT_ANY', 'REFLECT_WEAPON', 'REFLECT_MAGIC', 'FLICK_WEAPON', 'FLICK_MAGIC', 'BLOCK_WEAPON', 'BLOCK_MAGIC'];
function isSpecialDef(c) { return SPECIAL_DEF.includes(c.defenseExtra); }
function toggleDefense(idx) {
  const mp = myPlayer(); const card = mp.hand[idx];
  if (isSpecialDef(card)) { defenseSel = defenseSel.length === 1 && defenseSel[0] === idx ? [] : [idx]; renderGame(); return; }
  // 특수 방어구가 이미 선택돼 있으면 비우고 시작
  if (defenseSel.some((i) => mp.hand[i] && isSpecialDef(mp.hand[i]))) defenseSel = [];
  defenseSel = defenseSel.includes(idx) ? defenseSel.filter((i) => i !== idx) : [...defenseSel, idx];
  renderGame();
}
const seenUids = new Set();
let CARD_DICT = {};           // key -> 카드 정의 (도감/기술용)
fetchCardDict();
async function fetchCardDict() {
  try { const list = await (await fetch('/api/cards')).json(); for (const c of list) CARD_DICT[c.key] = c; albumCache = list; } catch {}
}
function toggleCombo(idx) {
  comboAddons = comboAddons.includes(idx) ? comboAddons.filter((i) => i !== idx) : [...comboAddons, idx];
  renderGame();
}

/* ---------------- screen switching ---------------- */
function show(screen) {
  $$('.screen').forEach((s) => s.classList.remove('active'));
  $('#' + screen).classList.add('active');
  $('#albumFab').style.display = screen === 'game' ? 'grid' : 'none';
  $('#helpFab').style.display = screen === 'game' ? 'grid' : 'none';
  const sf = $('#soundFab'); if (sf) sf.style.display = screen === 'game' ? 'grid' : 'none';
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------------- auth ---------------- */
function showAuthError(msg) { $('#authError').textContent = msg; }
function setCookie(k, v, days) { const exp = new Date(Date.now() + days * 864e5).toUTCString(); document.cookie = `${k}=${encodeURIComponent(v)}; expires=${exp}; path=/; SameSite=Lax`; }
function getCookie(k) { return document.cookie.split('; ').find((c) => c.startsWith(k + '='))?.split('=')[1] || ''; }
function delCookie(k) { document.cookie = `${k}=; Max-Age=0; path=/`; }
function saveSession(token) { if (!token) return; setCookie('ad_token', token, 30); localStorage.setItem('ad_token', token); }
function getToken() { return decodeURIComponent(getCookie('ad_token')) || localStorage.getItem('ad_token') || ''; }
function clearSession() { delCookie('ad_token'); localStorage.removeItem('ad_token'); }

let triedResume = false;
function tryAutoLogin() {
  const token = getToken();
  if (!token) return;
  socket.emit('resume', { token }, (res) => { if (res?.ok) enterAs(res); else clearSession(); });
}

$$('.auth-tab').forEach((tab) => {
  tab.onclick = () => {
    $$('.auth-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    const isLogin = tab.dataset.tab === 'login';
    $('#loginForm').style.display = isLogin ? '' : 'none';
    $('#signupForm').style.display = isLogin ? 'none' : '';
    showAuthError('');
  };
});

function enterAs(identity) {
  me.id = socket.id;
  me.name = identity.name;
  me.isGuest = identity.isGuest;
  me.kr = identity.kr ?? null;
  $('#idName').textContent = identity.name + (identity.isGuest ? ' (게스트)' : '');
  $('#idKr').textContent = identity.isGuest ? '게스트는 랭킹전을 이용할 수 없습니다.' : `KR ${identity.kr ?? 1000}`;
  $('#rankedQueueBtn').style.display = identity.isGuest ? 'none' : '';
  showHomeError('');
  show('home');
}

$('#loginBtn').onclick = () => {
  const username = $('#loginUser').value.trim();
  const password = $('#loginPass').value;
  if (!username || !password) return showAuthError('아이디와 비밀번호를 입력하세요.');
  socket.emit('login', { username, password }, (res) => {
    if (res?.ok) { localStorage.setItem('ad_user', username); saveSession(res.token); enterAs(res); }
    else showAuthError(res?.error || '로그인 실패');
  });
};
$('#signupBtn').onclick = () => {
  const username = $('#signupUser').value.trim();
  const password = $('#signupPass').value;
  if (!username || !password) return showAuthError('아이디와 비밀번호를 입력하세요.');
  socket.emit('register', { username, password }, (res) => {
    if (res?.ok) { localStorage.setItem('ad_user', username); saveSession(res.token); enterAs(res); }
    else showAuthError(res?.error || '회원가입 실패');
  });
};
$('#guestBtn').onclick = () => {
  const name = $('#guestName').value.trim();
  if (!name) return showAuthError('게스트 닉네임을 입력하세요.');
  socket.emit('guest', { name }, (res) => {
    if (res?.ok) { localStorage.setItem('ad_name', name); enterAs(res); }
    else showAuthError(res?.error || '입장 실패');
  });
};
$('#logoutBtn').onclick = () => {
  socket.emit('logout');
  clearSession();
  me = { name: '', id: socket.id, isGuest: true, kr: null };
  lobby = null; state = null;
  show('auth');
};
$('#loginUser').value = localStorage.getItem('ad_user') || '';
$('#guestName').value = localStorage.getItem('ad_name') || '';
$('#loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#loginBtn').click(); });

/* ---------------- home ---------------- */
$('#createBtn').onclick = () => socket.emit('createRoom', {}, (res) => showHomeError(res?.ok ? '' : (res?.error || '방 생성 실패')));
$('#joinBtn').onclick = () => {
  const roomId = $('#roomInput').value.trim().toUpperCase();
  if (!roomId) return showHomeError('방 코드를 입력하세요.');
  socket.emit('joinRoom', { roomId }, (res) => showHomeError(res?.ok ? '' : (res?.error || '참가 실패')));
};
$('#trainBtn').onclick = () => socket.emit('startTraining', {}, (res) => { if (!res?.ok) showHomeError(res?.error || '훈련 모드 시작 실패'); });

/* ---------------- ranked matchmaking ---------------- */
let queueCountdown = null;
$('#rankedQueueBtn').onclick = () => {
  socket.emit('queueRanked', {}, (res) => {
    if (!res?.ok) return showHomeError(res?.error || '매칭 실패');
    openQueue(res.waitMs || 10000);
  });
};
$('#queueCancel').onclick = () => { socket.emit('cancelQueue'); closeQueue(); };
function openQueue(waitMs) {
  $('#queueModal').classList.add('show');
  let remain = Math.ceil(waitMs / 1000);
  const tick = () => { $('#queueText').textContent = remain > 0 ? `상대를 찾는 중입니다… (${remain}초)` : 'AI 봇과 매칭 중…'; remain--; };
  tick(); clearInterval(queueCountdown); queueCountdown = setInterval(tick, 1000);
}
function closeQueue() { $('#queueModal').classList.remove('show'); clearInterval(queueCountdown); }
socket.on('queueStatus', ({ count, size }) => {
  if ($('#queueModal').classList.contains('show')) $('#queueText').textContent = `상대를 찾는 중입니다… (${count}/${size})`;
});
socket.on('matchFound', () => { closeQueue(); toast('상대를 찾았습니다!'); });

/* ---------------- turn timer ---------------- */
let timerState = { actorId: null, deadline: 0 };
socket.on('turntimer', (t) => { timerState = t || { actorId: null }; renderTimer(); });
setInterval(renderTimer, 250);
function renderTimer() {
  const el = $('#turnTimer');
  if (!el) return;
  if (!timerState.actorId || !timerState.deadline) { el.style.display = 'none'; return; }
  const left = Math.max(0, Math.ceil((timerState.deadline - Date.now()) / 1000));
  el.style.display = '';
  el.className = 'gf-gauge' + (left <= 5 ? ' urgent' : '');
  el.innerHTML = `<span class="tt-fill" style="width:${(left / 15) * 100}%"></span><span class="tt-num">${left}s</span>`;
}
$('#roomInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#joinBtn').click(); });
function showHomeError(msg) { $('#homeError').textContent = msg; }

/* ---------------- lobby ---------------- */
$('#readyBtn').onclick = () => socket.emit('toggleReady');
$('#startBtn').onclick = () => socket.emit('startGame', {}, (res) => { if (!res?.ok) toast(res?.error || '시작 불가'); });
$('#teamCheck').onchange = () => socket.emit('setTeamMode', { on: $('#teamCheck').checked });
$('#leaveBtn').onclick = () => socket.emit('leaveRoom');
$('#gameLeaveBtn').onclick = () => showConfirm('게임 나가기', '정말 게임에서 나가시겠습니까? (진행 중인 게임은 패배 처리될 수 있습니다)', () => socket.emit('leaveRoom'));
$('#copyCode').onclick = () => navigator.clipboard?.writeText(lobby?.id || '').then(() => toast('코드를 복사했어요!'));

socket.on('lobby', (data) => { lobby = data; me.id = socket.id; if (!data.inGame) { show('lobby'); renderLobby(); } });
socket.on('left', () => { show('home'); lobby = null; state = null; tut.end(); });

function renderLobby() {
  $('#roomCode').textContent = lobby.id;
  const list = $('#memberList'); list.innerHTML = '';
  for (const m of lobby.members) {
    const li = document.createElement('li');
    const isHost = m.id === lobby.hostId;
    const teamTag = m.team ? `<span class="tag team team${m.team}">${m.team}팀</span>` : '';
    li.innerHTML = `<span class="avatar">${escapeHtml(m.name[0] || '?')}</span>
      <span class="mname">${escapeHtml(m.name)}${m.id === socket.id ? ' (나)' : ''}</span>${teamTag}
      ${isHost ? '<span class="tag host">방장</span>' : (m.ready ? '<span class="tag ready">준비완료</span>' : '<span class="tag wait">대기중</span>')}`;
    list.appendChild(li);
  }
  const amHost = lobby.hostId === socket.id;
  $('#startBtn').style.display = amHost ? '' : 'none';
  $('#readyBtn').style.display = amHost ? 'none' : '';
  $('#teamRow').style.display = amHost ? 'flex' : 'none';
  $('#teamCheck').checked = !!lobby.teamMode;
  const meMember = lobby.members.find((m) => m.id === socket.id);
  $('#readyBtn').textContent = meMember?.ready ? '준비 취소' : '준비';
  const enough = lobby.members.length >= 2;
  $('#startBtn').disabled = !enough;
  $('#lobbyHint').textContent = enough ? (amHost ? '모두 모였으면 게임을 시작하세요!' : '방장이 시작하기를 기다리는 중…') : '최소 2명이 필요합니다. 친구를 초대하세요!';
}

/* ---------------- game ---------------- */
let lastFxN = 0;
socket.on('game', (snap) => {
  state = snap;
  me.id = socket.id;
  if (lobby) lobby.inGame = true;
  if (!(snap.pending && snap.pending.isMine)) defenseSel = [];  // 방어 차례가 아니면 선택 초기화
  show('game');
  if (tut.pending) tut.startNow();
  renderGame();
  if (snap.combat && snap.combat.n !== lastCombatN) { lastCombatN = snap.combat.n; showCombatResult(snap.combat); }
  if (snap.play && snap.play.n !== lastPlayN) { lastPlayN = snap.play.n; showPlayBanner(snap.play); }
  if (snap.event && snap.event.n !== lastEventN) { lastEventN = snap.event.n; showPhenomenon(snap.event); }
  playFx(snap.fx);
  handleDefensePrompt();
  handleGameOver();
  // 차례/승패 효과음
  if (snap.phase === 'playing' && !snap.pending && snap.currentTurnId === socket.id && _lastTurnId !== socket.id) sfx('client_turn');
  _lastTurnId = (snap.phase === 'playing' && !snap.pending) ? snap.currentTurnId : _lastTurnId;
  if (snap.phase === 'finished' && !_overSounded) { _overSounded = true; const me2 = myPlayer(); sfx(me2 && snap.winnerTeam != null && me2.team === snap.winnerTeam ? 'winner' : 'game_win'); }
  if (snap.phase === 'playing') _overSounded = false;
});
let _lastTurnId = null, _overSounded = false;

function imgChip(key, emoji, extra = '') {
  const img = key ? `<img src="img/cards/${key}.png" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()">` : '';
  return `<span class="img-chip ${extra}"><span class="ic-emoji">${emoji}</span>${img}</span>`;
}

let lastPlayN = 0;
function showPlayBanner(play) {
  const b = document.createElement('div');
  b.className = 'play-banner';
  const isAtk = play.ctype === 'weapon' || play.ctype === 'magic';
  const stat = isAtk ? `<span class="pb-pow el-${play.element}">공격 ${play.power}</span>` : '';
  b.innerHTML = `${imgChip(play.art || play.key, play.emoji, 'big')}
    <span class="pb-body"><b>${escapeHtml(play.name)}</b> 님이 <b>${escapeHtml(play.cardName)}</b> 사용 ${stat}
    <span class="pb-desc">${escapeHtml(play.desc || '')}</span></span>`;
  document.body.appendChild(b);
  setTimeout(() => b.classList.add('out'), 1900);
  setTimeout(() => b.remove(), 2300);
}

let lastEventN = 0;
function showPhenomenon(ev) {
  const good = ev.kind === 'heal';
  const b = document.createElement('div');
  b.className = 'event-banner ' + (good ? 'good' : 'bad');
  const title = ev.source === 'mystery' ? `🎱 행성 미스터리 · ${escapeHtml(ev.name)}` : `🌪️ ${escapeHtml(ev.name)}`;
  b.innerHTML = `<span class="ev-emoji">${ev.emoji}</span>
    <span><b>${title}</b><br><span class="eb-detail">${escapeHtml(ev.effect || ev.msg || '')}</span></span>`;
  document.body.appendChild(b);
  setTimeout(() => b.classList.add('out'), 2600);
  setTimeout(() => b.remove(), 3000);
  shake(true);
  sfx('mystery');
}

function showEffectBanner(emoji, title, detail, kind) {
  const b = document.createElement('div');
  b.className = 'effect-banner ' + (kind === 'good' ? 'good' : 'bad');
  b.innerHTML = `<span class="eb-emoji">${emoji}</span><span><b>${escapeHtml(title)}</b><br><span class="eb-detail">${escapeHtml(detail)}</span></span>`;
  document.body.appendChild(b);
  setTimeout(() => b.classList.add('out'), 1800);
  setTimeout(() => b.remove(), 2200);
}

function renderGame() {
  renderTurnBanner();
  updateCombat();
  renderArena();
  renderControls();
  renderPlayedBox();
  renderAbilities();
  renderCommandTray();
  renderHand();
  renderActionBar();
  renderLog();
  tut.check();
}

// 현재 선택된 손패 인덱스 집합 (손패에서 "떠오른" 카드)
function liftedSet() {
  const s = new Set();
  if (state.pending && state.pending.isMine) { defenseSel.forEach((i) => s.add(i)); return s; }
  if (selectedCard !== null) { s.add(selectedCard); comboAddons.forEach((i) => s.add(i)); }
  return s;
}

// 명령 트레이: 고른 카드가 손패에서 떠올라 여기 모이고, OK로 확정 (원작 방식)
function renderCommandTray() {
  let tray = $('#commandTray');
  if (!tray) { tray = document.createElement('div'); tray.id = 'commandTray'; tray.className = 'command-tray'; $('#hand').before(tray); }
  const mp = myPlayer();
  tray.innerHTML = '';
  if (!mp || !mp.alive || state.phase === 'finished') { tray.style.display = 'none'; return; }
  const defenseMode = !!(state.pending && state.pending.isMine);

  let sel = [];
  if (defenseMode) sel = defenseSel.map((i) => ({ card: mp.hand[i], idx: i })).filter((x) => x.card);
  else if (selectedAbility) { const d = CARD_DICT[selectedAbility]; if (d) sel = [{ card: d, ability: selectedAbility }]; }
  else if (selectedCard !== null && mp.hand[selectedCard]) sel = [{ card: mp.hand[selectedCard], idx: selectedCard }, ...comboAddons.map((i) => ({ card: mp.hand[i], idx: i, addon: true })).filter((x) => x.card)];

  if (!sel.length) { tray.style.display = 'none'; return; }
  tray.style.display = 'flex';

  for (const s of sel) {
    const t = document.createElement('div');
    t.className = 'ct-card';
    const src = `img/cards/${s.card.art || s.card.key}.png`;
    t.innerHTML = `<div class="ct-pic"><span class="ct-emoji">${s.card.emoji}</span><img src="${src}" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()"></div><div class="ct-name">${escapeHtml(s.card.name)}</div>`;
    t.title = '되돌리기';
    t.onclick = () => {
      if (defenseMode) toggleDefense(s.idx);
      else if (s.ability) { selectedAbility = null; renderGame(); }
      else if (s.addon) toggleCombo(s.idx);
      else { selectedCard = null; comboAddons = []; unpinCardInfo(); renderGame(); }
    };
    tray.appendChild(t);
  }
  const hint = document.createElement('span');
  hint.className = 'ct-hint';
  hint.textContent = commandHint();
  const ok = document.createElement('button');
  ok.className = 'ct-ok';
  ok.textContent = 'OK';
  ok.onclick = confirmCommand;
  tray.append(hint, ok);
}

// OK 가 가리키는 안내문
function commandHint() {
  const mp = myPlayer();
  if (state.pending && state.pending.isMine) {
    if (state.pending.kind === 'trade') return '거래를 반사합니다';
    const sel = defenseSel.map((i) => mp.hand[i]).filter(Boolean);
    if (sel.some(isSpecialDef)) return '특수 방어';
    const block = sel.filter((c) => c.defenseKind === 'DFS').reduce((s, c) => s + (c.def || 0), 0);
    return `방어 ${block} → 남는 피해 ${Math.max(0, (state.pending.damage || 0) - block)}`;
  }
  if (selectedAbility) { const d = CARD_DICT[selectedAbility]; return d?.attackKind === 'ATK' ? '공격할 상대를 클릭 또는 OK' : '자신에게 사용'; }
  const card = selectedCard !== null ? mp.hand[selectedCard] : null;
  if (!card) return '';
  const role = cardRole(card);
  if (role === 'attack') return '공격할 상대를 클릭 또는 OK';
  if (role === 'enemyUse' || role === 'tradeTarget') return '대상을 클릭 또는 OK';
  if (role === 'exchange') return 'OK로 환전 설정';
  return 'OK로 사용';
}

// OK 확정 — 원작의 명령 확정과 동일하게 동작
function confirmCommand() {
  const mp = myPlayer();
  if (!mp) return;
  if (state.pending && state.pending.isMine) {
    const isTrade = state.pending.kind === 'trade';
    if (isTrade) { if (defenseSel.length) { const i = defenseSel[0]; defenseSel = []; def({ type: 'reflect', cardIndex: i }); } return; }
    if (defenseSel.length) { const ids = defenseSel.slice(); defenseSel = []; unpinCardInfo(); def({ type: 'defend', cardIndexes: ids }); }
    return;
  }
  if (!isMyTurn()) return;
  const enemies = state.players.filter((p) => p.alive && p.id !== socket.id && p.team !== mp.team);
  const others = state.players.filter((p) => p.alive && p.id !== socket.id);
  if (selectedAbility) {
    const d = CARD_DICT[selectedAbility];
    if (d?.attackKind === 'ATK') { if (enemies.length === 1) useOnTarget(enemies[0].id); else toast('공격할 상대를 클릭하세요.'); }
    else castAbilitySelf(selectedAbility);
    return;
  }
  if (selectedCard === null) return;
  const card = mp.hand[selectedCard]; const role = cardRole(card);
  if (role === 'attack' || role === 'enemyUse') { if (enemies.length === 1) useOnTarget(enemies[0].id); else toast('공격할 상대를 클릭하세요.'); return; }
  if (role === 'tradeTarget') { if (others.length === 1) useOnTarget(others[0].id); else toast('거래할 상대를 클릭하세요.'); return; }
  if (role === 'exchange') { const i = selectedCard; selectedCard = null; unpinCardInfo(); openExchange(i); return; }
  const idx = selectedCard; selectedCard = null; unpinCardInfo(); act({ type: 'use', cardIndex: idx });
}

// 중앙 컨트롤(기도하기)·좌상단 칸·푸터 갱신
function renderControls() {
  const foot = $('#footName'); if (foot) foot.textContent = me.name || '';
  // 좌상단: 현재 차례인 사람 칸
  const cm = $('#cmderPill');
  if (cm) {
    const pillFor = (p) => `<span class="co-pill${p.id === socket.id ? ' me' : ''}"><span class="pdot"></span>${escapeHtml(p.name)}${p.id === socket.id ? ' (나)' : ''}</span>`;
    if (state.phase === 'playing' && state.pending) {
      // 공격 순서: 공격자 → 대상
      const a = state.players.find((p) => p.id === state.pending.attackerId);
      const d = state.players.find((p) => p.id === state.pending.targetId);
      if (a && d) { cm.innerHTML = `${pillFor(a)}<span class="co-arrow">➜</span>${pillFor(d)}`; cm.classList.add('order'); cm.style.display = ''; }
      else cm.style.display = 'none';
    } else {
      const cur = state.players.find((p) => p.id === state.currentTurnId);
      cm.classList.remove('order');
      cm.innerHTML = cur ? `<span class="pdot"></span><span class="cm-name">${escapeHtml(cur.name)}${cur.id === socket.id ? ' (나)' : ''}</span>` : '';
      cm.style.display = cur && state.phase === 'playing' ? '' : 'none';
    }
  }
  const pray = $('#prayBtn');
  if (pray) {
    const mp = myPlayer();
    const myTurn = isMyTurn() && !state.pending && mp && mp.alive;
    const hasWeapon = (mp?.hand || []).some((c) => c.type === 'weapon' && c.attackKind === 'ATK' && !c.attackExtra);
    pray.disabled = !myTurn || hasWeapon; // 항상 보이되 불가하면 비활성(원작처럼)
    pray.title = !myTurn ? '내 차례가 아닙니다' : hasWeapon ? '무기가 있을 때는 기도할 수 없습니다' : '차례를 넘기고 카드를 보충합니다';
  }
  const mb = $('#miracleBtn');
  if (mb) { const mp = myPlayer(); mb.classList.toggle('has', !!(mp && mp.magics && mp.magics.length)); }
}

let combatShowUntil = 0;
let lastCombatN = 0;

function cbCard(key, emoji, name, label, color) {
  return `<div class="cb-card" style="--ec:${color}">${imgChip(key, emoji, 'cb-img')}
    <div class="cb-cname">${escapeHtml(name)}</div><div class="cb-clabel" style="color:${color}">${label}</div></div>`;
}
function cbWait(text) { return `<div class="cb-wait">${text}</div>`; }
function cbSide(name, isMe, cardsHtml, role, cls) {
  return `<div class="cb-side ${cls}"><div class="cb-pill ${cls}">${escapeHtml(name || '')}${isMe ? ' (나)' : ''}</div>
    <div class="cb-cards">${cardsHtml}</div><div class="cb-role ${cls}">${role}</div></div>`;
}

function updateCombat() {
  const el = $('#combatBanner');
  const p = state.pending;
  if (p && p.kind === 'attack') {
    // 공격 대기 중엔 좌상단 명령 박스(#playedBox)가 표시 — 큰 VS 배너는 띄우지 않음
    if (Date.now() >= combatShowUntil) el.className = 'combat-banner';
    return;
  }
  if (p && p.kind === 'trade') {
    const a = state.players.find((x) => x.id === (p.tradeType === 'sell' ? p.receiverId : p.payerId));
    const t = state.players.find((x) => x.id === p.targetId);
    const left = cbSide(a?.name, a?.id === socket.id, cbCard(null, p.cardEmoji, p.cardName, p.tradeType === 'sell' ? '판매 강요' : '구매 제안', '#d97f15'), '거래', 'atk');
    const right = cbSide(t?.name, t?.id === socket.id, cbWait('🤝 수락/반사 선택 중…'), '응답', 'def');
    el.className = 'combat-banner show attack';
    el.innerHTML = left + '<div class="cb-vs">🤝</div>' + right;
    return;
  }
  if (Date.now() >= combatShowUntil) el.className = 'combat-banner';
}

function showCombatResult(cb) {
  const el = $('#combatBanner');
  const atkP = state.players.find((p) => p.id === cb.attackerId);
  const defP = state.players.find((p) => p.id === cb.defenderId);
  const c = ELEMENT_COLOR[cb.element] || '#888';
  let defCard, kind;
  if (cb.mode === 'shield') {
    kind = cb.damage > 0 ? 'hit' : 'block';
    defCard = cbCard(cb.defArt || cb.defKey, cb.defEmoji, cb.defName, `방어 ${cb.blocked} → 피해 ${cb.damage}`, kind === 'block' ? '#1fc591' : '#ff5b73');
  } else if (cb.mode === 'reflect') {
    kind = 'reflect'; defCard = cbCard(cb.defArt || cb.defKey, cb.defEmoji, cb.defName, `반사 ${cb.reflected}`, '#a86bff');
  } else if (cb.mode === 'block') {
    kind = 'block'; defCard = cbCard(cb.defArt || cb.defKey, cb.defEmoji, cb.defName, `완전 무효 (피해 0)`, '#1fc591');
  } else if (cb.mode === 'counter') {
    kind = 'reflect'; defCard = cbCard(cb.defArt || cb.defKey, cb.defEmoji, cb.defName, `반격! (피해 ${cb.damage})`, '#ff9f1c'); sfx('counter');
  } else {
    kind = 'hit'; defCard = cbCard(null, '🛑', '그대로 맞음', `피해 ${cb.damage}`, '#ff5b73');
  }
  const left = cbSide(atkP?.name || cb.attackerName, atkP?.id === socket.id, cbCard(cb.atkArt || cb.atkKey, cb.atkEmoji, cb.atkName, `공격 ${cb.atkPower}`, c), '공격', 'atk');
  const right = cbSide(defP?.name || cb.defenderName, defP?.id === socket.id, defCard, '방어', 'def');
  el.className = `combat-banner show result ${kind}`;
  el.innerHTML = left + '<div class="cb-vs">⚔️</div>' + right;
  combatShowUntil = Date.now() + 3600;
}

function isMyTurn() { return state && state.currentTurnId === socket.id && state.phase === 'playing'; }
function myPlayer() { return state?.players.find((p) => p.id === socket.id); }

function renderTurnBanner() {
  const banner = $('#turnBanner');
  const cur = state.players.find((p) => p.id === state.currentTurnId);
  if (state.phase === 'finished') { banner.textContent = '⚔️ 결투 종료'; banner.classList.remove('myturn'); return; }
  if (state.pending) {
    const tgt = state.players.find((p) => p.id === state.pending.targetId);
    banner.textContent = `⏳ ${tgt?.name || ''} 의 응답을 기다리는 중…`;
    banner.classList.remove('myturn'); return;
  }
  if (isMyTurn()) { banner.textContent = '🔥 당신의 차례! 공격하거나 아이템을 사용하세요.'; banner.classList.add('myturn'); }
  else { banner.textContent = `${cur?.name || '???'} 님의 차례입니다.`; banner.classList.remove('myturn'); }
}

function renderArena() {
  const arena = $('#arena');
  arena.innerHTML = '';
  const me2 = myPlayer();
  const selCard = selectedCard !== null ? me2?.hand[selectedCard] : null;
  const targetingEnemy = isMyTurn() && !state.pending && ((selCard && ['attack', 'enemyUse', 'tradeTarget'].includes(cardRole(selCard))) || (selectedAbility && CARD_DICT[selectedAbility]?.attackKind === 'ATK'));

  // 원작 배치: 상대는 위쪽 줄, 나는 아래쪽
  const others = state.players.filter((p) => p.id !== socket.id);
  const top = document.createElement('div'); top.className = 'arena-top';
  for (const p of others) top.appendChild(buildPCard(p, me2, selCard, targetingEnemy));
  arena.appendChild(top);
  if (me2) {
    const bottom = document.createElement('div'); bottom.className = 'arena-me';
    bottom.appendChild(buildPCard(me2, me2, selCard, targetingEnemy));
    arena.appendChild(bottom);
  }
}

function buildPCard(p, me2, selCard, targetingEnemy) {
  const div = document.createElement('div');
  div.className = 'ppill';
  div.dataset.pid = p.id;
  if (p.id === state.currentTurnId && state.phase === 'playing') div.classList.add('turn');
  if (p.id === socket.id) div.classList.add('me');
  if (!p.alive) div.classList.add('dead');
  if (p.team === 1 || p.team === 2) div.classList.add('team' + p.team);

  const role = selCard ? cardRole(selCard) : null;
  const sameTeam = me2 && p.team === me2.team;
  let targetable = targetingEnemy && p.alive && p.id !== socket.id;
  if (targetable && role === 'attack' && sameTeam) targetable = false;
  if (targetable && role === 'enemyUse' && sameTeam) targetable = false;
  if (targetable) { div.classList.add('targetable'); div.onclick = () => useOnTarget(p.id); }

  const badges = [];
  if (p.assistant) badges.push(`<span class="pstat-ic" title="지원자"><img class="planet-ico" src="img/assistant/${p.assistant.type.toLowerCase()}.png" onerror="this.remove()">${p.assistant.hp}</span>`);
  if (p.disease) badges.push(`<img class="status-ico" title="${DISEASE_INFO[p.disease]?.label}" src="img/status/${p.disease.toLowerCase()}.png" onerror="this.replaceWith('${DISEASE_INFO[p.disease]?.emoji}')">`);
  for (const h of (p.harms || [])) badges.push(`<img class="status-ico" title="${HARM_INFO[h]?.label}" src="img/status/${h.toLowerCase()}.png" onerror="this.replaceWith('${HARM_INFO[h]?.emoji}')">`);
  if ((p.magicCount || 0) > 0) badges.push(`<span class="pstat-ic" title="습득 기술">📜${p.magicCount}</span>`);

  div.innerHTML = `
    <span class="pdot"></span>
    <span class="pname">${escapeHtml(p.name)}${p.id === socket.id ? ' (나)' : ''}</span>
    <span class="pstatus">${badges.join('')}</span>
    <span class="pstats"><span class="ps">HP <b>${p.hp}</b></span><span class="ps">MP <b>${p.mp}</b></span><span class="ps">₩ <b>${p.yen}</b></span></span>
    <span class="phand" title="손패">🂠${p.handCount}</span>`;
  return div;
}

// 낸 카드(명령) 박스 — 원작처럼 좌상단에 표시
function renderPlayedBox() {
  const el = $('#playedBox');
  if (!el) return;
  const p = state.pending;
  if (!p || p.kind !== 'attack') { el.style.display = 'none'; return; }
  el.style.display = '';
  const src = `img/cards/${p.cardArt || p.cardKey}.png`;
  el.innerHTML = `
    <div class="pbx-pic"><span class="pbx-emoji">${p.cardEmoji || '🃏'}</span>${(p.cardArt || p.cardKey) ? `<img src="${src}" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()">` : ''}</div>
    <div class="pbx-body">
      <div class="pbx-title">&lt;${escapeHtml(p.cardName)}&gt;</div>
      <div class="pbx-row">${attrIcon(p.element)}<span class="pbx-nm">${escapeHtml(p.cardName)}</span><span class="pbx-tag">공격 ${p.damage} ${ELEMENT_LABEL[p.element] || '무'}</span></div>
    </div>`;
}

/* 습득한 마법(일으킨 기적) — 원작처럼 박스 형태 */
function renderAbilities() {
  let row = $('#abilities');
  if (!row) { row = document.createElement('div'); row.id = 'abilities'; row.className = 'abilities'; $('#hand').before(row); }
  const mp = myPlayer();
  row.innerHTML = '';
  if (!mp || !mp.alive || !(mp.magics && mp.magics.length)) { row.style.display = 'none'; row.dataset.has = '0'; return; }
  row.style.display = 'flex'; row.dataset.has = '1';
  const label = document.createElement('span'); label.className = 'ab-label'; label.textContent = '✷ 일으킨 기적';
  row.appendChild(label);
  const myTurn = isMyTurn() && !state.pending;
  for (const key of mp.magics) {
    const def = CARD_DICT[key];
    if (!def) continue;
    const box = document.createElement('button');
    const affordable = (mp.mp ?? 0) >= (def.mp || 0);
    box.className = 'mira-box' + (selectedAbility === key ? ' selected' : '') + (!affordable ? ' nomp' : '');
    box.title = `${def.name} — ${def.desc}`;
    box.innerHTML = `<div class="mb-pic"><span>${def.emoji}</span><img src="img/cards/${def.art || def.key}.png" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()"></div>
      <div class="mb-body"><div class="mb-name">&lt;${escapeHtml(def.name)}&gt;</div>
      <div class="mb-row">${attrIcon(def.element)}<span class="mb-nm">${escapeHtml(def.name)}</span><span class="mb-mp">소비 MP${def.mp || 0}</span></div></div>`;
    if (myTurn && affordable) box.onclick = () => {
      selectedAbility = selectedAbility === key ? null : key;
      selectedCard = null; comboAddons = [];
      if (selectedAbility && def.attackKind !== 'ATK') { castAbilitySelf(key); return; }
      renderGame();
    };
    else box.disabled = true;
    row.appendChild(box);
  }
}
function castAbilitySelf(key) { act({ type: 'castMagic', abilityKey: key }); selectedAbility = null; }

function categoryLabel(card) {
  const r = cardRole(card);
  switch (r) {
    case 'attack': { const b = card.type === 'magic' ? `마법${card.value}` : `공격${card.value}`; return card.hit ? `${card.hit}% ${b}` : b; }
    case 'combo': return card.attackExtra === 'DOUBLE_ATK' ? '×2' : card.attackExtra === 'WIDE_ATK' ? '광역화' : card.attackExtra === 'MAGIC_FREE' ? '무영창' : `+${card.value}`;
    case 'defense':
      if (card.defenseKind === 'DFS') return `방어${card.def}`;
      if (card.defenseKind === 'COUNTER') return '반격';
      if (card.defenseExtra.startsWith('REFLECT')) return '반사';
      if (card.defenseExtra.startsWith('FLICK')) return '튕김';
      if (card.defenseExtra.startsWith('BLOCK')) return '무효';
      if (card.defenseExtra === 'REMOVE_ATTRIBUTE') return '속성해제';
      return '방어';
    case 'selfUse': case 'enemyUse':
      if (card.attackKind === 'INCREASE_HP') return `회복${card.value}`;
      if (card.attackKind === 'INCREASE_MP') return `MP${card.value}`;
      if (card.attackKind === 'INCREASE_YEN' || card.attackKind === 'SCATTER_YEN') return `돈${card.value}`;
      if (card.attackKind === 'ADD_HARM') return '상태이상';
      if (card.attackKind === 'SET_ASSISTANT') return '소환';
      if (card.attackKind === 'MYSTERY') return '미스터리';
      if (card.attackKind === 'ABSORB_YEN') return `징수${card.value}`;
      if (card.attackExtra === 'PESTLE') return '절굿';
      return '사용';
    case 'exchange': return '환전';
    case 'tradeTarget': return card.attackKind === 'BUY' ? '구매' : '판매';
    case 'passive': return card.attackExtra === 'REVIVE' ? '부활' : card.attackExtra === 'MORTAR' ? '절구' : card.attackExtra === 'DYING_ATTACK' ? '단말마' : '소지';
    default: return '';
  }
}

const SORT_RANK = { attack: 0, combo: 1, defense: 2, selfUse: 3, enemyUse: 3, exchange: 4, tradeTarget: 4, passive: 5 };

function buildSlot(card, idx, opts = {}) {
  const node = document.createElement('div');
  const hitCls = card.hit >= 50 ? ' hit-high' : card.hit > 0 ? ' hit-low' : '';
  node.className = `slot type-${card.type} elb-${card.element} role-${cardRole(card)}${hitCls}` + (opts.selected ? ' selected' : '') + (opts.disabled ? ' disabled' : '');
  node.dataset.idx = idx;
  node.title = `${card.name} — ${card.desc}`;
  const pic = document.createElement('div'); pic.className = 'slot-pic';
  const emoji = document.createElement('span'); emoji.className = 'slot-emoji'; emoji.textContent = card.emoji; pic.appendChild(emoji);
  const img = new Image(); img.className = 'slot-img'; img.src = `img/cards/${card.art || card.key}.png`;
  img.onload = () => pic.classList.add('has-img'); img.onerror = () => img.remove(); pic.appendChild(img);
  const label = document.createElement('div'); label.className = `slot-label el-${card.element}`; label.textContent = categoryLabel(card);
  node.append(pic, label);
  // 속성 아이콘 (좌상단)
  if (card.element && card.element !== 'neutral' && ATTR_FILE[card.element]) {
    const ai = new Image(); ai.className = 'slot-attr'; ai.src = `img/attr/${ATTR_FILE[card.element]}.png`; ai.onerror = () => ai.remove(); node.appendChild(ai);
  }
  // 공격/방어 태그 (우상단)
  const role = cardRole(card);
  if (role === 'attack' || role === 'combo' || role === 'defense') {
    const tag = new Image(); tag.className = 'slot-tag';
    tag.src = `img/item/${role === 'defense' ? 'tag_defense' : 'tag_attack'}.png`;
    tag.onerror = () => tag.remove(); node.appendChild(tag);
  }
  if (card.type === 'magic' && card.mp) { const mpb = document.createElement('span'); mpb.className = 'slot-mp'; mpb.innerHTML = `소비<br>MP${card.mp}`; node.appendChild(mpb); }
  node.addEventListener('mouseenter', () => showCardInfo(card));
  node.addEventListener('mouseleave', hideCardInfo);
  return node;
}

/* ---------------- card detail panel ---------------- */
const TYPE_LABEL = { weapon: '무기', magic: '마법', protector: '방어구', sundry: '잡화', trade: '거래' };
function statText(card) {
  let s = '';
  if (card.attackKind === 'ATK' && (card.type === 'weapon' || card.type === 'magic')) s += ` · 공격 ${card.value}`;
  if (card.type === 'magic' && card.mp) s += ` · MP ${card.mp}`;
  if (card.def) s += ` · 방어 ${card.def}`;
  if (card.attackKind === 'INCREASE_HP') s += ` · 회복 ${card.value}`;
  if (card.hit) s += ` · 명중 ${card.hit}%`;
  if (card.price != null) s += ` · 가격 ${card.price}`;
  return s;
}
let pinnedCard = null;
function renderCardInfo(card) {
  const el = $('#cardInfo');
  el.innerHTML = `<div class="ci-pic"><span class="ci-emoji">${card.emoji}</span><img src="img/cards/${card.art || card.key}.png" onload="this.parentNode.classList.add('has-img')" onerror="this.remove()"></div>
    <div class="ci-body"><div class="ci-name el-${card.element}">${escapeHtml(card.name)}</div>
    <div class="ci-meta">${TYPE_LABEL[card.type] || ''} · ${ELEMENT_LABEL[card.element] || ''} 속성${statText(card)}</div>
    <div class="ci-desc">${escapeHtml(card.desc || '')}</div></div>`;
  el.classList.add('show');
}
function showCardInfo(card) { renderCardInfo(card); }
function hideCardInfo() { if (pinnedCard) renderCardInfo(pinnedCard); else $('#cardInfo').classList.remove('show'); }
function pinCardInfo(card) { pinnedCard = card; renderCardInfo(card); }
function unpinCardInfo() { pinnedCard = null; $('#cardInfo').classList.remove('show'); }

/* ---------------- card album ---------------- */
let albumCache = null;
const ALBUM_GROUPS = [
  ['weapon', '⚔️ 무기'], ['magic', '🔮 마법'], ['protector', '🛡️ 방어구'], ['sundry', '🧪 잡화'], ['trade', '💱 거래'],
];
async function openAlbum() {
  const modal = $('#albumModal'); modal.classList.add('show');
  const grid = $('#albumGrid');
  if (!albumCache) {
    grid.innerHTML = '<p class="muted">불러오는 중…</p>';
    try { albumCache = await (await fetch('/api/cards')).json(); for (const c of albumCache) CARD_DICT[c.key] = c; }
    catch { grid.innerHTML = '<p class="error">카드 목록을 불러오지 못했습니다.</p>'; return; }
  }
  grid.innerHTML = '';
  for (const [type, title] of ALBUM_GROUPS) {
    const cards = albumCache.filter((c) => c.type === type);
    if (!cards.length) continue;
    const section = document.createElement('div'); section.className = 'album-section';
    const h = document.createElement('h3'); h.textContent = `${title} (${cards.length})`; section.appendChild(h);
    const row = document.createElement('div'); row.className = 'album-row';
    for (const card of cards) row.appendChild(buildSlot(card, -1, { disabled: true }));
    section.appendChild(row); grid.appendChild(section);
  }
}
$('#albumBtn').onclick = openAlbum;
$('#albumFab').onclick = openAlbum;
$('#albumClose').onclick = () => $('#albumModal').classList.remove('show');
$('#albumModal').addEventListener('click', (e) => { if (e.target === $('#albumModal')) $('#albumModal').classList.remove('show'); });

/* ---------------- KR ranking ---------------- */
function medal(i) { return i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}`; }
async function openRanking() {
  const modal = $('#rankModal'); modal.classList.add('show');
  const body = $('#rankBody'); body.innerHTML = '<p class="muted">불러오는 중…</p>';
  let list;
  try { list = await (await fetch('/api/ranking')).json(); } catch { body.innerHTML = '<p class="error">랭킹을 불러오지 못했습니다.</p>'; return; }
  if (!list.length) { body.innerHTML = '<p class="muted">아직 랭킹 기록이 없습니다. 랭킹전을 플레이해보세요!</p>'; return; }
  const rows = list.map((r, i) => `<tr class="${r.name === me.name ? 'me' : ''}"><td class="rk">${medal(i)}</td><td class="nm">${escapeHtml(r.name)}</td><td class="kr">${r.kr}</td><td class="wl">${r.wins}승 ${r.losses}패</td></tr>`).join('');
  body.innerHTML = `<table class="rank-table"><thead><tr><th>순위</th><th>이름</th><th>KR</th><th>전적</th></tr></thead><tbody>${rows}</tbody></table>`;
}
$('#rankBtn').onclick = openRanking;
$('#rankClose').onclick = () => $('#rankModal').classList.remove('show');
$('#rankModal').addEventListener('click', (e) => { if (e.target === $('#rankModal')) $('#rankModal').classList.remove('show'); });

/* ---------------- tutorial ---------------- */
const TUT_STEPS = [
  { text: '튜토리얼에 오신 걸 환영합니다! 🎉 훈련봇과 한 판 하며 배워봅시다.', manual: true },
  { text: '위쪽이 결투자들이에요. 각자 ❤️HP · 💧MP · 🪙돈을 가집니다. HP가 0이 되면 탈락!', manual: true },
  { text: '내 차례예요. 아래 손패에서 ⚔️ 무기나 🔮 마법 카드를 하나 클릭해 보세요.', hint: '👇 손패의 카드를 클릭', auto: () => selectedCard !== null },
  { text: '효과가 오른쪽 아래에 떴죠? 이제 위쪽 상대를 클릭해 공격하세요!', hint: '👆 상대를 클릭', auto: () => state?.pending && state.pending.attackerId === socket.id },
  { text: '공격이 날아갑니다! 봇이 막거나 반사하거나 그대로 맞아요.', manual: true },
  { text: '내가 공격받으면, 손패의 방어구를 고르거나 "그대로 맞기"를 누릅니다. 마법은 한 번 쓰면 📜기술로 습득돼 MP만 있으면 다시 쓸 수 있어요!', manual: true },
  { text: '이제 끝! 자유롭게 플레이하세요. 헷갈리면 ❓ 버튼을 누르세요. 행운을 빌어요! 🍀', manual: true, last: true },
];
const tut = {
  active: false, step: 0, pending: false,
  begin() { this.pending = true; },
  startNow() { this.active = true; this.pending = false; this.step = 0; this.render(); },
  render() {
    if (!this.active) { $('#coach').style.display = 'none'; return; }
    const s = TUT_STEPS[this.step];
    $('#coach').style.display = 'block';
    $('#coachText').textContent = s.text;
    $('#coachHint').textContent = s.auto ? (s.hint || '직접 해보세요') : '';
    $('#coachNext').style.display = s.auto ? 'none' : '';
    $('#coachNext').textContent = s.last ? '완료 ✓' : '다음 ▶';
  },
  next() { if (TUT_STEPS[this.step]?.last) { this.end(); return; } this.step = Math.min(this.step + 1, TUT_STEPS.length - 1); this.render(); },
  check() { if (this.active && TUT_STEPS[this.step]?.auto?.()) this.next(); },
  end() { this.active = false; this.pending = false; $('#coach').style.display = 'none'; },
};
$('#coachNext').onclick = () => tut.next();
$('#coachSkip').onclick = () => tut.end();
$('#tutorialBtn').onclick = () => socket.emit('startTraining', {}, (res) => { if (res?.ok) tut.begin(); else showHomeError(res?.error || '튜토리얼 시작 실패'); });

/* ---------------- help ---------------- */
function openHelp() { $('#helpModal').classList.add('show'); }
$('#helpBtn').onclick = openHelp;
$('#helpFab').onclick = openHelp;
$('#helpClose').onclick = () => $('#helpModal').classList.remove('show');
$('#helpModal').addEventListener('click', (e) => { if (e.target === $('#helpModal')) $('#helpModal').classList.remove('show'); });
if (!localStorage.getItem('ad_seen_help2')) { localStorage.setItem('ad_seen_help2', '1'); setTimeout(openHelp, 400); }

/* ranked result */
let lastRanked = null;
socket.on('rankedResult', ({ results }) => { lastRanked = results; renderOverRanked(); });
function renderOverRanked() {
  const el = $('#overRanked');
  if (!lastRanked) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const rows = lastRanked.map((r) => { const sign = r.delta >= 0 ? `+${r.delta}` : `${r.delta}`; return `<div class="rc ${r.delta >= 0 ? 'up' : 'down'}"><b>${escapeHtml(r.name)}</b> <span>${sign} KR</span> → <b>${r.kr}</b></div>`; }).join('');
  el.innerHTML = `<div class="ranked-title">🏆 랭킹전 결과</div>${rows}`;
  el.style.display = 'block';
}

/* ---------------- hand ---------------- */
function renderHand() {
  const hand = $('#hand');
  const mp = myPlayer();
  hand.innerHTML = '';
  if (!mp || !mp.hand) return;
  if (!mp.alive) { hand.innerHTML = '<p class="muted">당신은 탈락했습니다. 관전 중…</p>'; return; }

  const defenseMode = !!(state.pending && state.pending.isMine);
  const myTurn = isMyTurn() && !state.pending;
  const baseCard = selectedCard !== null ? mp.hand[selectedCard] : null;
  const baseIsAttack = baseCard && cardRole(baseCard) === 'attack';

  const entries = mp.hand.map((card, idx) => ({ card, idx }))
    .sort((a, b) => (SORT_RANK[cardRole(a.card)] - SORT_RANK[cardRole(b.card)]) || ((b.card.value || 0) - (a.card.value || 0)));

  const lifted = liftedSet(); // 선택돼 명령 트레이로 떠오른 카드

  for (const { card, idx } of entries) {
    const isNew = card.uid != null && !seenUids.has(card.uid);
    const role = cardRole(card);

    // 선택된 카드는 손패에서 비워 보임 (원작처럼 위로 떠오름)
    if (lifted.has(idx)) {
      const e = document.createElement('div');
      e.className = 'slot lifted';
      e.onclick = () => { if (defenseMode) toggleDefense(idx); else if (idx === selectedCard) { selectedCard = null; comboAddons = []; renderGame(); } else toggleCombo(idx); };
      hand.appendChild(e);
      continue;
    }

    if (defenseMode) {
      const usable = defenseUsable(card, state.pending);
      const node = buildSlot(card, idx, { disabled: !usable, selected: defenseSel.includes(idx) });
      if (isNew) { seenUids.add(card.uid); node.classList.add('new'); }
      if (usable) { node.classList.add('defendable'); node.onclick = () => toggleDefense(idx); }
      hand.appendChild(node);
      continue;
    }

    if (role === 'combo') {
      const inCombo = comboAddons.includes(idx);
      const canAdd = myTurn && baseIsAttack;
      const node = buildSlot(card, idx, { disabled: !canAdd && !inCombo, selected: inCombo });
      if (inCombo) node.classList.add('defendable');
      if (isNew) { seenUids.add(card.uid); node.classList.add('new'); }
      if (canAdd || inCombo) node.onclick = () => toggleCombo(idx);
      hand.appendChild(node);
      continue;
    }

    const noMp = card.type === 'magic' && (mp.mp ?? 0) < (card.mp || 0);
    const usable = myTurn && !noMp && role !== 'passive' && role !== 'defense';
    const node = buildSlot(card, idx, { disabled: !usable, selected: selectedCard === idx });
    if (noMp) node.classList.add('nomp');
    if (role === 'passive') node.classList.add('passive');
    if (isNew) { seenUids.add(card.uid); node.classList.add('new'); }
    if (usable) node.onclick = () => { selectedCard = selectedCard === idx ? null : idx; selectedAbility = null; comboAddons = []; renderGame(); };
    hand.appendChild(node);
  }

  const cap = document.createElement('div');
  cap.className = 'hand-cap';
  cap.textContent = `손패 ${mp.hand.length} / 16`;
  hand.appendChild(cap);
}

/* ---------------- action bar ---------------- */
function renderActionBar() {
  const bar = $('#actionBar');
  bar.innerHTML = '';
  bar.classList.remove('defense-mode');
  if (state.phase === 'finished') return;

  // 방어 (확정은 명령 트레이의 OK)
  if (state.pending && state.pending.isMine) {
    bar.classList.add('defense-mode');
    const isTrade = state.pending.kind === 'trade';
    const info = document.createElement('span'); info.className = 'hint warn';
    if (isTrade) {
      const verb = state.pending.tradeType === 'sell' ? '판매 강요' : '구매 제안';
      info.innerHTML = `🤝 ${state.pending.cardEmoji} <b>${verb}</b> — 반사 방어구를 골라 OK, 또는 수락하세요.`;
      const accept = btn('✅ 수락', 'primary');
      accept.onclick = () => def({ type: 'accept' });
      bar.append(info, accept);
      return;
    }
    const atkEl = state.pending.element;
    const note = atkEl === 'dark' ? ' (暗: 피해 입으면 즉사!)' : atkEl === 'light' ? ' (光: 暗 방어구로만 막힘)' : '';
    info.innerHTML = `⚠️ ${state.pending.cardEmoji} <b>${escapeHtml(state.pending.cardName)}</b> ${state.pending.damage} (${attrIcon(atkEl)}${ELEMENT_LABEL[atkEl]})${note} — 방어구를 골라 OK, 또는 그대로 맞기`;
    const take = btn('🛡️ 그대로 맞기', 'primary');
    take.onclick = () => def({ type: 'take' });
    bar.append(info, take);
    return;
  }
  if (state.pending) { bar.innerHTML = '<span class="hint">전투 해결 중…</span>'; return; }
  if (!isMyTurn()) { bar.innerHTML = '<span class="hint">상대의 차례를 기다리는 중…</span>'; return; }

  if (selectedAbility) {
    const d = CARD_DICT[selectedAbility];
    const info = document.createElement('span'); info.className = 'hint';
    info.innerHTML = `📜 <b>${escapeHtml(d?.name || '')}</b> 기술 — ${d?.attackKind === 'ATK' ? '상대를 클릭 또는 OK' : 'OK로 사용'}`;
    bar.append(info);
    return;
  }
  if (selectedCard !== null) {
    const card = myPlayer().hand[selectedCard];
    if (card) pinCardInfo(card);
    const role = card ? cardRole(card) : null;
    const info = document.createElement('span'); info.className = 'hint';
    if (role === 'attack') {
      const addCards = comboAddons.map((i) => myPlayer().hand[i]).filter(Boolean);
      info.innerHTML = `🎯 <b>${escapeHtml(card.name)}</b>${comboAddons.length ? ` +${comboAddons.length}콤보` : ''} — ➕콤보 카드를 더 고르거나, 상대 클릭/OK`;
    } else info.innerHTML = `🃏 <b>${escapeHtml(card?.name || '')}</b> · ${escapeHtml(card?.desc || '')} — OK 또는 대상 클릭`;
    bar.append(info);
    return;
  }
  unpinCardInfo();
  const note = document.createElement('span'); note.className = 'hint';
  note.textContent = '카드를 골라 OK, 또는 무기가 없으면 기도하기로 차례를 넘기세요.';
  bar.appendChild(note);
}

function btn(text, cls) { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = text; return b; }

function useOnTarget(targetId) {
  // 습득 기술(공격 마법) 시전
  if (selectedAbility && CARD_DICT[selectedAbility]?.attackKind === 'ATK') {
    act({ type: 'castMagic', abilityKey: selectedAbility, targetId });
    selectedAbility = null; renderGame();
    return;
  }
  if (selectedCard === null) return;
  const card = myPlayer()?.hand[selectedCard];
  const role = card && cardRole(card);
  const idx = selectedCard;
  if (role === 'attack') {
    const addons = comboAddons.slice();
    act({ type: 'attack', cardIndex: idx, targetId, addons });
    selectedCard = null; comboAddons = []; unpinCardInfo(); renderGame();
    return;
  }
  if (role === 'enemyUse') {
    act({ type: 'use', cardIndex: idx, targetId });
    selectedCard = null; unpinCardInfo(); renderGame();
    return;
  }
  if (role === 'tradeTarget') {
    const tgt = state.players.find((p) => p.id === targetId);
    const verb = card.attackKind === 'BUY' ? '구매' : '판매';
    showConfirm(`${verb}하기`, `${escapeHtml(tgt?.name || '상대')} 님에게 ${verb}를 제안할까요?`, () => {
      act({ type: 'trade', cardIndex: idx, targetId });
      selectedCard = null; unpinCardInfo(); renderGame();
    });
    return;
  }
  selectedCard = null; unpinCardInfo();
}

/* generic confirm modal */
let confirmCb = null;
function showConfirm(title, text, onYes) {
  $('#confirmTitle').textContent = title;
  $('#confirmText').innerHTML = text;
  confirmCb = onYes;
  $('#confirmModal').classList.add('show');
}
$('#confirmYes').onclick = () => { $('#confirmModal').classList.remove('show'); const cb = confirmCb; confirmCb = null; cb && cb(); };
$('#confirmNo').onclick = () => { $('#confirmModal').classList.remove('show'); confirmCb = null; };

/* ---------------- exchange (환전) ---------------- */
let exchangeIdx = null;
function openExchange(idx) {
  exchangeIdx = idx;
  const m = myPlayer();
  $('#exTotal').textContent = `총합 ${m.hp + m.mp + m.yen} (HP ${m.hp} + MP ${m.mp} + 돈 ${m.yen})`;
  $('#exHp').value = m.hp; $('#exMp').value = m.mp; $('#exYen').value = m.yen;
  updateExchangeSum();
  $('#exchangeModal').classList.add('show');
}
function updateExchangeSum() {
  const m = myPlayer();
  const hp = +$('#exHp').value || 0, mp = +$('#exMp').value || 0, yen = +$('#exYen').value || 0;
  const total = m.hp + m.mp + m.yen;
  const sum = hp + mp + yen;
  $('#exSum').textContent = `현재 분배 합계 ${sum} / ${total}`;
  $('#exSum').className = sum === total ? 'muted ok' : 'muted bad';
  $('#exConfirm').disabled = sum !== total || hp < 1 || hp > 99 || mp > 99 || yen > 99;
}
['#exHp', '#exMp', '#exYen'].forEach((s) => { const el = $(s); if (el) el.addEventListener('input', updateExchangeSum); });
$('#exCancel') && ($('#exCancel').onclick = () => { $('#exchangeModal').classList.remove('show'); exchangeIdx = null; });
$('#exConfirm') && ($('#exConfirm').onclick = () => {
  act({ type: 'trade', cardIndex: exchangeIdx, hp: +$('#exHp').value, mp: +$('#exMp').value, yen: +$('#exYen').value });
  $('#exchangeModal').classList.remove('show'); exchangeIdx = null;
});

function act(action) { socket.emit('action', action, (res) => { if (!res?.ok) toast(res?.error || '행동 실패'); }); }
function def(action) { socket.emit('defense', action, (res) => { if (!res?.ok) toast(res?.error || '방어 실패'); }); }

/* ---------------- FX ---------------- */
function pcardOf(pid) { return document.querySelector(`[data-pid="${pid}"]`); }
function flyCard(fromId, toId, emoji) {
  const from = pcardOf(fromId), to = pcardOf(toId);
  if (!from || !to || !emoji) return;
  const fr = from.getBoundingClientRect(), tr = to.getBoundingClientRect();
  const el = document.createElement('div'); el.className = 'fly-card'; el.textContent = emoji;
  el.style.left = (fr.left + fr.width / 2) + 'px'; el.style.top = (fr.top + fr.height / 2) + 'px';
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.left = (tr.left + tr.width / 2) + 'px'; el.style.top = (tr.top + tr.height / 2) + 'px'; });
  setTimeout(() => el.remove(), 650);
}
function floatText(pid, text, color) {
  const card = pcardOf(pid); if (!card) return;
  const el = document.createElement('div'); el.className = 'floatnum'; el.textContent = text; el.style.color = color;
  card.appendChild(el); setTimeout(() => el.remove(), 1100);
}
function flash(pid, cls) { const card = pcardOf(pid); if (!card) return; card.classList.remove(cls); void card.offsetWidth; card.classList.add(cls); setTimeout(() => card.classList.remove(cls), 600); }
function shake(strong) { const board = document.querySelector('.board'); if (!board) return; const cls = strong ? 'shake-hard' : 'shake'; board.classList.remove(cls); void board.offsetWidth; board.classList.add(cls); setTimeout(() => board.classList.remove(cls), 500); }
function burst(pid, color) { const card = pcardOf(pid); if (!card) return; const b = document.createElement('div'); b.className = 'burst'; b.style.setProperty('--c', color); card.appendChild(b); setTimeout(() => b.remove(), 600); }

function playFx(fx) {
  if (!fx || fx.n === lastFxN) return;
  lastFxN = fx.n;
  switch (fx.type) {
    case 'hit':
      flash(fx.targetId, 'fx-hit'); burst(fx.targetId, '#ff5b73');
      floatText(fx.targetId, fx.amount >= 999 ? '즉사!' : `-${fx.amount}`, '#ff3b55'); shake(fx.amount >= 12);
      sfx(fx.amount >= 999 ? 'damage_dark' : 'damage');
      break;
    case 'ailment': {
      const nm = state.players.find((p) => p.id === fx.targetId)?.name || '';
      flash(fx.targetId, 'fx-hit'); floatText(fx.targetId, `-${fx.amount}`, '#9b5fe0');
      showEffectBanner('🦠', '질병 피해!', `${nm} 님이 ${fx.amount} 데미지`, 'bad');
      sfx('disease');
      break;
    }
    case 'heal':
      flash(fx.targetId, 'fx-heal');
      if (fx.amount > 0) { burst(fx.targetId, '#1fc591'); floatText(fx.targetId, `+${fx.amount}`, '#12a376'); const nm = state.players.find((p) => p.id === fx.targetId)?.name || ''; showEffectBanner('💚', '회복!', `${nm} 님이 ${fx.amount} 회복`, 'good'); sfx('hp_increase'); }
      else sfx('mp_increase');
      break;
    case 'block': flash(fx.targetId, 'fx-block'); burst(fx.targetId, '#5b7cfa'); sfx('block'); break;
    case 'miss': flash(fx.targetId, 'fx-block'); floatText(fx.targetId, 'MISS', '#aab'); sfx('miss'); break;
    case 'reflect': flash(fx.targetId, 'fx-block'); flyCard(fx.targetId, fx.attackerId, fx.emoji); flash(fx.attackerId, 'fx-hit'); shake(true); sfx('reflect'); break;
    case 'cast': { const c = ELEMENT_COLOR[fx.element] || '#fff'; flash(fx.attackerId, 'fx-cast'); const card = pcardOf(fx.attackerId); if (card) card.style.setProperty('--cast', c); flyCard(fx.attackerId, fx.targetId, fx.emoji); sfx('card'); break; }
    case 'summon': flash(fx.targetId, 'fx-block'); sfx('assistant_add'); break;
    case 'trade': flash(fx.targetId, 'fx-block'); sfx('exchange'); break;
    case 'death': flash(fx.targetId, 'fx-hit'); shake(true); sfx('dead'); break;
  }
}

/* ---------------- defense prompt ---------------- */
function handleDefensePrompt() {
  $('#defenseModal').classList.remove('show');
  const cb = $('#combatBanner');
  if (state.pending && state.pending.isMine) cb.classList.add('mydefense');
  else cb.classList.remove('mydefense');
}
$('#takeHitBtn') && ($('#takeHitBtn').onclick = () => def({ type: 'take' }));

/* ---------------- log & chat ---------------- */
function renderLog() {
  const log = $('#log'); log.innerHTML = '';
  for (const e of state.log) { const div = document.createElement('div'); div.className = 'li ' + (e.t || ''); div.textContent = e.msg; log.appendChild(div); }
  log.scrollTop = log.scrollHeight;
}
$('#chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#chatInput'); const text = input.value.trim();
  if (!text) return; socket.emit('chat', { text }); input.value = '';
});
socket.on('chat', ({ name, text }) => {
  const chat = $('#chat'); const div = document.createElement('div'); div.className = 'cm';
  div.innerHTML = `<b>${escapeHtml(name)}</b> ${escapeHtml(text)}`; chat.appendChild(div); chat.scrollTop = chat.scrollHeight;
});

/* ---------------- game over ---------------- */
function handleGameOver() {
  const modal = $('#overModal');
  if (state.phase === 'finished') {
    const me2 = myPlayer();
    const winners = state.winnerTeam != null ? state.players.filter((p) => p.team === state.winnerTeam) : [];
    const iWon = !!me2 && state.winnerTeam != null && me2.team === state.winnerTeam;
    $('#overTitle').textContent = iWon ? '🏆 승리!' : (winners.length ? '결투 종료' : '무승부');
    $('#overText').innerHTML = winners.length ? `<b>${winners.map((w) => escapeHtml(w.name)).join(', ')}</b> 님이 승리했습니다!` : '모두 쓰러졌습니다…';
    $('#restartBtn').style.display = (lobby && lobby.hostId === socket.id) ? '' : 'none';
    renderOverRanked();
    modal.classList.add('show');
  } else { modal.classList.remove('show'); lastRanked = null; }
}
$('#restartBtn').onclick = () => socket.emit('restart', {}, (res) => { if (res?.ok) $('#overModal').classList.remove('show'); else toast(res?.error || '재시작 불가'); });
$('#overLeaveBtn').onclick = () => { $('#overModal').classList.remove('show'); socket.emit('leaveRoom'); };

/* ---------------- helpers ---------------- */
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function avatarColor(name) { let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360; return `linear-gradient(135deg, hsl(${h},70%,55%), hsl(${(h + 50) % 360},70%,50%))`; }

const _soundFab = $('#soundFab');
if (_soundFab) { _soundFab.textContent = soundOn ? '🔊' : '🔇'; _soundFab.onclick = toggleSound; }

// GodField 레이아웃 컨트롤 연결
$('#prayBtn') && ($('#prayBtn').onclick = () => act({ type: 'pray' }));
$('#albumTop') && ($('#albumTop').onclick = openAlbum);
$('#bookBtn') && ($('#bookBtn').onclick = () => $('#sidePanel')?.classList.toggle('open'));
$('#logClose') && ($('#logClose').onclick = () => $('#sidePanel')?.classList.remove('open'));
$('#miracleBtn') && ($('#miracleBtn').onclick = () => {
  const ab = $('#abilities');
  if (ab && ab.dataset.has === '1') ab.classList.toggle('reveal');
  else toast('아직 습득한 기적(마법)이 없습니다. 마법을 시전하면 배웁니다.');
});
{ const fv = $('#footVol'); if (fv) { fv.style.cursor = 'pointer'; fv.onclick = () => { toggleSound(); fv.textContent = soundOn ? '🔊 ▮▮▮▮▮▯▯' : '🔇'; }; } }

socket.on('connect', () => { me.id = socket.id; if (!triedResume) { triedResume = true; tryAutoLogin(); } });
socket.on('disconnect', () => toast('서버 연결이 끊겼습니다.'));
