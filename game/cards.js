// ---------------------------------------------------------------------------
// GodField 아이템 — 원작 ItemData.CSV 의 실제 스탯에서 직접 로스터를 생성한다.
// (동일 스탯 행은 하나로 묶고 가중치를 합산 → 값·구성·뽑기 확률이 원작과 일치)
// 아이템 이름은 원작 클라이언트(SWF)에만 있어, 스탯을 근거로 한글 이름을 부여한다.
//
// 방어 상성 (원작 그대로):
//   무 공격 → 어떤 방어구로도 / 火→水·光 / 水→火·光 / 木→土·光 / 土→木·光 /
//   光 공격 → 暗 방어구로만 / 暗 공격 → 막아도 피해 통과 시 즉사
// ---------------------------------------------------------------------------

import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ELEMENTS = ['neutral', 'fire', 'water', 'wood', 'earth', 'light', 'dark'];
export const ELEMENT_LABEL = { neutral: '무', fire: '火', water: '水', wood: '木', earth: '土', light: '光', dark: '暗' };

export const DISEASES = ['COLD', 'FEVER', 'HELL', 'HEAVEN'];
export const HARMS = ['FOG', 'ILLUSION', 'GLORY', 'DARK_CLOUD'];
export const DISEASE_INFO = {
  COLD:   { label: '감기', emoji: '🤧', dmg: 1 },
  FEVER:  { label: '발열', emoji: '🥵', dmg: 2 },
  HELL:   { label: '지옥', emoji: '👿', dmg: 5 },
  HEAVEN: { label: '천국', emoji: '😇', dmg: -5 },
};
export const HARM_INFO = {
  FOG:        { label: '안개', emoji: '🌫️', desc: '공격 대상이 무작위로 빗나감' },
  ILLUSION:   { label: '환각', emoji: '🌀', desc: '아이템이 다른 모습으로 보임' },
  GLORY:      { label: '영광', emoji: '✨', desc: '들뜬 상태' },
  DARK_CLOUD: { label: '먹구름', emoji: '☁️', desc: '받는 공격이 절대 빗나가지 않음' },
};

const DEFEND_MAP = { fire: ['water', 'light'], water: ['fire', 'light'], wood: ['earth', 'light'], earth: ['wood', 'light'], light: ['dark'] };
export function canDefend(attackEl, defenseEl) {
  if (attackEl == null) return false;
  if (attackEl === 'neutral' || attackEl === 'dark') return true;
  if (!defenseEl || defenseEl === 'neutral') return false;
  return DEFEND_MAP[attackEl]?.includes(defenseEl) ?? false;
}
export function isLethalElement(attackEl) { return attackEl === 'dark'; }

