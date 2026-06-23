// ---------------------------------------------------------------------------
// GodField-style combat engine (갓필드 규칙).
// 순수 로직만 — 네트워킹은 server.js 가 담당하며 snapshot 으로 브로드캐스트한다.
//
// 핵심 규칙:
//  • 자원: HP 40 / MP 10 / 돈 20 시작, 모두 상한 99.
//  • 공격 순서는 매 라운드 무작위. 자신의 차례(이닝)에 명령 1개를 낸다.
//  • 명령 = 조각(piece) 묶음. 1번째는 무기/마법/ATK잡화, 이후는 콤보 부품.
//  • 속성 상성으로 방어. 光은 막을 수 없고(暗 방어구만), 暗은 피해 통과 시 즉사.
//  • 마법은 시전 시 "기술"로 습득되어 MP만 있으면 반복 시전 가능.
//  • 방어: 방어구(DFS)·반격(COUNTER)·반사(REFLECT)·튕김(FLICK)·무효(BLOCK)·속성해제, 또는 그대로 맞기.
//  • 질병(감기/발열/지옥/천국)은 매 턴 악화될 수 있다. 상태이상 안개/환각/영광/먹구름.
//  • 거래(환전/구매/판매), 행성 미스터리, 지원자(행성 소환수), 절구/절굿공이, 부활/단말마.
// ---------------------------------------------------------------------------

import {
  CARDS, DRAW_POOL, makeCard, canDefend, isLethalElement, ELEMENT_LABEL,
  DISEASES, DISEASE_INFO, HARMS, HARM_INFO, PLANETS, PLANET_INFO, ASSISTANT_ATTACK,
} from './cards.js';

export const START_HP = 40;
export const HP_CAP = 99;
export const START_MP = 10;
export const MP_CAP = 99;
export const START_YEN = 20;
export const YEN_CAP = 99;
export const INITIAL_HAND = 10;
export const HAND_CAP = 16;
export const ASSISTANT_HP = 20;
export const ASSISTANT_CHANCE = 0.30; // 적 지원자가 공격 기회에 나설 확률
const REFLECT_CAP = 30;

const randInt = (n) => Math.floor(Math.random() * n);
const drawKey = () => DRAW_POOL[randInt(DRAW_POOL.length)];
const elLabel = (el) => ELEMENT_LABEL[el] || '무';
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------------------------------------------------------------------------
// 게임 생성
// ---------------------------------------------------------------------------
export function createGame(players) {
  const game = {
    phase: 'playing',
    turn: 0,
    pending: null,
    queue: [],
    inning: null,    // { attackerId, stagesDone:{death,disease,assistant} }
    order: [],
    orderPtr: -1,
    winnerId: null,
    winnerTeam: null,
    log: [],
    fx: null, combat: null, play: null, event: null,
    players: players.map((p, i) => ({
      id: p.id, name: p.name, seat: i,
      team: p.team ?? p.id,
      hp: START_HP, maxHp: START_HP, mp: START_MP, yen: START_YEN,
      alive: true,
      hand: Array.from({ length: INITIAL_HAND }, () => makeCard(drawKey())),
      magics: [],            // 습득한 마법 기술 키 목록
      disease: '',           // '' | COLD | FEVER | HELL | HEAVEN
      worseChance: 0,
      harms: [],             // FOG / ILLUSION / GLORY / DARK_CLOUD
      assistant: null,       // { type, hp }
      deal: 0,               // 이닝 종료 시 보충할 장수
    })),
  };
  game.log.push({ t: 'sys', msg: `${players.length}명의 결투 시작! (HP 40 · MP 10 · 돈 20)` });
  startInning(game, true);
  return game;
}

const alivePlayers = (g) => g.players.filter((p) => p.alive);
const pById = (g, id) => g.players.find((p) => p.id === id);
const isEnemy = (a, b) => a.id !== b.id && a.team !== b.team;
const aliveEnemies = (g, p) => g.players.filter((x) => x.alive && isEnemy(p, x));
const aliveAllies = (g, p, exceptMe = true) => g.players.filter((x) => x.alive && !isEnemy(p, x) && (!exceptMe || x.id !== p.id));
const randomAlive = (g, exceptId) => { const c = g.players.filter((p) => p.alive && p.id !== exceptId); return c.length ? c[randInt(c.length)] : null; };

function log(game, entry) {
  game.log.push(entry);
  if (game.log.length > 240) game.log.splice(0, game.log.length - 240);
}
function setFx(game, fx) { game.fx = { ...fx, n: (game.fx?.n || 0) + 1 }; }
function setCombat(game, data) { game.combat = { ...data, n: (game.combat?.n || 0) + 1 }; }
function setPlay(game, player, card, override = {}) {
  game.play = {
    n: (game.play?.n || 0) + 1, name: player.name, emoji: card.emoji, cardName: card.name,
    desc: card.desc, key: card.key, art: card.art || null, ctype: card.type, power: card.value, element: card.element, ...override,
  };
}
function setEvent(game, ev) { game.event = { ...ev, n: (game.event?.n || 0) + 1 }; }

// ---------------------------------------------------------------------------
// 자원 조작
// ---------------------------------------------------------------------------
function increaseHP(p, amount) { const b = p.hp; p.hp = Math.min(HP_CAP, p.hp + amount); if (p.hp > p.maxHp) p.maxHp = p.hp; return p.hp - b; }
function increaseMP(p, amount) { p.mp = Math.min(MP_CAP, p.mp + amount); }
function increaseYen(p, amount) { p.yen = Math.min(YEN_CAP, p.yen + amount); }

// 돈 차감 — 모자라면 돈→MP→HP 순으로 메운다.
function decreaseYen(p, amount) {
  p.yen -= amount;
  if (p.yen >= 0) return;
  let over = -p.yen; p.yen = 0;
  p.mp -= over;
  if (p.mp >= 0) return;
  over = -p.mp; p.mp = 0;
  p.hp = Math.max(0, p.hp - over);
}

// 피해 적용 — 지원자가 있으면 먼저 흡수.
function takeDamage(game, p, dmg) {
  if (dmg <= 0) return;
  if (p.assistant) {
    p.assistant.hp -= dmg;
    if (p.assistant.hp <= 0) {
      const overflow = -p.assistant.hp;
      log(game, { t: 'death', msg: `${p.name} 님의 ${PLANET_INFO[p.assistant.type].emoji} ${PLANET_INFO[p.assistant.type].label} 지원자가 쓰러졌습니다.`, playerId: p.id });
      p.assistant = null;
      dmg = overflow;
    } else {
      return; // 전부 흡수
    }
  }
  p.hp = Math.max(0, p.hp - dmg);
}

