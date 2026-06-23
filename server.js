// Aether Duel - real-time multiplayer server.
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { fileURLToPath } from 'url';
import path from 'path';
import {
  createGame,
  performAction,
  performDefense,
  eliminatePlayer,
  snapshot,
} from './game/engine.js';
import { CARDS, canDefend } from './game/cards.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

// Card collection (album) data.
const CARD_LIST = Object.entries(CARDS).map(([key, c]) => ({ key, ...c }));
app.get('/api/cards', (_req, res) => res.json(CARD_LIST));

// ---------------------------------------------------------------------------
// Auth / ratings live in the FastAPI service. Node delegates over REST.
// ---------------------------------------------------------------------------
const AUTH_API = process.env.AUTH_API || 'http://localhost:8000';
const INTERNAL_KEY = process.env.INTERNAL_KEY || 'dev-internal-key';

// Thin JSON client for the FastAPI backend.
async function api(pathname, { method = 'GET', body, internal = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (internal) headers['X-Internal-Key'] = INTERNAL_KEY;
  try {
    const res = await fetch(AUTH_API + pathname, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    console.error(`auth API unreachable (${pathname}):`, e.message);
    return { ok: false, status: 0, data: null, unreachable: true };
  }
}

function apiError(r, fallback) {
  if (r.unreachable) return '인증 서버에 연결할 수 없습니다. (FastAPI 실행 확인)';
  return r.data?.detail || fallback;
}

// Ranking table: proxied from FastAPI.
app.get('/api/ranking', async (_req, res) => {
  const r = await api('/ranking');
  res.json(r.ok && Array.isArray(r.data) ? r.data : []);
});

const server = http.createServer(app);
const io = new Server(server);

// roomId -> room
const rooms = new Map();
// socket.id -> { roomId }
const sockets = new Map();

function makeRoomId() {
  let id;
  do {
    id = Math.random().toString(36).slice(2, 6).toUpperCase();
  } while (rooms.has(id));
  return id;
}

function createRoom(hostSocketId, hostName) {
  const id = makeRoomId();
  const room = {
    id,
    hostId: hostSocketId,
    members: [], // { id, name, ready }
    game: null,
  };
  rooms.set(id, room);
  return room;
}

function roomLobbyState(room) {
  return {
    id: room.id,
    hostId: room.hostId,
    inGame: !!room.game,
    teamMode: !!room.teamMode,
    members: room.members.map((m, i) => ({
      id: m.id, name: m.name, ready: m.ready,
      team: room.teamMode ? (i % 2) + 1 : null,
    })),
  };
}

function broadcastLobby(room) {
  io.to(room.id).emit('lobby', roomLobbyState(room));
}

function broadcastGame(room) {
  if (!room.game) return;
  for (const m of room.members) {
    io.to(m.id).emit('game', snapshot(room.game, m.id));
  }
}

// Apply KR changes once when a ranked game finishes (FastAPI owns the math/DB).
// Only matchmaking games are ranked — private/custom rooms never affect KR.
async function applyRanked(room) {
  if (!room || !room.matchmade || room.ratedApplied) return;
  const g = room.game;
  if (!g || g.phase !== 'finished') return;
  const humans = room.members.filter((m) => !m.isBot);
  if (!humans.length) return;
  room.ratedApplied = true;

  const winnerMember = room.members.find((m) => m.id === g.winnerId);
  const r = await api('/ranked/apply', {
    method: 'POST', internal: true,
    body: { winner: winnerMember ? winnerMember.name : null, players: humans.map((m) => m.name) },
  });
  if (!r.ok || !r.data?.results) { console.error('ranked apply failed:', r.status); return; }

  // Refresh each human's cached KR for the home screen.
  for (const res of r.data.results) {
    const m = humans.find((x) => x.name === res.name);
    const s = m && io.sockets.sockets.get(m.id);
    if (s?.data?.identity) s.data.identity.kr = res.kr;
  }
  io.to(room.id).emit('rankedResult', { results: r.data.results });
}

function leaveRoom(socketId) {
  const entry = sockets.get(socketId);
  if (!entry) return;
  const room = rooms.get(entry.roomId);
  sockets.delete(socketId);
  if (!room) return;

  if (room.game) {
    eliminatePlayer(room.game, socketId);
    broadcastGame(room);
    applyRanked(room); // the leaver is still in room.members here, so they take the loss
  }

  room.members = room.members.filter((m) => m.id !== socketId);
  io.sockets.sockets.get(socketId)?.leave(room.id);

  // Drop the room once no human players remain (training bots don't count).
  const humans = room.members.filter((m) => !m.isBot);
  if (humans.length === 0) {
    rooms.delete(room.id);
    return;
  }
  if (room.hostId === socketId) {
    room.hostId = humans[0].id;
  }
  broadcastLobby(room);
}

io.on('connection', (socket) => {
  // ---- auth (delegated to FastAPI) ----
  socket.on('register', async ({ username, password }, cb) => {
    const r = await api('/auth/register', { method: 'POST', body: { username, password } });
    if (!r.ok) return cb?.({ ok: false, error: apiError(r, '회원가입 실패') });
    socket.data.identity = { name: r.data.name, isGuest: false, kr: r.data.kr };
    cb?.({ ok: true, name: r.data.name, isGuest: false, kr: r.data.kr, token: r.data.token });
  });

  socket.on('login', async ({ username, password }, cb) => {
    const r = await api('/auth/login', { method: 'POST', body: { username, password } });
    if (!r.ok) return cb?.({ ok: false, error: apiError(r, '아이디 또는 비밀번호가 틀렸습니다.') });
    socket.data.identity = { name: r.data.name, isGuest: false, kr: r.data.kr };
    cb?.({ ok: true, name: r.data.name, isGuest: false, kr: r.data.kr, token: r.data.token });
  });

  // Cookie/token auto-login.
  socket.on('resume', async ({ token }, cb) => {
    const r = await api('/auth/resume', { method: 'POST', body: { token } });
    if (!r.ok) return cb?.({ ok: false, error: apiError(r, '세션이 만료되었습니다.') });
    socket.data.identity = { name: r.data.name, isGuest: false, kr: r.data.kr };
    cb?.({ ok: true, name: r.data.name, isGuest: false, kr: r.data.kr });
  });

  socket.on('guest', ({ name }, cb) => {
    const n = sanitizeName(name);
    socket.data.identity = { name: n, isGuest: true };
    cb?.({ ok: true, name: n, isGuest: true });
  });

  socket.on('logout', () => {
    leaveRoom(socket.id);
    removeFromQueue(socket.id);
    socket.data.identity = null;
  });

  socket.on('createRoom', (_data, cb) => {
    const id = socket.data.identity;
    if (!id) return cb?.({ ok: false, error: '먼저 로그인 또는 게스트로 입장하세요.' });
    const name = id.name;
    leaveRoom(socket.id);
    const room = createRoom(socket.id, name);
    room.members.push({ id: socket.id, name, ready: true });
    socket.join(room.id);
    sockets.set(socket.id, { roomId: room.id });
    cb?.({ ok: true, roomId: room.id });
    broadcastLobby(room);
  });

  socket.on('joinRoom', ({ roomId }, cb) => {
    const id = socket.data.identity;
    if (!id) return cb?.({ ok: false, error: '먼저 로그인 또는 게스트로 입장하세요.' });
    const name = id.name;
    roomId = String(roomId || '').toUpperCase().trim();
    const room = rooms.get(roomId);
    if (!room) return cb?.({ ok: false, error: 'Room not found.' });
    if (room.game) return cb?.({ ok: false, error: 'Game already in progress.' });
    if (room.members.length >= 6) return cb?.({ ok: false, error: 'Room is full (max 6).' });

    leaveRoom(socket.id);
    room.members.push({ id: socket.id, name, ready: false });
    socket.join(room.id);
    sockets.set(socket.id, { roomId: room.id });
    cb?.({ ok: true, roomId: room.id });
    broadcastLobby(room);
  });

  socket.on('toggleReady', () => {
    const room = currentRoom(socket.id);
    if (!room || room.game) return;
    const m = room.members.find((x) => x.id === socket.id);
    if (m) m.ready = !m.ready;
    broadcastLobby(room);
  });

  socket.on('startGame', (opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    opts = opts || {};
    const room = currentRoom(socket.id);
    if (!room) return cb?.({ ok: false, error: 'No room.' });
    if (room.hostId !== socket.id) return cb?.({ ok: false, error: 'Only the host can start.' });
    if (room.game) return cb?.({ ok: false, error: 'Already started.' });
    if (room.members.length < 2) return cb?.({ ok: false, error: 'Need at least 2 players.' });

    // Private/custom rooms are never ranked. Optional 2-team split.
    room.matchmade = false;
    room.ratedApplied = false;
    const teamMode = !!room.teamMode;
    room.game = createGame(room.members.map((m, i) => ({
      id: m.id, name: m.name,
      team: teamMode ? (i % 2) + 1 : m.id,
    })));
    cb?.({ ok: true });
    broadcastLobby(room);
    broadcastGame(room);
    driveBots(room);
  });

  socket.on('setTeamMode', ({ on }) => {
    const room = currentRoom(socket.id);
    if (!room || room.game || room.hostId !== socket.id) return;
    room.teamMode = !!on;
    broadcastLobby(room);
  });

  // Solo practice: a room with the player plus one training bot, started at once.
  socket.on('startTraining', (_data, cb) => {
    const id = socket.data.identity;
    if (!id) return cb?.({ ok: false, error: '먼저 로그인 또는 게스트로 입장하세요.' });
    const name = id.name;
    leaveRoom(socket.id);
    const room = createRoom(socket.id, name);
    room.training = true;
    room.members.push({ id: socket.id, name, ready: true });
    room.members.push({ id: 'bot_' + Math.random().toString(36).slice(2, 8), name: '훈련봇', ready: true, isBot: true });
    socket.join(room.id);
    sockets.set(socket.id, { roomId: room.id });
    room.game = createGame(room.members.map((m) => ({ id: m.id, name: m.name })));
    cb?.({ ok: true, roomId: room.id });
    broadcastGame(room);
    driveBots(room);
  });

  // Ranked matchmaking: queue up; fill with CPU bots if no match within 10s.
  socket.on('queueRanked', (_data, cb) => {
    const id = socket.data.identity;
    if (!id) return cb?.({ ok: false, error: '먼저 로그인하세요.' });
    if (id.isGuest) return cb?.({ ok: false, error: '랭킹전은 로그인 후 이용 가능합니다.' });
    if (rankedQueue.some((p) => p.id === socket.id)) return cb?.({ ok: true, queued: true });
    leaveRoom(socket.id);
    rankedQueue.push({ id: socket.id, name: id.name, kr: id.kr ?? 1000 });
    cb?.({ ok: true, queued: true, waitMs: QUEUE_WAIT_MS });
    tryMatch();
  });

  socket.on('cancelQueue', () => removeFromQueue(socket.id));

  socket.on('action', (action, cb) => {
    const room = currentRoom(socket.id);
    if (!room || !room.game) return cb?.({ ok: false, error: 'No game.' });
    const res = performAction(room.game, socket.id, action);
    cb?.(res);
    if (res.ok) { broadcastGame(room); applyRanked(room); driveBots(room); }
  });

  socket.on('defense', (action, cb) => {
    const room = currentRoom(socket.id);
    if (!room || !room.game) return cb?.({ ok: false, error: 'No game.' });
    const res = performDefense(room.game, socket.id, action);
    cb?.(res);
    if (res.ok) { broadcastGame(room); applyRanked(room); driveAfterDefense(room); }
  });

  socket.on('restart', (_, cb) => {
    const room = currentRoom(socket.id);
    if (!room) return;
    if (room.hostId !== socket.id) return cb?.({ ok: false, error: 'Only the host can restart.' });
    room.game = null;
    room.ratedApplied = false;
    for (const m of room.members) m.ready = m.id === room.hostId;
    cb?.({ ok: true });
    broadcastLobby(room);
  });

  socket.on('chat', ({ text }) => {
    const room = currentRoom(socket.id);
    if (!room) return;
    const m = room.members.find((x) => x.id === socket.id);
    if (!m) return;
    text = String(text || '').slice(0, 200);
    if (!text.trim()) return;
    io.to(room.id).emit('chat', { name: m.name, text, at: Date.now() });
  });

  socket.on('leaveRoom', () => {
    leaveRoom(socket.id);
    socket.emit('left');
  });

  socket.on('disconnect', () => { removeFromQueue(socket.id); leaveRoom(socket.id); });
});

function currentRoom(socketId) {
  const entry = sockets.get(socketId);
  return entry ? rooms.get(entry.roomId) : null;
}

// ---------------------------------------------------------------------------
// Ranked matchmaking
// ---------------------------------------------------------------------------

const MATCH_SIZE = 2;          // ranked is 1v1
const QUEUE_WAIT_MS = 10000;   // fill with bots after 10s
let rankedQueue = [];          // [{ id, name }]
let queueTimer = null;

// CPU roster, strongest first (skill 0..1).
const BOT_ROSTER = [
  { name: 'Ai 신 동운', skill: 0.96 },
  { name: '투신 현호', skill: 0.85 },
  { name: '엘레베이터 성주', skill: 0.72 },
  { name: '최강 태양의 신 동욱', skill: 0.60 },
  { name: '이승과 저승을 왔다가는 승환', skill: 0.46 },
  { name: '모비어스의 아들 성민', skill: 0.32 },
  { name: '주씨의 신 근찬', skill: 0.2 },

];

function broadcastQueue() {
  for (const p of rankedQueue) {
    io.to(p.id).emit('queueStatus', { count: rankedQueue.length, size: MATCH_SIZE });
  }
}

function removeFromQueue(socketId) {
  const before = rankedQueue.length;
  rankedQueue = rankedQueue.filter((p) => p.id !== socketId);
  if (rankedQueue.length !== before) broadcastQueue();
  if (rankedQueue.length === 0 && queueTimer) { clearTimeout(queueTimer); queueTimer = null; }
}

function tryMatch() {
  // Drop any queued sockets that disconnected.
  rankedQueue = rankedQueue.filter((p) => io.sockets.sockets.get(p.id));
  broadcastQueue();
  if (rankedQueue.length >= MATCH_SIZE) {
    if (queueTimer) { clearTimeout(queueTimer); queueTimer = null; }
    startRankedMatch(rankedQueue.splice(0, MATCH_SIZE));
  } else if (rankedQueue.length > 0 && !queueTimer) {
    queueTimer = setTimeout(() => {
      queueTimer = null;
      const humans = rankedQueue.splice(0, MATCH_SIZE);
      if (humans.length) startRankedMatch(humans);
    }, QUEUE_WAIT_MS);
  }
}

// Pick `n` distinct bots, biased toward the human's KR (stronger players -> stronger bots).
function pickBots(n, humans) {
  const avgKr = humans.reduce((s, h) => s + (h.kr ?? 1000), 0) / Math.max(1, humans.length);
  // Map KR to a roster position: ~1000 -> mid, higher KR -> top of roster.
  const center = Math.max(0, Math.min(BOT_ROSTER.length - 1, Math.round((1200 - avgKr) / 60)));
  const order = [...BOT_ROSTER].sort((a, b) =>
    Math.abs(BOT_ROSTER.indexOf(a) - center) - Math.abs(BOT_ROSTER.indexOf(b) - center));
  return order.slice(0, n);
}

function startRankedMatch(humans) {
  const room = createRoom(humans[0].id, humans[0].name);
  room.ranked = true;
  room.matchmade = true;
  room.ratedApplied = false;

  for (const h of humans) {
    room.members.push({ id: h.id, name: h.name, ready: true });
    io.sockets.sockets.get(h.id)?.join(room.id);
    sockets.set(h.id, { roomId: room.id });
  }
  for (const b of pickBots(MATCH_SIZE - humans.length, humans)) {
    room.members.push({ id: 'bot_' + Math.random().toString(36).slice(2, 8), name: b.name, ready: true, isBot: true, skill: b.skill });
  }

  room.game = createGame(room.members.map((m) => ({ id: m.id, name: m.name })));
  for (const h of humans) io.to(h.id).emit('matchFound', { roomId: room.id });
  broadcastGame(room);
  driveBots(room);
}

// ---------------------------------------------------------------------------
// Training / CPU bot AI
// ---------------------------------------------------------------------------

function isBot(room, id) {
  return room.members.some((m) => m.id === id && m.isBot);
}

function botSkill(room, id) {
  const m = room.members.find((x) => x.id === id);
  return m && typeof m.skill === 'number' ? m.skill : 0.55; // training bot default
}

// Run a bot step after a short delay so the human can watch it play out.
function scheduleBot(room, fn) {
  if (room.botBusy) return;
  room.botBusy = true;
  setTimeout(() => {
    room.botBusy = false;
    if (!rooms.has(room.id)) return;
    try { fn(); } catch (e) { console.error('bot error:', e); }
  }, 2000); // ~2s so the played card / defense stays readable before the next move
}

// If it's a bot's turn (or a bot must defend), let it act. Otherwise arm the
// 15s human-inactivity timer for whoever must act next.
function driveBots(room) {
  const g = room.game;
  if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
  if (!g || g.phase !== 'playing') { io.to(room.id).emit('turntimer', { actorId: null }); return; }
  // A supernatural phenomenon just struck: hold ~3s so everyone reads it.
  if (g.event && g.event.n !== room.shownEventN) {
    room.shownEventN = g.event.n;
    io.to(room.id).emit('turntimer', { actorId: null });
    setTimeout(() => { if (rooms.has(room.id)) driveBots(room); }, 3000);
    return;
  }
  if (g.pending) {
    const def = g.pending.targetId;
    if (isBot(room, def)) { scheduleBot(room, () => botDefend(room, def)); io.to(room.id).emit('turntimer', { actorId: null }); }
    else armHumanTimer(room, def);
    return;
  }
  const cur = snapshot(g, '__server__').currentTurnId;
  if (isBot(room, cur)) { scheduleBot(room, () => botAct(room, cur)); io.to(room.id).emit('turntimer', { actorId: null }); }
  else armHumanTimer(room, cur);
}

// After a defense resolves, let the result banner breathe before the next move.
// If the attack bounced (reflect chain still pending), continue immediately.
const RESOLVE_PAUSE_MS = 1600;
function driveAfterDefense(room) {
  const g = room.game;
  if (g && g.phase === 'playing' && g.pending) { driveBots(room); return; } // chain continues
  io.to(room.id).emit('turntimer', { actorId: null });
  setTimeout(() => { if (rooms.has(room.id)) driveBots(room); }, RESOLVE_PAUSE_MS);
}

const TURN_TIMEOUT_MS = 15000;
function armHumanTimer(room, actorId) {
  // No time limit in solo practice / tutorial.
  if (room.training) { io.to(room.id).emit('turntimer', { actorId: null }); return; }
  io.to(room.id).emit('turntimer', { actorId, deadline: Date.now() + TURN_TIMEOUT_MS });
  room.turnTimer = setTimeout(() => {
    room.turnTimer = null;
    if (rooms.has(room.id)) autoHuman(room, actorId);
  }, TURN_TIMEOUT_MS);
}

// Auto-play for an inactive human: defend by taking, or attack/pass on their turn.
function autoHuman(room, actorId) {
  const g = room.game;
  if (!g || g.phase !== 'playing') return;
  if (g.pending) {
    if (g.pending.targetId !== actorId && g.pending.defenderId !== actorId) return;
    performDefense(g, actorId, { type: g.pending.kind === 'trade' ? 'accept' : 'take' });
  } else {
    if (snapshot(g, '__server__').currentTurnId !== actorId) return;
    const me = g.players.find((p) => p.id === actorId);
    if (!me || !me.alive) return;
    const wIdx = me.hand.findIndex((c) => c.attackKind === 'ATK' && c.type !== 'protector' && c.type !== 'trade' && !c.attackExtra);
    const enemies = g.players.filter((p) => p.alive && p.team !== me.team);
    let res = (wIdx >= 0 && enemies.length)
      ? performAction(g, actorId, { type: 'attack', cardIndex: wIdx, targetId: enemies[0].id, addons: [] })
      : performAction(g, actorId, { type: 'pass' });
    if (!res.ok) performAction(g, actorId, { type: 'pass' });
  }
  broadcastGame(room);
  applyRanked(room);
  driveBots(room);
}

function botAct(room, botId) {
  const g = room.game;
  if (!g || g.phase !== 'playing' || g.pending) return;
  if (snapshot(g, '__server__').currentTurnId !== botId) return;
  const me = g.players.find((p) => p.id === botId);
  if (!me || !me.alive) return;

  const skill = botSkill(room, botId);
  const hand = me.hand;
  const enemies = g.players.filter((p) => p.alive && p.team !== me.team);
  // Attack-capable cards (ATK weapons/magic the bot can afford).
  const offs = hand.map((c, i) => ({ c, i })).filter((x) =>
    x.c.attackKind === 'ATK' && x.c.type !== 'protector' && x.c.type !== 'trade' &&
    !['PESTLE', 'DYING_ATTACK'].includes(x.c.attackExtra) && !x.c.attackExtra &&
    (x.c.type !== 'magic' || me.mp >= (x.c.mp || 0)));
  const elemOffs = hand.map((c, i) => ({ c, i })).filter((x) =>
    x.c.attackKind === 'ATK' && (x.c.type === 'weapon' || x.c.type === 'magic') &&
    (x.c.type !== 'magic' || me.mp >= (x.c.mp || 0)) && x.c.attackExtra === '');
  const healIdx = hand.findIndex((c) => c.attackKind === 'INCREASE_HP' && (c.type !== 'magic' || me.mp >= (c.mp || 0)));
  const summonIdx = hand.findIndex((c) => c.attackKind === 'SET_ASSISTANT');
  const learnedAtk = (me.magics || []).filter((k) => CARDS[k] && CARDS[k].attackKind === 'ATK' && me.mp >= (CARDS[k].mp || 0));

  const healThreshold = Math.round(12 + skill * 12);
  let action;

  if (me.hp <= healThreshold && healIdx >= 0 && Math.random() < 0.4 + skill * 0.6) {
    action = { type: 'use', cardIndex: healIdx };
  } else if (summonIdx >= 0 && !me.assistant && Math.random() < 0.25 + skill * 0.4) {
    action = { type: 'use', cardIndex: summonIdx };
  } else if (learnedAtk.length && enemies.length && Math.random() < 0.4 + skill * 0.4) {
    const k = learnedAtk[Math.floor(Math.random() * learnedAtk.length)];
    const target = pickTarget(enemies, skill);
    action = { type: 'castMagic', abilityKey: k, targetId: target.id };
  } else if (elemOffs.length && enemies.length) {
    const pick = Math.random() < skill ? elemOffs.reduce((a, b) => (b.c.value > a.c.value ? b : a)) : elemOffs[Math.floor(Math.random() * elemOffs.length)];
    action = { type: 'attack', cardIndex: pick.i, targetId: pickTarget(enemies, skill).id, addons: [] };
  } else if (offs.length && enemies.length) {
    const pick = offs[Math.floor(Math.random() * offs.length)];
    action = { type: 'attack', cardIndex: pick.i, targetId: pickTarget(enemies, skill).id, addons: [] };
  } else {
    action = { type: 'pray' };
  }

  let res = performAction(g, botId, action);
  if (!res.ok) res = performAction(g, botId, { type: 'pray' });
  if (!res.ok) res = performAction(g, botId, { type: 'pass' });
  broadcastGame(room);
  applyRanked(room);
  driveBots(room);
}

function pickTarget(enemies, skill) {
  return Math.random() < skill ? enemies.reduce((a, b) => (b.hp < a.hp ? b : a)) : enemies[Math.floor(Math.random() * enemies.length)];
}

function botDefend(room, botId) {
  const g = room.game;
  if (!g || !g.pending) return;
  const pend = g.pending;
  if (pend.targetId !== botId && pend.defenderId !== botId) return;
  const me = g.players.find((p) => p.id === botId);
  if (!me || !me.alive) return;

  let action, fallback;

  if (pend.kind === 'trade') {
    const reflIdx = me.hand.findIndex((c) => c.type === 'protector' && ['REFLECT_ANY', 'REFLECT_WEAPON', 'REFLECT_MAGIC'].includes(c.defenseExtra));
    const skill = botSkill(room, botId);
    if (reflIdx >= 0 && Math.random() < 0.2 * skill) action = { type: 'reflect', cardIndex: reflIdx };
    else action = { type: 'accept' };
    fallback = { type: 'accept' };
  } else {
    const skill = botSkill(room, botId);
    const atkEl = pend.element;
    const dmg = Math.max(0, pend.damage);
    const lethal = atkEl === 'dark';
    const isMagic = pend.firstType === 'magic';
    const isWeapon = pend.firstType === 'weapon';
    // Candidate defenses, best first.
    const special = me.hand.map((c, i) => ({ c, i })).filter((x) => {
      const de = x.c.defenseExtra;
      return (de === 'REFLECT_ANY') ||
        (de === 'REFLECT_WEAPON' && isWeapon) || (de === 'REFLECT_MAGIC' && isMagic) ||
        (de === 'FLICK_WEAPON' && isWeapon) || (de === 'FLICK_MAGIC' && isMagic) ||
        (de === 'BLOCK_WEAPON' && isWeapon) || (de === 'BLOCK_MAGIC' && isMagic) ||
        (de === 'REMOVE_ATTRIBUTE' && (lethal || atkEl === 'light'));
    });
    const shieldIdx = me.hand.findIndex((c) => c.type === 'protector' && c.defenseKind === 'DFS' && canDefend(atkEl, c.element) && (c.def || 0) > 0);
    const counterIdx = me.hand.findIndex((c) => c.type === 'protector' && c.defenseKind === 'COUNTER');

    if ((dmg >= 10 || lethal) && special.length && Math.random() < 0.5 + skill * 0.5) {
      action = { type: 'defend', cardIndex: special[0].i };
    } else if (shieldIdx >= 0 && (dmg >= 6 || lethal) && Math.random() < 0.35 + skill * 0.55) {
      action = { type: 'defend', cardIndex: shieldIdx };
    } else if (counterIdx >= 0 && dmg >= 6 && Math.random() < 0.3 + skill * 0.4) {
      action = { type: 'defend', cardIndex: counterIdx };
    } else if (lethal && special.length) {
      action = { type: 'defend', cardIndex: special[0].i };
    } else {
      action = { type: 'take' };
    }
    fallback = { type: 'take' };
  }

  let res = performDefense(g, botId, action);
  if (!res.ok) res = performDefense(g, botId, fallback);
  broadcastGame(room);
  applyRanked(room);
  driveAfterDefense(room);
}

function sanitizeName(name) {
  name = String(name || '').trim().slice(0, 16);
  return name || `Duelist${Math.floor(Math.random() * 1000)}`;
}

import os from 'os';

function localIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

// Bind to 0.0.0.0 so other devices on the same network can connect.
const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => {
  console.log(`\n⚔️  Aether Duel is live (bound to ${HOST}:${PORT})\n`);
  console.log(`   This computer : http://localhost:${PORT}`);
  for (const ip of localIPs()) {
    console.log(`   Same network  : http://${ip}:${PORT}`);
  }
  console.log('\n   Share a "Same network" address with friends to play together.\n');
});