export const PLANETS = ['MARS', 'MERCURY', 'JUPITER', 'SATURN', 'URANUS', 'PLUTO', 'NEPTUNE', 'VENUS', 'EARTH', 'MOON'];
export const PLANET_INFO = {
  MARS:    { label: '화성', emoji: '🔴', desc: '불(火) 공격을 퍼붓는다' },
  MERCURY: { label: '수성', emoji: '🟤', desc: '물(水) 공격 + 안개' },
  JUPITER: { label: '목성', emoji: '🟠', desc: '나무(木) 공격 + 환각/흡혈' },
  SATURN:  { label: '토성', emoji: '🟡', desc: '땅(土) 공격' },
  URANUS:  { label: '천왕성', emoji: '🔵', desc: '무작위 1명에게 빛 60 데미지' },
  PLUTO:   { label: '명왕성', emoji: '🟣', desc: '모든 적에게 75% 암흑 즉사' },
  NEPTUNE: { label: '해왕성', emoji: '🌊', desc: '소환자 HP 60 회복' },
  VENUS:   { label: '금성', emoji: '💛', desc: '모두의 돈을 99로' },
  EARTH:   { label: '지구', emoji: '🌍', desc: '모두의 아이템을 뒤섞음' },
  MOON:    { label: '달', emoji: '🌙', desc: '모두에게 무작위 지원자 소환' },
};
export const ASSISTANT_ATTACK = {
  MARS:    { element: 'fire',  value: 6,  hit: 75, harm: '',         desc: '불꽃' },
  MERCURY: { element: 'water', value: 5,  hit: 50, harm: 'FOG',      desc: '물보라' },
  JUPITER: { element: 'wood',  value: 5,  hit: 0,  harm: 'ILLUSION', desc: '덩굴' },
  SATURN:  { element: 'earth', value: 7,  hit: 0,  harm: '',         desc: '낙석' },
  URANUS:  { element: 'light', value: 12, hit: 0,  harm: '',         desc: '번개' },
  PLUTO:   { element: 'dark',  value: 30, hit: 75, harm: '',         desc: '암흑' },
  NEPTUNE: { element: 'water', value: 8,  hit: 0,  harm: '',         desc: '해일' },
  VENUS:   { element: 'light', value: 6,  hit: 0,  harm: '',         desc: '광휘' },
  EARTH:   { element: 'earth', value: 9,  hit: 0,  harm: '',         desc: '대지' },
  MOON:    { element: 'dark',  value: 7,  hit: 0,  harm: '',         desc: '월광' },
};

const ATTR_MAP = { '': 'neutral', FIRE: 'fire', WATER: 'water', TREE: 'wood', SOIL: 'earth', LIGHT: 'light', DARK: 'dark' };
const ATTR_ADJ = { neutral: '', fire: '화염', water: '서리', wood: '덩굴', earth: '대지', light: '빛', dark: '암흑' };

// ---- 원작 카드 아트 풀 (카테고리 + 속성으로 분류해 의미에 맞게 배정) ----
// 파일명(romaji) 키워드로 속성을 추정한다.
const EL_KW = {
  fire:  ['achichi', 'blaze', 'homura', 'kaen', 'karyuu', 'rekka', 'hinoko', 'taimatsu', 'flare', 'fire', 'magma', 'honoo', 'reiki', 'flame', 'burn', 'nekkyou', 'hibana'],
  water: ['aqua', 'hyou', 'tsurara', 'snow', 'yuki', 'suiryuu', 'gouu', 'mizu', 'koori', 'izumi', 'taki', 'nadare', 'ice', 'sazanami', 'kaiou', 'suisei'],
  wood:  ['ibara', 'happa', 'kodaishokubutsu', 'tsuru', 'chikurin', 'take', 'moe', 'gom', 'kenshi', 'iga', 'eda', 'ki_no', 'mori', 'hayashi', 'kusa', 'nekko', 'leaf', 'mokusei', 'goshimboku'],
  earth: ['gaketsuchi', 'gakettsuchi', 'daichi', 'zekkei', 'ganban', 'kyuusekki', 'koishi', 'ooishi', 'sekib', 'sekiban', 'iwa', 'dou_no', 'dosei', 'kohaku', 'suna', 'oni'],
  light: ['hikari', 'kagayaki', 'kami', 'seiken', 'sei_', 'justice', 'angel', 'goran', 'shouten', 'lightning', 'inazuma', 'kaminari', 'saver', 'star', 'eikou', 'gokou', 'niji', 'rainbow', 'gekkou', 'tennou', 'sky'],
  dark:  ['akumu', 'jashin', 'ghost', 'shinigami', 'jigoku', 'demon', 'kage', 'majin', 'kyoufu', 'sayonara', 'taima', 'masui', 'yami', 'mashou', 'scorpion', 'cobra'],
};
function elementOf(file) {
  const base = file.split('/').pop();
  for (const el of Object.keys(EL_KW)) if (EL_KW[el].some((k) => base.includes(k))) return el;
  return 'neutral';
}
function readArt(cat) {
  try {
    return fs.readdirSync(path.join(__dirname, '..', 'public', 'img', 'cards', cat))
      .filter((f) => f.endsWith('.png')).map((f) => `${cat}/${f.replace('.png', '')}`).sort();
  } catch { return []; }
}
const ART = {}; const ART_EL = {};
for (const cat of ['weapon', 'magic', 'protector', 'sundry', 'trade', 'mystery']) {
  ART[cat] = readArt(cat);
  ART_EL[cat] = {};
  for (const f of ART[cat]) { const el = elementOf(f); (ART_EL[cat][el] ||= []).push(f); }
}
// 속성에 맞는 아트를 중복 없이 순차 배정 (없으면 카테고리 전체에서).
const _artIdx = {};
function pickArt(cat, element, sig) {
  const byEl = ART_EL[cat]?.[element];
  const pool = (byEl && byEl.length) ? byEl : (ART[cat] || []);
  if (!pool.length) return null;
  const k = `${cat}/${element}`;
  const i = _artIdx[k] || 0; _artIdx[k] = i + 1;
  return pool[i % pool.length];
}