// 질병 추가 (악화 포함). 천국 상태에서 상태이상 추가 → 추락사.
function addHarm(game, p, harm) {
  if (!harm) return;
  if (p.disease === 'HEAVEN') {
    p.hp = 0; p.worseChance = 0;
    log(game, { t: 'death', msg: `${p.name} 님이 천국에서 추락했습니다!`, playerId: p.id });
    return;
  }
  if (DISEASES.includes(harm)) {
    if (p.disease) {
      const cur = DISEASES.indexOf(p.disease);
      const nw = DISEASES.indexOf(harm);
      p.disease = cur < nw ? harm : DISEASES[Math.min(DISEASES.length - 1, cur + 1)];
    } else p.disease = harm;
    p.worseChance = 0;
    log(game, { t: 'poison', msg: `${p.name} 님이 ${DISEASE_INFO[p.disease].emoji} ${DISEASE_INFO[p.disease].label}에 걸렸습니다.`, playerId: p.id });
  } else if (HARMS.includes(harm) && !p.harms.includes(harm)) {
    p.harms.push(harm);
    log(game, { t: 'poison', msg: `${p.name} 님이 ${HARM_INFO[harm].emoji} ${HARM_INFO[harm].label} 상태가 되었습니다.`, playerId: p.id });
  }
}
function removeAllHarms(p, onlyLower = false) {
  if (!onlyLower) { p.disease = ''; p.worseChance = 0; p.harms = []; return; }
  if (p.disease === 'COLD' || p.disease === 'FEVER') { p.disease = ''; p.worseChance = 0; }
  p.harms = p.harms.filter((h) => h !== 'FOG' && h !== 'GLORY');
}

// ---------------------------------------------------------------------------
// 손패 / 기술
// ---------------------------------------------------------------------------
function draw(player, n = 1) {
  for (let i = 0; i < n; i++) {
    if (player.hand.length >= HAND_CAP) break;
    player.hand.push(makeCard(drawKey()));
  }
}
function removeCardAt(player, idx) { return (idx >= 0 && idx < player.hand.length) ? player.hand.splice(idx, 1)[0] : null; }
function dealItem(player, key) { if (player.hand.length < HAND_CAP) player.hand.push(makeCard(key)); }

// ---------------------------------------------------------------------------
// 이닝(차례) 흐름
// ---------------------------------------------------------------------------
function nextAttacker(game) {
  const n = game.players.length;
  for (let i = 0; i < n; i++) {
    game.orderPtr++;
    if (game.orderPtr >= game.order.length) { shuffle(game.order); game.orderPtr = 0; }
    const id = game.order[game.orderPtr];
    const p = pById(game, id);
    if (p && p.alive) return p;
  }
  return alivePlayers(game)[0] || null;
}

function startInning(game, first = false) {
  if (!game.order.length) game.order = shuffle(game.players.map((p) => p.id));
  const atk = nextAttacker(game);
  if (!atk) return;
  game.turn++;
  game.inning = { attackerId: atk.id, death: false, disease: false, assistant: false };
  log(game, { t: 'turn', msg: `${atk.name} 님의 차례입니다.`, playerId: atk.id });
}

export function currentAttacker(game) { return game.inning ? pById(game, game.inning.attackerId) : null; }

// 이닝 종료 후처리(사망→질병→지원자). 입력 대기(pending/queue)가 생기면 false 반환.
function postCombat(game) {
  // 1) 사망 처리 (부활/단말마 발동)
  if (!game.inning.death) {
    if (!resolveDeaths(game)) return false; // 부활/단말마가 큐를 채우면 다시 처리
    game.inning.death = true;
  }
  if (game.queue.length || game.pending) return false;
  if (checkWin(game)) return true;

  // 2) 질병 진행 (공격자에게)
  if (!game.inning.disease) {
    game.inning.disease = true;
    const atk = currentAttacker(game);
    if (atk && atk.alive && atk.disease) tickDisease(game, atk);
    if (!resolveDeaths(game)) return false;
    if (game.queue.length || game.pending) return false;
    if (checkWin(game)) return true;
  }

  // 3) 지원자 공격 기회 (공격자의 적들)
  if (!game.inning.assistant) {
    game.inning.assistant = true;
    const atk = currentAttacker(game);
    if (atk) {
      for (const p of game.players) {
        if (!p.alive || !p.assistant || !isEnemy(p, atk)) continue;
        if (Math.random() < ASSISTANT_CHANCE) queueAssistantAttack(game, p, atk);
      }
    }
    if (game.queue.length) { pumpQueue(game); return false; }
  }

  return true; // 이닝 완전 종료
}

function endInning(game) {
  // 모든 생존자 보충
  for (const p of game.players) {
    if (!p.alive) { p.deal = 0; continue; }
    if (p.deal > 0) { draw(p, p.deal); p.deal = 0; }
  }
  if (checkWin(game)) return;
  startInning(game);
}

// pending/queue 가 모두 비면 이닝 후처리로 넘어가고, 끝나면 다음 이닝 시작.
function advance(game) {
  if (game.pending) return;
  if (game.queue.length) { pumpQueue(game); return; }
  if (game.phase !== 'playing') return;
  if (postCombat(game)) endInning(game);
}

function tickDisease(game, p) {
  // 악화 판정
  let worsened = false;
  if (Math.random() * 100 < p.worseChance) { worsened = true; addHarm(game, p, p.disease); }
  else p.worseChance++;
  if (!p.alive || p.hp <= 0) return;
  const info = DISEASE_INFO[p.disease];
  if (!info) return;
  if (info.dmg >= 0) {
    takeDamage(game, p, info.dmg);
    log(game, { t: 'poison', msg: `${p.name} 님이 ${info.emoji} ${info.label}으로 ${info.dmg} 피해${worsened ? ' (악화!)' : ''}.`, playerId: p.id });
    setFx(game, { type: 'ailment', targetId: p.id, amount: info.dmg, ailment: p.disease });
  } else {
    const h = increaseHP(p, -info.dmg);
    log(game, { t: 'heal', msg: `${p.name} 님이 ${info.emoji} ${info.label}으로 ${h} 회복.`, playerId: p.id });
    setFx(game, { type: 'heal', targetId: p.id, amount: h });
  }
}

// ---------------------------------------------------------------------------
// 사망 / 승리
// ---------------------------------------------------------------------------
// 죽은 플레이어 처리. 부활/단말마가 발동하면 큐를 채우고 false 반환(추가 처리 필요).
function resolveDeaths(game) {
  for (const p of game.players) {
    if (p.alive && p.hp <= 0) {
      // 부활?
      const rIdx = p.hand.findIndex((c) => c.attackExtra === 'REVIVE');
      if (alivePlayers(game).length >= 2 && rIdx >= 0) {
        const card = removeCardAt(p, rIdx);
        increaseHP(p, card.value || 30);
        log(game, { t: 'heal', msg: `🪶 ${p.name} 님이 부활했습니다! (HP ${p.hp})`, playerId: p.id });
        setFx(game, { type: 'heal', targetId: p.id, amount: card.value || 30 });
        continue;
      }
      // 사망
      killPlayer(game, p);
      // 단말마?
      const dIdx = p.hand.findIndex((c) => c.attackExtra === 'DYING_ATTACK');
      if (alivePlayers(game).length >= 1 && dIdx >= 0) {
        const card = p.hand[dIdx];
        const target = randomAlive(game, p.id);
        if (target) {
          removeCardAt(p, dIdx);
          const ad = makeAttackData(p, target, [card], { forced: true });
          ad.damage = 30; ad.element = 'neutral'; ad.attackKind = 'ATK';
          ad.cardName = card.name; ad.cardEmoji = card.emoji; ad.cardKey = card.key;
          game.queue.push(ad);
          log(game, { t: 'attack', msg: `💥 ${p.name} 님의 단말마! ${target.name} 님에게 30 데미지.`, playerId: p.id, targetId: target.id });
        }
      }
    }
  }
  if (game.queue.length) { pumpQueue(game); return false; }
  return true;
}