// ---- 이름 / 이모지 / 설명 생성 ----
function wpnNoun(v) { return v <= 2 ? '단검' : v <= 4 ? '나이프' : v <= 6 ? '검' : v <= 8 ? '도끼' : v <= 11 ? '대검' : v <= 14 ? '대도' : v <= 18 ? '마검' : '신검'; }
const MAGIC_NOUN = { fire: '화염술', water: '빙결술', wood: '덩굴술', earth: '암석술', light: '성광술', dark: '암흑술', neutral: '마력탄' };

function nameFor(c) {
  const A = ATTR_ADJ[c.element] ? ATTR_ADJ[c.element] + ' ' : '';
  if (c.type === 'weapon') {
    if (c.attackExtra === 'INCREASE_ATK') return `강화 부품 +${c.value}`;
    if (c.attackExtra === 'ADD_ATTRIBUTE') return `${ATTR_ADJ[c.element] || '무'}의 룬`;
    if (c.attackExtra === 'DOUBLE_ATK') return '배율의 룬';
    if (c.attackExtra === 'WIDE_ATK') return '확산의 룬';
    if (c.attackExtra === 'MAGIC_FREE') return '무영창서';
    if (c.attackExtra === 'PESTLE') return '절굿공이';
    if (c.attackExtra === 'REVIVE') return '부활의 검';
    if (c.attackExtra === 'DYING_ATTACK') return '단말마의 검';
    if (c.attackExtra === 'ABSORB_HP') return `${A}흡혈검`;
    if (DISEASE_INFO[c.attackExtra]) return `${DISEASE_INFO[c.attackExtra].label}의 무기`;
    if (HARM_INFO[c.attackExtra]) return `${HARM_INFO[c.attackExtra].label}의 무기`;
    let n = `${A}${wpnNoun(c.value)}`;
    if (c.hit) n += '(광역)';
    if (c.def) n += '·방패';
    return n;
  }
  if (c.type === 'magic') {
    if (c.attackKind === 'INCREASE_HP') return '치유 마법';
    if (c.attackKind === 'INCREASE_MP') return '정신 집중';
    if (c.attackExtra === 'MAGICAL') return '마력 방출';
    return `${MAGIC_NOUN[c.element]}${c.value >= 12 ? ' (강)' : ''}`;
  }
  if (c.type === 'protector') {
    const de = c.defenseExtra;
    if (de === 'REFLECT_ANY') return '거울';
    if (de === 'REFLECT_WEAPON') return '무기 반사판';
    if (de === 'REFLECT_MAGIC') return '마법 반사구';
    if (de === 'FLICK_WEAPON') return '무기 튕김판';
    if (de === 'FLICK_MAGIC') return '마법 튕김구';
    if (de === 'BLOCK_WEAPON') return '무기 무효구';
    if (de === 'BLOCK_MAGIC') return '마법 무효구';
    if (de === 'REMOVE_ATTRIBUTE') return '속성 해제구';
    if (c.defenseKind === 'COUNTER') return `${A}반격구`;
    const noun = c.def >= 15 ? '대형 방패' : c.def >= 10 ? '방패' : '방어구';
    return `${A}${noun}`;
  }
  if (c.type === 'sundry') {
    switch (c.attackKind) {
      case 'INCREASE_HP': return c.value >= 18 ? '엘릭서' : c.value >= 12 ? '고급 포션' : '포션';
      case 'INCREASE_MP': return c.value >= 12 ? '마나 엘릭서' : '마나 물약';
      case 'INCREASE_YEN': return c.value >= 15 ? '돈주머니' : '동전';
      case 'SCATTER_YEN': return '돈 살포';
      case 'ABSORB_YEN': return '징수서';
      case 'ADD_HARM': { const i = DISEASE_INFO[c.attackExtra] || HARM_INFO[c.attackExtra]; return i ? `${i.label} 부여약` : '저주약'; }
      case 'REMOVE_ALL_HARMS': return '성수';
      case 'REMOVE_LOWER_HARMS': return '치료 약초';
      case 'SET_ASSISTANT': return '소환의 부적';
      case 'INCREASE_OR_DECREASE_HP': return '운명의 주사위';
      case 'REMOVE_ITEMS': return '약탈의 손';
      case 'REMOVE_ABILITIES': return '망각의 안개';
      case 'MYSTERY': return '미스터리 상자';
    }
    if (c.attackExtra === 'REVIVE') return '부활의 깃털';
    if (c.attackExtra === 'MORTAR') return '절구';
    if (c.attackExtra === 'DYING_ATTACK') return '단말마';
    return '잡화';
  }
  if (c.type === 'trade') return c.attackKind === 'EXCHANGE' ? '환전' : c.attackKind === 'BUY' ? '구매' : '판매';
  return '아이템';
}

function emojiFor(c) {
  if (c.type === 'weapon') {
    if (c.attackExtra === 'PESTLE') return '🔨';
    if (['INCREASE_ATK', 'ADD_ATTRIBUTE', 'DOUBLE_ATK', 'WIDE_ATK', 'MAGIC_FREE'].includes(c.attackExtra)) return '➕';
    return ({ fire: '🔥', water: '❄️', wood: '🌿', earth: '⛰️', light: '✨', dark: '🖤', neutral: '⚔️' })[c.element] || '⚔️';
  }
  if (c.type === 'magic') {
    if (c.attackKind === 'INCREASE_HP') return '💚';
    if (c.attackKind === 'INCREASE_MP') return '🔷';
    return ({ fire: '🔥', water: '🧊', wood: '🌱', earth: '🪨', light: '🌟', dark: '🌑', neutral: '🔮' })[c.element] || '🔮';
  }
  if (c.type === 'protector') return c.defenseExtra ? '🪞' : '🛡️';
  if (c.type === 'trade') return c.attackKind === 'EXCHANGE' ? '⚖️' : c.attackKind === 'BUY' ? '🛒' : '💱';
  switch (c.attackKind) {
    case 'INCREASE_HP': return '🧪'; case 'INCREASE_MP': return '🔷';
    case 'INCREASE_YEN': case 'SCATTER_YEN': return '🪙'; case 'ABSORB_YEN': return '🧾';
    case 'ADD_HARM': return '☠️'; case 'SET_ASSISTANT': return '🪄'; case 'MYSTERY': return '🎱';
    case 'INCREASE_OR_DECREASE_HP': return '🎲'; case 'REMOVE_ALL_HARMS': case 'REMOVE_LOWER_HARMS': return '💦';
    case 'REMOVE_ITEMS': return '🤏'; case 'REMOVE_ABILITIES': return '🫥';
  }
  if (c.attackExtra === 'REVIVE') return '🪶';
  if (c.attackExtra === 'MORTAR') return '🪧';
  if (c.attackExtra === 'DYING_ATTACK') return '💥';
  return '🎴';
}