function killPlayer(game, p) {
  if (!p.alive) return;
  p.alive = false; p.hand = []; p.magics = []; p.disease = ''; p.harms = []; p.assistant = null;
  log(game, { t: 'death', msg: `${p.name} 님이 쓰러졌습니다!`, playerId: p.id });
  setFx(game, { type: 'death', targetId: p.id });
}

function checkWin(game) {
  if (game.phase !== 'playing') return true;
  const living = alivePlayers(game);
  const teams = new Set(living.map((p) => p.team));
  if (teams.size <= 1) {
    game.phase = 'finished';
    game.winnerId = living[0]?.id ?? null;
    game.winnerTeam = living[0]?.team ?? null;
    game.pending = null; game.queue = [];
    const names = living.map((p) => p.name).join(', ');
    log(game, { t: 'win', msg: names ? `${names} 승리! 🏆` : '무승부.', playerId: living[0]?.id ?? null });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 공격 데이터(AttackData)
// ---------------------------------------------------------------------------
function makeAttackData(attacker, defender, pieces, opts = {}) {
  return {
    kind: 'attack',
    attackerId: attacker.id, defenderId: defender.id, weaponOwnerId: attacker.id,
    pieces, element: 'neutral', damage: -1, hit: 0, extra: [], harm: '',
    attackKind: pieces[0]?.attackKind || 'ATK', cardName: pieces[0]?.name, cardEmoji: pieces[0]?.emoji, cardKey: pieces[0]?.key, cardArt: pieces[0]?.art || null,
    reflects: 0, comboCount: pieces.length, forced: !!opts.forced, isCounter: !!opts.isCounter,
    decidedValue: opts.decidedValue ?? null, magicCast: !!opts.magicCast,
    firstType: pieces[0]?.type || 'weapon', assistant: opts.assistant || null, mortarHolderId: null,
  };
}

// 명령(조각 묶음)을 해석해 데미지/속성/특수효과를 ad 에 채운다.
function resolveCommand(game, attacker, ad) {
  const pieces = ad.pieces;
  let damage = -1, element = null, massive = false;
  const extra = [];
  let magicalUsed = false;

  // MAGIC_FREE 인덱스(직전 마법을 무료 시전) 표시
  const magicFreeAt = new Set();
  for (let i = 1; i < pieces.length; i++) if (pieces[i].attackExtra === 'MAGIC_FREE') { magicFreeAt.add(i - 1); break; }

  for (let i = 0; i < pieces.length; i++) {
    const it = pieces[i];
    const isMagicFree = magicFreeAt.has(i) || it.attackExtra === 'MAGIC_FREE';

    // 콤보 특수
    if (it.attackExtra === 'INCREASE_ATK') { if (damage < 0) damage = 0; damage += it.value; }
    else if (it.attackExtra === 'DOUBLE_ATK') { if (damage > 0) damage *= 2; }
    else if (it.attackExtra === 'WIDE_ATK') { massive = true; ad.hit = 100; }
    else if (it.attackExtra === 'MAGICAL') {
      magicalUsed = true;
      damage = attacker.mp * 2;
      extra.push('MAGICAL');
    }
    else if (it.attackExtra === 'PESTLE') {
      // 절구 보유자 탐색
      let holder = null;
      for (const p of game.players) { if (!p.dead && p.alive && p.hand.some((c) => c.attackExtra === 'MORTAR')) { holder = p; break; } }
      if (holder) { ad.defenderId = holder.id; ad.mortarHolderId = holder.id; damage = 999; }
      else { const t = randomAlive(game, attacker.id); if (t) ad.defenderId = t.id; damage = 999; }
    }
    else if (it.attackExtra && !['ADD_ATTRIBUTE', 'MAGIC_FREE'].includes(it.attackExtra)) {
      extra.push(it.attackExtra);
    }

    // ATK 본체
    if (it.attackKind === 'ATK' && it.attackExtra !== 'PESTLE') {
      let atk = it.value;
      if (ad.decidedValue != null && (it.attackExtra === 'DYING_ATTACK' || ad.isCounter)) atk = ad.decidedValue;
      if (it.hit > 0 && !massive) { massive = true; ad.hit = it.hit; }
      if (damage < 0 && !magicalUsed) damage = atk;
    }

    // 속성 합성
    if (element === null || element === 'light' || it.attackExtra === 'ADD_ATTRIBUTE') {
      if (it.element && it.element !== 'neutral') element = it.element;
      else if (element === null) element = 'neutral';
    } else if (element !== it.element && it.element !== 'light' && it.element !== 'neutral') {
      element = 'neutral'; // 속성 혼합 → 무
    }

    // 흡혈 등 표시되는 harm
    if (['COLD', 'FEVER', 'HELL', 'HEAVEN', 'FOG', 'ILLUSION', 'GLORY', 'DARK_CLOUD'].includes(it.attackExtra)) ad.harm = it.attackExtra;
  }

  if (magicalUsed) attacker.mp = 0;
  ad.damage = damage;
  ad.element = element || 'neutral';
  ad.extra = extra;
  ad.massive = massive;
  return ad;
}

// 마법 시전 비용/습득 처리, 조각 손패에서 제거. (forced 면 건너뜀)
function spendPieces(game, attacker, pieces, isAbilityCast) {
  if (isAbilityCast) return; // 기술 재시전은 아래에서 별도 처리
  const magicFreeAt = new Set();
  for (let i = 1; i < pieces.length; i++) if (pieces[i].attackExtra === 'MAGIC_FREE') { magicFreeAt.add(i - 1); break; }
  pieces.forEach((it, i) => {
    attacker.deal++;
    if (it.type === 'magic') {
      const free = magicFreeAt.has(i);
      if (!free) attacker.mp = Math.max(0, attacker.mp - (it.mp || 0));
      if (!attacker.magics.includes(it.key)) attacker.magics.push(it.key); // 습득
    }
  });
}

// ---------------------------------------------------------------------------
// 행동 (공격자)
// ---------------------------------------------------------------------------
export function performAction(game, playerId, action) {
  if (game.phase !== 'playing') return err('게임이 종료되었습니다.');
  if (game.pending) return err('방어자의 응답을 기다리는 중입니다.');
  if (game.queue.length) return err('아직 처리 중입니다.');
  const player = currentAttacker(game);
  if (!player || player.id !== playerId) return err('당신의 차례가 아닙니다.');
  if (!player.alive) return err('탈락했습니다.');

  switch (action.type) {
    case 'attack':  return doAttack(game, player, action);
    case 'castMagic': return doCastMagic(game, player, action); // 습득 기술 재시전
    case 'use':     return doUse(game, player, action);         // 잡화/마법(비공격) 사용
    case 'trade':   return doTrade(game, player, action);
    case 'discard': return doDiscard(game, player, action);
    case 'pray':    return doPray(game, player);
    case 'pass':    return doPass(game, player);
    default:        return err('알 수 없는 행동입니다.');
  }
}

// 무기/마법 + 콤보 공격
function doAttack(game, player, action) {
  const base = player.hand[action.cardIndex];
  if (!base) return err('그런 카드가 없습니다.');
  if (!base.attackKind || base.type === 'protector' || base.type === 'trade') return err('공격할 수 없는 카드입니다.');
  if (base.attackKind !== 'ATK') return err('공격 카드가 아닙니다.');
  if (base.type === 'magic' && player.mp < (base.mp || 0)) return err(`MP가 부족합니다 (필요 ${base.mp}).`);

  // 콤보 부품
  const addonIdx = Array.isArray(action.addons) ? [...new Set(action.addons)].filter((i) => i !== action.cardIndex) : [];
  const addons = addonIdx.map((i) => player.hand[i]);
  if (addons.some((a) => !a || !['INCREASE_ATK', 'DOUBLE_ATK', 'WIDE_ATK', 'ADD_ATTRIBUTE', 'MAGIC_FREE'].includes(a.attackExtra))) return err('콤보에 합칠 수 없는 카드가 있습니다.');

  const pieces = [base, ...addons];
  const wide = pieces.some((p) => p.attackExtra === 'WIDE_ATK') || base.attackExtra === 'PESTLE';
  let target = pById(game, action.targetId);
  if (!base.attackExtra || base.attackExtra !== 'PESTLE') {
    if (!wide) {
      if (!target) return err('대상이 없습니다.');
      if (!target.alive) return err('이미 탈락한 대상입니다.');
      if (target.id === player.id) return err('자신을 공격할 수 없습니다.');
      if (target.team === player.team) return err('같은 팀은 공격할 수 없습니다.');
    } else {
      target = aliveEnemies(game, player)[0];
      if (!target) return err('공격할 적이 없습니다.');
    }
  } else {
    target = randomAlive(game, player.id) || player;
  }

  const ad = makeAttackData(player, target, pieces, {});
  resolveCommand(game, player, ad);
  // FOG: 공격이 무작위로 빗나감
  applyFogRetarget(game, player, ad);

  // 비용/습득/제거
  spendPieces(game, player, pieces, false);
  for (const i of [action.cardIndex, ...addonIdx].sort((a, b) => b - a)) removeCardAt(player, i);

  ad.cardName = addons.length ? `${base.name} +${addons.length}콤보` : base.name;
  ad.cardEmoji = base.emoji; ad.cardKey = base.key;
  setPlay(game, player, { ...base, name: ad.cardName }, { power: Math.max(0, ad.damage), element: ad.element });
  log(game, { t: 'attack', msg: `${player.name} 님이 ${base.emoji} ${ad.cardName}(으)로 공격! (${Math.max(0, ad.damage)} ${elLabel(ad.element)}${ad.massive ? ' 광역' : ''})`, playerId: player.id, targetId: target.id });

  enqueueAttack(game, ad);
  return ok();
}

// 습득한 마법 기술 재시전 (MP만 소모, 손패 소모 없음)
function doCastMagic(game, player, action) {
  const key = action.abilityKey;
  if (!player.magics.includes(key)) return err('습득하지 않은 기술입니다.');
  const def = CARDS[key];
  if (!def) return err('알 수 없는 기술입니다.');
  if (player.mp < (def.mp || 0)) return err(`MP가 부족합니다 (필요 ${def.mp}).`);
  const card = makeCard(key);

  if (def.attackKind === 'ATK') {
    const target = pById(game, action.targetId);
    if (!target || !target.alive || target.id === player.id || target.team === player.team) return err('대상이 올바르지 않습니다.');
    player.mp -= (def.mp || 0); player.deal++;
    const ad = makeAttackData(player, target, [card], { magicCast: true });
    resolveCommand(game, player, ad);
    applyFogRetarget(game, player, ad);
    ad.cardName = card.name; ad.cardEmoji = card.emoji; ad.cardKey = card.key;
    setPlay(game, player, card, { power: Math.max(0, ad.damage), element: ad.element });
    log(game, { t: 'attack', msg: `${player.name} 님이 ${card.emoji} ${card.name} 기술 시전! (${Math.max(0, ad.damage)} ${elLabel(ad.element)})`, playerId: player.id, targetId: target.id });
    enqueueAttack(game, ad);
    return ok();
  }
  // 비공격 마법(치유/MP) — 자신에게
  player.mp -= (def.mp || 0); player.deal++;
  applySelfKind(game, player, card);
  setPlay(game, player, card);
  advance(game);
  return ok();
}

// 잡화/비공격 마법/상태이상 부여 등 "사용"
function doUse(game, player, action) {
  const card = player.hand[action.cardIndex];
  if (!card) return err('그런 카드가 없습니다.');
  if (card.type === 'protector') return err('방어구는 방어 시에만 사용합니다.');
  if (card.type === 'trade') return err('거래 카드입니다.');
  if (card.type === 'magic' && card.attackKind === 'ATK') return err('공격 마법은 공격으로 사용하세요.');
  if (card.type === 'magic' && player.mp < (card.mp || 0)) return err(`MP가 부족합니다 (필요 ${card.mp}).`);

  const kind = card.attackKind;
  const TARGET_ENEMY = ['ADD_HARM', 'ABSORB_YEN', 'REMOVE_ITEMS', 'REMOVE_ABILITIES', 'ADD_ITEM'];

  // 마법 비용/습득
  if (card.type === 'magic') { player.mp = Math.max(0, player.mp - (card.mp || 0)); if (!player.magics.includes(card.key)) player.magics.push(card.key); }

  if (TARGET_ENEMY.includes(kind)) {
    const target = pById(game, action.targetId);
    if (!target || !target.alive) return err('대상이 없습니다.');
    if (target.id === player.id || target.team === player.team) return err('대상이 올바르지 않습니다.');
    removeCardAt(player, action.cardIndex); player.deal++;
    applyEnemyKind(game, player, target, card);
    setPlay(game, player, card);
    advance(game);
    return ok();
  }

  if (kind === 'MYSTERY') { removeCardAt(player, action.cardIndex); player.deal++; doMystery(game, player, card); advance(game); return ok(); }
  if (kind === 'PESTLE') return doAttack(game, player, { cardIndex: action.cardIndex, addons: [] });

  // 그 외 자기 대상
  removeCardAt(player, action.cardIndex); player.deal++;
  applySelfKind(game, player, card);
  setPlay(game, player, card);
  advance(game);
  return ok();
}

function applySelfKind(game, player, card) {
  switch (card.attackKind) {
    case 'INCREASE_HP': { const h = increaseHP(player, card.value); log(game, { t: 'heal', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 HP ${h} 회복.`, playerId: player.id }); setFx(game, { type: 'heal', targetId: player.id, amount: h }); break; }
    case 'INCREASE_MP': { const b = player.mp; increaseMP(player, card.value); log(game, { t: 'heal', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 MP ${player.mp - b} 회복.`, playerId: player.id }); setFx(game, { type: 'heal', targetId: player.id, amount: 0 }); break; }
    case 'INCREASE_YEN': { increaseYen(player, card.value); log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 돈 ${card.value} 획득.`, playerId: player.id }); break; }
    case 'SCATTER_YEN': { for (const p of alivePlayers(game)) increaseYen(p, card.value); log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name} — 모두 돈 ${card.value}!`, playerId: player.id }); break; }
    case 'REMOVE_LOWER_HARMS': { removeAllHarms(player, true); log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 가벼운 상태이상 해제.`, playerId: player.id }); setFx(game, { type: 'heal', targetId: player.id, amount: 0 }); break; }
    case 'REMOVE_ALL_HARMS': { removeAllHarms(player, false); log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 모든 상태이상 해제.`, playerId: player.id }); setFx(game, { type: 'heal', targetId: player.id, amount: 0 }); break; }
    case 'SET_ASSISTANT': { player.assistant = { type: PLANETS[randInt(PLANETS.length)], hp: ASSISTANT_HP }; log(game, { t: 'support', msg: `${player.name} 님이 ${PLANET_INFO[player.assistant.type].emoji} ${PLANET_INFO[player.assistant.type].label} 지원자를 소환!`, playerId: player.id }); setFx(game, { type: 'summon', targetId: player.id }); break; }
    case 'INCREASE_OR_DECREASE_HP': {
      const up = randInt(2) === 1;
      if (up) { const h = increaseHP(player, card.value || 10); log(game, { t: 'heal', msg: `${player.name} 님 ${card.emoji} ${card.name}: HP +${h}!`, playerId: player.id }); setFx(game, { type: 'heal', targetId: player.id, amount: h }); }
      else { takeDamage(game, player, card.value || 10); log(game, { t: 'attack', msg: `${player.name} 님 ${card.emoji} ${card.name}: HP -${card.value || 10}!`, playerId: player.id }); setFx(game, { type: 'hit', targetId: player.id, amount: card.value || 10 }); }
      break;
    }
    default: log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name} 사용.`, playerId: player.id });
  }
}

function applyEnemyKind(game, player, target, card) {
  switch (card.attackKind) {
    case 'ADD_HARM': { addHarm(game, target, card.attackExtra); setFx(game, { type: 'hit', targetId: target.id, amount: 0 }); break; }
    case 'ABSORB_YEN': { const s = Math.min(target.yen, card.value); decreaseYen(target, s); increaseYen(player, s); log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 ${target.name} 님의 돈 ${s} 강탈.`, playerId: player.id, targetId: target.id }); break; }
    case 'REMOVE_ITEMS': { if (target.hand.length) { const it = target.hand.splice(randInt(target.hand.length), 1)[0]; log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name} — ${target.name} 님의 ${it.emoji}${it.name} 제거!`, playerId: player.id, targetId: target.id }); } break; }
    case 'REMOVE_ABILITIES': { if (target.magics.length) { const k = target.magics.splice(randInt(target.magics.length), 1)[0]; const d = CARDS[k]; log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name} — ${target.name} 님의 기술 ${d?.name || ''} 삭제!`, playerId: player.id, targetId: target.id }); } break; }
    case 'ADD_ITEM': { dealItem(target, drawKey()); log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} ${card.name}(으)로 ${target.name} 님에게 아이템을 떠넘김.`, playerId: player.id, targetId: target.id }); break; }
  }
}

// 행성 미스터리
function doMystery(game, player, card) {
  const planet = PLANETS[randInt(PLANETS.length)];
  const info = PLANET_INFO[planet];
  log(game, { t: 'event', msg: `🎱 ${player.name} 님의 미스터리 → ${info.emoji} ${info.label}! (${info.desc})`, playerId: player.id });
  setEvent(game, { source: 'mystery', name: info.label, emoji: info.emoji, kind: 'mystery', msg: info.desc, effect: info.desc });
  switch (planet) {
    case 'MARS': for (const p of game.players) if (p.alive) addHarm(game, p, 'FEVER'); break;
    case 'MERCURY': for (const p of game.players) if (p.alive) addHarm(game, p, 'FOG'); break;
    case 'JUPITER': for (const p of game.players) if (p.alive) addHarm(game, p, 'ILLUSION'); break;
    case 'SATURN': for (const p of game.players) if (p.alive) p.hp = 1; break;
    case 'URANUS': { const t = randomAlive(game); if (t) { takeDamage(game, t, 60); setFx(game, { type: 'hit', targetId: t.id, amount: 60 }); } break; }
    case 'PLUTO': for (const e of aliveEnemies(game, player)) { if (Math.random() < 0.75) { e.hp = 0; setFx(game, { type: 'hit', targetId: e.id, amount: 30 }); } } break;
    case 'NEPTUNE': increaseHP(player, 60); setFx(game, { type: 'heal', targetId: player.id, amount: 60 }); break;
    case 'VENUS': for (const p of game.players) if (p.alive) p.yen = 99; break;
    case 'EARTH': {
      const counts = game.players.map((p) => p.alive ? p.hand.length : 0);
      const pool = []; game.players.forEach((p) => { if (p.alive) { pool.push(...p.hand); p.hand = []; } });
      shuffle(pool);
      game.players.forEach((p, i) => { if (p.alive) { p.hand = pool.splice(0, counts[i]); } });
      break;
    }
    case 'MOON': for (const p of game.players) if (p.alive) p.assistant = { type: PLANETS[randInt(PLANETS.length)], hp: ASSISTANT_HP }; break;
  }
}

// 거래 (환전/구매/판매)
function doTrade(game, player, action) {
  const card = player.hand[action.cardIndex];
  if (!card || card.type !== 'trade') return err('거래 카드가 아닙니다.');

  if (card.attackKind === 'EXCHANGE') {
    const hp = Math.max(1, Math.floor(action.hp ?? player.hp));
    const mp = Math.max(0, Math.floor(action.mp ?? player.mp));
    const yen = Math.max(0, Math.floor(action.yen ?? player.yen));
    if (hp + mp + yen !== player.hp + player.mp + player.yen) return err('합계가 현재 자원과 같아야 합니다.');
    if (hp > HP_CAP || mp > MP_CAP || yen > YEN_CAP) return err('상한(99)을 초과했습니다.');
    removeCardAt(player, action.cardIndex); player.deal++;
    player.hp = hp; player.maxHp = Math.max(player.maxHp, hp); player.mp = mp; player.yen = yen;
    log(game, { t: 'support', msg: `${player.name} 님이 ${card.emoji} 환전 — HP${hp}/MP${mp}/돈${yen}.`, playerId: player.id });
    setPlay(game, player, card);
    advance(game);
    return ok();
  }

  const target = pById(game, action.targetId);
  if (!target || !target.alive) return err('대상이 없습니다.');
  if (target.id === player.id) return err('자신과 거래할 수 없습니다.');

  if (card.attackKind === 'BUY') {
    if (!target.hand.length) return err('상대가 가진 아이템이 없습니다.');
    if (player.hand.length >= HAND_CAP) return err('손패가 가득 찼습니다.');
    removeCardAt(player, action.cardIndex); player.deal++;
    game.pending = {
      kind: 'trade', tradeType: 'buy', partyA: player.id, partyB: target.id, targetId: target.id, reflects: 0,
      payerId: player.id, receiverId: target.id, itemFromId: target.id, itemToId: player.id,
      cardName: card.name, cardEmoji: card.emoji,
    };
    log(game, { t: 'support', msg: `${player.name} 님이 ${target.name} 님에게 ${card.emoji} 구매 제안! (수락/반사)`, playerId: player.id, targetId: target.id });
    setPlay(game, player, card);
    setFx(game, { type: 'cast', attackerId: player.id, targetId: target.id, element: 'neutral', emoji: card.emoji });
    return ok();
  }
  if (card.attackKind === 'SELL') {
    if (player.hand.length < 2) return err('판매할 아이템이 없습니다.');
    if (target.hand.length >= HAND_CAP) return err('상대 손패가 가득 찼습니다.');
    removeCardAt(player, action.cardIndex); player.deal++;
    game.pending = {
      kind: 'trade', tradeType: 'sell', partyA: player.id, partyB: target.id, targetId: target.id, reflects: 0,
      payerId: target.id, receiverId: player.id, itemFromId: player.id, itemToId: target.id,
      cardName: card.name, cardEmoji: card.emoji,
    };
    log(game, { t: 'support', msg: `${player.name} 님이 ${target.name} 님에게 ${card.emoji} 판매 강요! (수락/반사)`, playerId: player.id, targetId: target.id });
    setPlay(game, player, card);
    setFx(game, { type: 'cast', attackerId: player.id, targetId: target.id, element: 'neutral', emoji: card.emoji });
    return ok();
  }
  return err('알 수 없는 거래입니다.');
}

function doDiscard(game, player, action) {
  const idxs = (Array.isArray(action.cardIndexes) ? action.cardIndexes : [action.cardIndex]).filter((i) => i != null);
  if (!idxs.length) return err('버릴 카드를 고르세요.');
  for (const i of [...new Set(idxs)].sort((a, b) => b - a)) removeCardAt(player, i);
  player.deal += idxs.length;
  log(game, { t: 'pass', msg: `${player.name} 님이 카드 ${idxs.length}장을 버렸습니다.`, playerId: player.id });
  advance(game);
  return ok();
}

function doPray(game, player) {
  if (player.hand.some((c) => c.type === 'weapon' && c.attackKind === 'ATK' && !c.attackExtra)) {
    return err('무기가 있을 때는 기도할 수 없습니다.');
  }
  player.deal++;
  log(game, { t: 'pray', msg: `${player.name} 님이 기도했습니다.`, playerId: player.id });
  advance(game);
  return ok();
}
function doPass(game, player) {
  player.deal++;
  log(game, { t: 'pass', msg: `${player.name} 님의 차례를 넘깁니다.`, playerId: player.id });
  advance(game);
  return ok();
}

// FOG: 공격이 무작위 대상으로 빗나간다.
function applyFogRetarget(game, attacker, ad) {
  if (!attacker.harms.includes('FOG')) return;
  if (ad.massive) return;
  const def = pById(game, ad.defenderId);
  if (!def) return;
  const pool = isEnemy(attacker, def) ? aliveEnemies(game, attacker) : aliveAllies(game, attacker, false);
  if (pool.length) { const nt = pool[randInt(pool.length)]; ad.defenderId = nt.id; }
}

// 지원자(행성)의 자동 공격을 큐에 넣는다.
function queueAssistantAttack(game, owner, attacker) {
  const a = owner.assistant; if (!a) return;
  const spec = ASSISTANT_ATTACK[a.type];
  const target = (spec.element && spec.value) ? (Math.random() < 0.85 ? attacker : (randomAlive(game, owner.id) || attacker)) : owner;
  const ad = makeAttackData(owner, target, [{ name: `${PLANET_INFO[a.type].label} 지원자`, emoji: PLANET_INFO[a.type].emoji, key: null, attackKind: 'ATK', type: 'magic' }], { forced: true, assistant: a.type });
  ad.damage = spec.value; ad.element = spec.element; ad.hit = spec.hit || 0; ad.harm = spec.harm || '';
  ad.massive = false; ad.cardName = `${PLANET_INFO[a.type].label} 지원자`; ad.cardEmoji = PLANET_INFO[a.type].emoji;
  log(game, { t: 'attack', msg: `${PLANET_INFO[a.type].emoji} ${owner.name} 님의 지원자(${PLANET_INFO[a.type].label})가 ${target.name} 님을 공격!`, playerId: owner.id, targetId: target.id });
  game.queue.push(ad);
}

// ---------------------------------------------------------------------------
// 공격 큐 처리
// ---------------------------------------------------------------------------
// 명령을 큐에 적재 (광역이면 적마다 분할).
function enqueueAttack(game, ad) {
  if (ad.massive) {
    const attacker = pById(game, ad.attackerId);
    const enemies = aliveEnemies(game, attacker);
    if (!enemies.length) { advance(game); return; }
    for (const e of enemies) { const c = cloneAd(ad); c.defenderId = e.id; c.massive = true; game.queue.push(c); }
  } else {
    game.queue.push(ad);
  }
  pumpQueue(game);
}

function cloneAd(ad) { return { ...ad, extra: [...ad.extra], pieces: ad.pieces }; }

// 큐에서 다음 공격을 꺼내 pending 으로. 방어 불필요(자해/미스/즉시)면 즉시 해결.
function pumpQueue(game) {
  if (game.pending) return;
  while (game.queue.length) {
    const ad = game.queue.shift();
    const defender = pById(game, ad.defenderId);
    const attacker = pById(game, ad.attackerId);
    if (!defender || !defender.alive) continue; // 대상 사망 → 건너뜀
    // 명중 판정 (먹구름이면 무조건 명중)
    const missed = !defender.harms.includes('DARK_CLOUD') && ad.hit > 0 && (randInt(100) + 1) > ad.hit;
    if (missed) {
      log(game, { t: 'defend', msg: `${ad.cardEmoji} 공격이 ${defender.name} 님에게 빗나갔습니다!`, playerId: defender.id });
      setFx(game, { type: 'miss', targetId: defender.id });
      continue;
    }
    // 자해(절구/단말마 self) → 즉시 적용
    if (ad.defenderId === ad.attackerId) { resolveHit(game, ad); continue; }
    // 비전투(거래는 따로) — 일반 공격은 방어 기회 제공
    ad.targetId = ad.defenderId; // server/driveBots 가 targetId 로 방어자를 찾음
    game.pending = ad;
    return; // 방어 입력 대기
  }
  advance(game);
}

// 방어 없이 명중 데미지/효과 적용.
function resolveHit(game, ad) {
  const attacker = pById(game, ad.attackerId);
  const defender = pById(game, ad.defenderId);
  if (!defender) return;
  applyAttackEffects(game, ad, attacker, defender);
}

// 실제 데미지/속성/부가효과 적용.
function applyAttackEffects(game, ad, attacker, defender) {
  const dmg = Math.max(0, ad.damage);
  const hasDamage = dmg > 0 || ad.element === 'dark';
  if (ad.element === 'dark' && (dmg > 0 || ad.damage === 0 && ad.attackKind === 'ATK')) {
    // 暗: 통과하면 즉사
    takeDamage(game, defender, 999);
    setFx(game, { type: 'hit', targetId: defender.id, amount: 999 });
    log(game, { t: 'death', msg: `${defender.name} 님이 暗 피해로 즉사!`, playerId: defender.id });
  } else if (dmg > 0) {
    if (ad.extra.includes('ABSORB_HP') && attacker) increaseHP(attacker, dmg);
    if (ad.extra.includes('DAMAGE_TO_SELF') && attacker) takeDamage(game, attacker, dmg);
    takeDamage(game, defender, dmg);
    setFx(game, { type: 'hit', targetId: defender.id, amount: dmg });
  }
  if (hasDamage && ad.harm && defender.alive) addHarm(game, defender, ad.harm);
}

// ---------------------------------------------------------------------------
// 방어 (방어자)
// ---------------------------------------------------------------------------
export function performDefense(game, playerId, action) {
  if (game.phase !== 'playing') return err('게임이 종료되었습니다.');
  const pending = game.pending;
  if (!pending) return err('방어할 공격이 없습니다.');
  if (pending.targetId !== playerId && pending.defenderId !== playerId) return err('당신은 방어자가 아닙니다.');
  const defender = pById(game, playerId);
  if (!defender || !defender.alive) return err('잘못된 방어자입니다.');

  if (pending.kind === 'trade') {
    if (action.type === 'accept') return tradeAccept(game, defender);
    if (action.type === 'reflect') return tradeReflect(game, defender, action);
    return err('수락 또는 반사를 선택하세요.');
  }
  switch (action.type) {
    case 'defend':  return defendWith(game, defender, action);  // 방어구/반격/특수 1장
    case 'take':    return defendTake(game, defender);
    default:        return err('알 수 없는 방어입니다.');
  }
}

// 방어: 방어구 여러 장을 겹쳐 낼 수 있다 (방패 누적 + 반격 + 속성해제).
// 반사/튕김/무효 특수 방어구는 단독으로만 사용.
function defendWith(game, defender, action) {
  const ad = game.pending;
  const idxs = (Array.isArray(action.cardIndexes) ? action.cardIndexes : [action.cardIndex]).filter((i) => i != null);
  if (!idxs.length) return err('방어 카드를 고르세요.');
  const uniq = [...new Set(idxs)];
  const cards = uniq.map((i) => defender.hand[i]);
  if (cards.some((c) => !c || c.type !== 'protector')) return err('방어구가 아닙니다.');

  const firstIsMagic = ad.firstType === 'magic';
  const firstIsWeapon = ad.firstType === 'weapon';
  const SPECIAL = ['REFLECT_ANY', 'REFLECT_WEAPON', 'REFLECT_MAGIC', 'FLICK_WEAPON', 'FLICK_MAGIC', 'BLOCK_WEAPON', 'BLOCK_MAGIC'];

  // 특수 방어구(반사/튕김/무효)는 단독으로만
  const special = cards.find((c) => SPECIAL.includes(c.defenseExtra));
  if (special) {
    if (cards.length > 1) return err('반사·튕김·무효 방어구는 한 장만 사용할 수 있습니다.');
    const de = special.defenseExtra; const i0 = uniq[0];
    if (de === 'REFLECT_ANY' || (de === 'REFLECT_WEAPON' && firstIsWeapon) || (de === 'REFLECT_MAGIC' && firstIsMagic)) return doReflect(game, defender, { cardIndex: i0 }, special);
    if ((de === 'FLICK_WEAPON' && firstIsWeapon) || (de === 'FLICK_MAGIC' && firstIsMagic)) return doFlick(game, defender, { cardIndex: i0 }, special);
    if ((de === 'BLOCK_WEAPON' && firstIsWeapon) || (de === 'BLOCK_MAGIC' && firstIsMagic)) {
      removeCardAt(defender, i0); defender.deal++;
      log(game, { t: 'defend', msg: `${defender.name} 님이 ${special.emoji} ${special.name}(으)로 공격을 완전 무효화!`, playerId: defender.id });
      setFx(game, { type: 'block', targetId: defender.id });
      setCombat(game, combatBase(game, ad, defender, special, { mode: 'block', blocked: ad.damage, damage: 0 }));
      return resolvePending(game);
    }
    return err('이 공격에는 사용할 수 없는 방어구입니다.');
  }

  // 속성 해제 (있으면 먼저 적용 → 무속성화)
  const hasDispel = cards.some((c) => c.defenseExtra === 'REMOVE_ATTRIBUTE');
  if (hasDispel) ad.element = 'neutral';
  const dispelOnly = cards.length === 1 && hasDispel;
  if (dispelOnly) {
    removeCardAt(defender, uniq[0]); defender.deal++;
    log(game, { t: 'defend', msg: `${defender.name} 님이 ${cards[0].emoji} ${cards[0].name}(으)로 공격 속성을 제거! 다시 방어를 선택하세요.`, playerId: defender.id });
    setFx(game, { type: 'block', targetId: defender.id });
    return ok(); // 무속성으로 다시 방어 선택
  }

  // 방패(DFS)·반격(COUNTER)은 속성 방어가 가능해야 함
  const dfs = cards.filter((c) => c.defenseKind === 'DFS');
  const counters = cards.filter((c) => c.defenseKind === 'COUNTER');
  for (const c of [...dfs, ...counters]) {
    if (!canDefend(ad.element, c.element)) return err(`${elLabel(ad.element)} 속성 공격은 ${c.name}(으)로 막을 수 없습니다.`);
  }

  // 카드 소모 (높은 인덱스부터)
  for (const i of uniq.sort((a, b) => b - a)) removeCardAt(defender, i);
  defender.deal += uniq.length;

  const block = dfs.reduce((s, c) => s + (c.def || 0), 0);
  ad.damage = Math.max(0, ad.damage - block);
  const dmgTaken = ad.damage;
  const attacker = pById(game, ad.attackerId);
  const dispCard = dfs[0] || counters[0] || cards[0];
  const mode = counters.length ? 'counter' : 'shield';
  const names = cards.map((c) => `${c.emoji}${c.name}`).join(' + ');
  log(game, { t: 'defend', msg: `${defender.name} 님이 ${names}(으)로 ${block} 방어 — ${dmgTaken} 피해.`, playerId: defender.id });
  setFx(game, { type: 'block', targetId: defender.id });
  setCombat(game, combatBase(game, ad, defender, dispCard, { mode, blocked: block, damage: dmgTaken, multi: cards.length }));
  applyAttackEffects(game, ad, attacker, defender);

  // 반격 — 입은 피해만큼
  if (dmgTaken > 0 && attacker && attacker.alive) {
    for (const c of counters) {
      if (c.counter === 'absorbYen') { const s = Math.min(attacker.yen, dmgTaken); decreaseYen(attacker, s); increaseYen(defender, s); log(game, { t: 'defend', msg: `${c.emoji} ${c.name}: ${attacker.name} 님의 돈 ${s} 강탈!`, playerId: defender.id }); }
      else { takeDamage(game, attacker, dmgTaken); setFx(game, { type: 'hit', targetId: attacker.id, amount: dmgTaken }); log(game, { t: 'defend', msg: `${c.emoji} ${c.name}: ${attacker.name} 님에게 ${dmgTaken} ${elLabel(c.element)} 반격!`, playerId: defender.id }); }
    }
  }
  return resolvePending(game);
}

function combatBase(game, ad, defender, card, extra) {
  const attacker = pById(game, ad.attackerId);
  return {
    attackerId: ad.attackerId, defenderId: defender.id, attackerName: attacker?.name, defenderName: defender.name,
    atkEmoji: ad.cardEmoji, atkName: ad.cardName, atkKey: ad.cardKey, atkArt: ad.cardArt || null, atkPower: ad.damage + (extra.blocked || 0),
    element: ad.element, defEmoji: card.emoji, defName: card.name, defKey: card.key, defArt: card.art || null, ...extra,
  };
}

function doReflect(game, defender, action, card) {
  const ad = game.pending;
  removeCardAt(defender, action.cardIndex); defender.deal++;
  const attacker = pById(game, ad.attackerId);
  setFx(game, { type: 'reflect', targetId: defender.id, attackerId: ad.attackerId, emoji: ad.cardEmoji });
  setCombat(game, combatBase(game, ad, defender, card, { mode: 'reflect', reflected: ad.damage, damage: 0 }));
  log(game, { t: 'defend', msg: `${defender.name} 님이 ${card.emoji} ${card.name}(으)로 공격을 ${attacker?.name} 님에게 반사!`, playerId: defender.id });
  ad.reflects = (ad.reflects || 0) + 1;
  if (ad.reflects > REFLECT_CAP || !attacker || !attacker.alive) {
    if (attacker && attacker.alive) { applyAttackEffects(game, ad, defender, attacker); }
    return resolvePending(game);
  }
  // 공격자/방어자 교체 — 상대가 다시 응답
  ad.attackerId = defender.id; ad.defenderId = attacker.id; ad.targetId = attacker.id;
  game.pending = ad;
  return ok();
}

function doFlick(game, defender, action, card) {
  const ad = game.pending;
  removeCardAt(defender, action.cardIndex); defender.deal++;
  const nt = randomAlive(game, defender.id) || defender;
  setFx(game, { type: 'reflect', targetId: defender.id, attackerId: nt.id, emoji: ad.cardEmoji });
  setCombat(game, combatBase(game, ad, defender, card, { mode: 'reflect', reflected: ad.damage, damage: 0 }));
  log(game, { t: 'defend', msg: `${defender.name} 님이 ${card.emoji} ${card.name}(으)로 공격을 ${nt.name} 님에게 튕겨냈습니다!`, playerId: defender.id });
  ad.attackerId = defender.id; ad.defenderId = nt.id; ad.targetId = nt.id; ad.reflects = (ad.reflects || 0) + 1;
  if (nt.id === defender.id || ad.reflects > REFLECT_CAP) { applyAttackEffects(game, ad, defender, nt); return resolvePending(game); }
  game.pending = ad;
  return ok();
}

function defendTake(game, defender) {
  const ad = game.pending;
  const attacker = pById(game, ad.attackerId);
  log(game, { t: 'defend', msg: `${defender.name} 님이 공격을 그대로 맞았습니다 — ${Math.max(0, ad.damage)} 피해.`, playerId: defender.id });
  setCombat(game, { attackerId: ad.attackerId, defenderId: defender.id, attackerName: attacker?.name, defenderName: defender.name, atkEmoji: ad.cardEmoji, atkName: ad.cardName, atkKey: ad.cardKey, atkArt: ad.cardArt || null, atkPower: ad.damage, element: ad.element, mode: 'take', damage: Math.max(0, ad.damage) });
  applyAttackEffects(game, ad, attacker, defender);
  return resolvePending(game);
}

function resolvePending(game) {
  game.pending = null;
  pumpQueue(game); // 다음 큐 or 이닝 후처리
  return ok();
}

// ---------------------------------------------------------------------------
// 거래 처리
// ---------------------------------------------------------------------------
const TRADE_FALLBACK = 10;
function tradeAccept(game, responder) {
  const p = game.pending;
  const from = pById(game, p.itemFromId), to = pById(game, p.itemToId);
  const payer = pById(game, p.payerId), receiver = pById(game, p.receiverId);
  game.pending = null;
  if (!from || !to || !from.hand.length || to.hand.length >= HAND_CAP) {
    log(game, { t: 'support', msg: '거래가 성립되지 않았습니다.' });
    pumpQueue(game); return ok();
  }
  const item = from.hand.splice(randInt(from.hand.length), 1)[0];
  to.hand.push(item);
  const price = item.price ?? TRADE_FALLBACK;
  decreaseYen(payer, price); increaseYen(receiver, price);
  log(game, { t: 'support', msg: `거래 성립: ${item.emoji}${item.name} → ${to.name} · ${payer.name} 님이 ${price} 지불.`, playerId: receiver.id, targetId: payer.id });
  setFx(game, { type: 'trade', targetId: to.id, kind: p.tradeType });
  pumpQueue(game);
  return ok();
}
function tradeReflect(game, responder, action) {
  const p = game.pending;
  const card = responder.hand[action.cardIndex];
  if (!card || card.type !== 'protector' || !['REFLECT_ANY', 'REFLECT_WEAPON', 'REFLECT_MAGIC'].includes(card.defenseExtra)) return err('반사 방어구가 아닙니다.');
  removeCardAt(responder, action.cardIndex); responder.deal++;
  p.reflects = (p.reflects || 0) + 1;
  [p.payerId, p.receiverId] = [p.receiverId, p.payerId];
  [p.itemFromId, p.itemToId] = [p.itemToId, p.itemFromId];
  p.targetId = (p.targetId === p.partyA) ? p.partyB : p.partyA;
  const nt = pById(game, p.targetId);
  log(game, { t: 'defend', msg: `${responder.name} 님이 ${card.emoji} ${card.name}(으)로 거래를 ${nt?.name} 님에게 반사!`, playerId: responder.id });
  setFx(game, { type: 'reflect', targetId: responder.id, attackerId: p.targetId, emoji: p.cardEmoji });
  if (p.reflects > REFLECT_CAP || !nt || !nt.alive) return tradeAccept(game, nt || responder);
  return ok();
}

// ---------------------------------------------------------------------------
// 연결 종료 처리
// ---------------------------------------------------------------------------
export function eliminatePlayer(game, playerId) {
  const p = pById(game, playerId);
  if (!p || !p.alive) return;
  log(game, { t: 'sys', msg: `${p.name} 님이 결투에서 나갔습니다.`, playerId });
  killPlayer(game, p);
  if (game.pending && (game.pending.targetId === playerId || game.pending.defenderId === playerId)) { game.pending = null; }
  if (checkWin(game)) return;
  if (currentAttacker(game)?.id === playerId) { game.inning.death = false; advance(game); }
  else advance(game);
}

function ok() { return { ok: true }; }
function err(error) { return { ok: false, error }; }

// ---------------------------------------------------------------------------
// 스냅샷 (클라이언트로 전송)
// ---------------------------------------------------------------------------
export function snapshot(game, viewerId) {
  const atk = currentAttacker(game);
  const pend = game.pending;
  let pendingOut = null;
  if (pend) {
    if (pend.kind === 'trade') {
      pendingOut = {
        kind: 'trade', tradeType: pend.tradeType, attackerId: pend.payerId, targetId: pend.targetId,
        cardName: pend.cardName, cardEmoji: pend.cardEmoji,
        payerId: pend.payerId, receiverId: pend.receiverId, itemFromId: pend.itemFromId, itemToId: pend.itemToId,
        isMine: pend.targetId === viewerId,
      };
    } else {
      pendingOut = {
        kind: 'attack', attackerId: pend.attackerId, targetId: pend.defenderId,
        element: pend.element, damage: Math.max(0, pend.damage), firstType: pend.firstType,
        cardName: pend.cardName, cardEmoji: pend.cardEmoji, cardKey: pend.cardKey || null, cardArt: pend.cardArt || null,
        isMine: pend.defenderId === viewerId,
      };
    }
  }
  return {
    phase: game.phase,
    turn: game.turn,
    currentTurnId: atk?.id ?? null,
    winnerId: game.winnerId,
    winnerTeam: game.winnerTeam ?? null,
    fx: game.fx, combat: game.combat, play: game.play, event: game.event,
    pending: pendingOut,
    players: game.players.map((p) => ({
      id: p.id, name: p.name, seat: p.seat, team: p.team,
      hp: p.hp, maxHp: p.maxHp, mp: p.mp, yen: p.yen, alive: p.alive,
      disease: p.disease, harms: p.harms,
      assistant: p.assistant ? { type: p.assistant.type, hp: p.assistant.hp } : null,
      magics: p.id === viewerId ? p.magics.slice() : undefined,
      magicCount: p.magics.length,
      handCount: p.hand.length,
      hand: p.id === viewerId ? p.hand : undefined,
    })),
    log: game.log.slice(-40),
  };
}