function descFor(c) {
  const A = ELEMENT_LABEL[c.element];
  if (c.type === 'weapon') {
    if (c.attackExtra === 'INCREASE_ATK') return `콤보: 공격 +${c.value}`;
    if (c.attackExtra === 'ADD_ATTRIBUTE') return `콤보: ${A} 속성 부여`;
    if (c.attackExtra === 'DOUBLE_ATK') return '콤보: 공격 2배 (속성 필요)';
    if (c.attackExtra === 'WIDE_ATK') return '콤보: 광역화 (모든 적)';
    if (c.attackExtra === 'MAGIC_FREE') return '콤보: 직전 마법을 MP 없이 시전';
    if (c.attackExtra === 'PESTLE') return '절구 보유자에게 999 데미지';
    if (c.attackExtra === 'REVIVE') return '쓰러질 때 자동 부활';
    if (c.attackExtra === 'DYING_ATTACK') return '쓰러질 때 30 데미지';
    let s = `${c.value} ${A} 데미지`;
    if (c.hit) s += ` · 모든 적 ${c.hit}%`;
    if (c.def) s += ` · 방어 ${c.def}`;
    if (c.attackExtra === 'ABSORB_HP') s += ' · 흡혈';
    if (DISEASE_INFO[c.attackExtra]) s += ` · ${DISEASE_INFO[c.attackExtra].label}`;
    if (HARM_INFO[c.attackExtra]) s += ` · ${HARM_INFO[c.attackExtra].label}`;
    return s;
  }
  if (c.type === 'magic') {
    if (c.attackKind === 'INCREASE_HP') return `HP ${c.value} 회복 (MP${c.mp})`;
    if (c.attackKind === 'INCREASE_MP') return `MP ${c.value} 회복`;
    if (c.attackExtra === 'MAGICAL') return 'MP 전부 소모, MP×2 데미지';
    return `${c.value} ${A} 데미지 (MP${c.mp}) · 시전 시 습득`;
  }
  if (c.type === 'protector') {
    const de = c.defenseExtra;
    if (de === 'REFLECT_ANY') return '모든 공격을 그대로 반사';
    if (de && de.startsWith('REFLECT')) return de.includes('WEAPON') ? '무기 공격 반사' : '마법 공격 반사';
    if (de && de.startsWith('FLICK')) return '공격을 무작위 대상에게 튕김';
    if (de && de.startsWith('BLOCK')) return '공격 완전 무효화';
    if (de === 'REMOVE_ATTRIBUTE') return '공격의 속성 제거 (暗 무력화)';
    if (c.defenseKind === 'COUNTER') return `반격: 받은 피해만큼 ${A} 반격`;
    return `방어 ${c.def} (${A})`;
  }
  if (c.type === 'trade') return c.attackKind === 'EXCHANGE' ? '내 HP/MP/돈을 재분배' : c.attackKind === 'BUY' ? '상대 아이템 구매(수락/반사)' : '내 아이템 강매(수락/반사)';
  switch (c.attackKind) {
    case 'INCREASE_HP': return `HP ${c.value} 회복`;
    case 'INCREASE_MP': return `MP ${c.value} 회복`;
    case 'INCREASE_YEN': return `돈 ${c.value} 획득`;
    case 'SCATTER_YEN': return `모두에게 돈 ${c.value}`;
    case 'ABSORB_YEN': return `대상의 돈 ${c.value} 강탈`;
    case 'ADD_HARM': { const i = DISEASE_INFO[c.attackExtra] || HARM_INFO[c.attackExtra]; return i ? `대상에게 ${i.label} 부여` : '상태이상 부여'; }
    case 'REMOVE_ALL_HARMS': return '모든 병/상태이상 해제';
    case 'REMOVE_LOWER_HARMS': return '가벼운 병/상태이상 해제';
    case 'SET_ASSISTANT': return '무작위 행성 지원자 소환';
    case 'INCREASE_OR_DECREASE_HP': return '50%로 자신 HP ±10';
    case 'REMOVE_ITEMS': return '대상의 아이템 1개 제거';
    case 'REMOVE_ABILITIES': return '대상의 습득 기술 1개 삭제';
    case 'MYSTERY': return '무작위 행성 현상 발동';
  }
  if (c.attackExtra === 'REVIVE') return '쓰러질 때 HP 30으로 부활';
  if (c.attackExtra === 'MORTAR') return '절굿공이의 표적이 되는 받침';
  if (c.attackExtra === 'DYING_ATTACK') return '쓰러질 때 무작위 1명에게 30';
  return '잡화';
}

// ---- CSV 파싱 → 동일 스탯 묶기 → 카드 생성 ----
function buildCards() {
  const raw = fs.readFileSync(path.join(__dirname, 'ItemData.csv'), 'utf8');
  const groups = new Map();
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const d = line.split(',');
    const type = d[0];
    if (type === 'CREATURE' || type === 'FIXED') continue; // 소환수/고정(기도·버리기)은 제외
    const sig = d.slice(0, 9).join('|'); // type..hitRate 동일하면 같은 아이템
    const weight = parseInt(d[10], 10) || 0;
    if (groups.has(sig)) { groups.get(sig).weight += weight; continue; }
    groups.set(sig, {
      type, attackKind: d[1], attackExtra: d[2], defenseKind: d[3], defenseExtra: d[4],
      attribute: d[5], value: parseInt(d[6], 10) || 0, subValue: parseInt(d[7], 10) || 0,
      hitRate: parseInt(d[8], 10) || 0, price: parseInt(d[9], 10) || 0, weight, sig,
    });
  }

  const cards = {};
  let idx = 0;
  for (const g of groups.values()) {
    const type = g.type.toLowerCase(); // weapon/magic/protector/sundry/trade
    const element = ATTR_MAP[g.attribute] ?? 'neutral';
    const c = {
      type, attackKind: g.attackKind, attackExtra: g.attackExtra,
      defenseKind: g.defenseKind, defenseExtra: g.defenseExtra, element,
      value: g.value, def: 0, mp: 0, hit: g.hitRate,
      price: g.price || 5, weight: g.weight,
    };
    if (type === 'protector' && g.defenseKind === 'DFS') c.def = g.value;
    if (type === 'weapon' && g.defenseKind === 'DFS') c.def = g.subValue;
    if (type === 'magic') c.mp = g.subValue;
    if (g.defenseKind === 'COUNTER') c.counter = g.attackKind === 'ABSORB_YEN' ? 'absorbYen' : 'damage';
    c.name = nameFor(c);
    c.emoji = emojiFor(c);
    c.desc = descFor(c);
    c.art = pickArt(c.attackKind === 'MYSTERY' ? 'mystery' : type, element, g.sig);
    cards[`it${idx++}`] = c;
  }
  return cards;
}

export const CARDS = buildCards();

// 가중치 기반 뽑기 풀 (weight 0 인 아이템은 제외).
export const DRAW_POOL = Object.entries(CARDS).flatMap(([key, c]) =>
  Array.from({ length: Math.max(0, c.weight) }, () => key)
);

let _uid = 0;
export function makeCard(key) {
  const def = CARDS[key];
  if (!def) throw new Error(`Unknown card: ${key}`);
  return { key, uid: ++_uid, ...def };
}

export function isComboPiece(card) {
  return !!card && card.type === 'weapon' &&
    ['INCREASE_ATK', 'DOUBLE_ATK', 'WIDE_ATK', 'ADD_ATTRIBUTE', 'MAGIC_FREE'].includes(card.attackExtra);
}
export function isDefensePiece(card) { return !!card && card.type === 'protector'; }
