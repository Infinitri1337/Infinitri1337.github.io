// Durak-Regelkern für 2–4 Spieler (Podkidnoy, optional Schieben/Perevodnoy).
// Läuft im Browser (globalThis.DurakEngine) und in der Supabase Edge Function (Deno).
(() => {
const SUITS = ['s', 'h', 'd', 'c'];
const CARD_RE = /^(6|7|8|9|10|11|12|13|14)[shdc]$/;
const ALL = []; for (const s of SUITS) for (let r = 6; r <= 14; r++) ALL.push(r + s);
const rk = c => parseInt(c, 10), su = c => c.slice(-1);
const clone = o => JSON.parse(JSON.stringify(o));
const beats = (d, a, ts) => (su(d) === su(a) && rk(d) > rk(a)) || (su(d) === ts && su(a) !== ts);
const tcards = s => s.t.flatMap(x => x.d ? [x.a, x.d] : [x.a]);
const undef = s => s.t.filter(x => !x.d).length;

function newGame(N, tr, rnd = Math.random) {
  N = Math.max(2, Math.min(4, N | 0));
  const deck = [...ALL];
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  const h = Array.from({ length: N }, () => []);
  for (let i = 0; i < 6; i++) for (let p = 0; p < N; p++) h[p].push(deck.pop());
  const trump = deck[0], ts = su(trump);
  let att = 0, low = 99;
  for (let p = 0; p < N; p++) for (const c of h[p]) if (su(c) === ts && rk(c) < low) { low = rk(c); att = p; }
  const s = { v: 3, g: Math.random().toString(36).slice(2, 8), n: 0, N, tr: !!tr, teams: false, deck, trump, ts, h, t: [], att, def: (att + 1) % N,
    passed: [], phase: 'play', defStart: 6, gone: [], kn: h.map(() => []), out: [], loser: null, losers: [], msg: '', last: null };
  s.defStart = s.h[s.def].length;
  return s;
}
function migrate(s) { if (s && s.v !== 3) { s.v = 3; s.teams = false; s.losers = typeof s.loser === 'number' && s.loser >= 0 ? [s.loser] : []; s.passed = s.passed || []; delete s.tw; } return s; }
const isOut = (s, p) => s.out.includes(p);
const foes = (s, a, b) => a !== b && (!s.teams || a % 2 !== b % 2);
function nextActive(s, p) { for (let i = 1; i <= s.N; i++) { const q = (p + i) % s.N; if (!isOut(s, q)) return q; } return p; }
function nextFoe(s, p) { for (let i = 1; i <= s.N; i++) { const q = (p + i) % s.N; if (!isOut(s, q) && foes(s, p, q)) return q; } return p; }
const activeSeats = s => Array.from({ length: s.N }, (_, i) => i).filter(p => !isOut(s, p));
// Angreifer: alle außer dem Verteidiger. Solange noch alle vier spielen, greifen nur der linke und der rechte Nachbar an –
// der Gegenüber hält sich raus.
const isThrower = (s, p) => p !== s.def && !isOut(s, p) && (s.N !== 4 || s.out.length > 0 || (p + 2) % 4 !== s.def);
function throwers(s) { const o = []; for (let i = 0; i < s.N; i++) { const q = (s.att + i) % s.N; if (isThrower(s, q)) o.push(q); } return o; }
const ranks = s => new Set(tcards(s).map(rk));
function canAddCard(s, p, c) {
  if (!isThrower(s, p) || !s.h[p].includes(c)) return false;
  if (!s.t.length) return p === s.att && s.phase === 'play';
  if (s.t.length >= Math.min(6, s.defStart)) return false;
  if (undef(s) >= s.h[s.def].length) return false;
  return ranks(s).has(rk(c));
}
const canAttack = (s, p, c) => s.phase !== 'over' && canAddCard(s, p, c);
const canDefend = (s, p, c, i) => p === s.def && s.phase === 'play' && !!s.t[i] && !s.t[i].d && s.h[p].includes(c) && beats(c, s.t[i].a, s.ts);
function canTransfer(s, p, c) {
  if (!s.tr || p !== s.def || s.phase !== 'play' || !s.t.length || s.t.length >= 6) return false;
  if (!s.t.every(x => !x.d && rk(x.a) === rk(c)) || !s.h[p].includes(c)) return false;
  const nx = nextFoe(s, p);
  return nx !== p && s.h[nx].length >= s.t.length + 1;
}
const canPass = (s, p) => s.phase !== 'over' && s.t.length > 0 && isThrower(s, p) && !s.passed.includes(p) && (s.phase === 'take' || undef(s) === 0);
const canTake = (s, p) => p === s.def && s.phase === 'play' && s.t.some(x => !x.d);
// Wer darf gerade etwas tun? Angreifer handeln gleichzeitig, es gibt keine feste Reihenfolge.
function canAct(s, p) {
  if (s.phase === 'over' || isOut(s, p)) return false;
  if (!s.t.length) return p === s.att;
  if (p === s.def) return s.phase === 'play' && undef(s) > 0;
  return isThrower(s, p) && (canPass(s, p) || s.h[p].some(c => canAddCard(s, p, c)));
}
const actors = s => Array.from({ length: s.N }, (_, i) => i).filter(p => canAct(s, p));
// "Hauptperson" für die Anzeige
function turnOf(s) {
  if (s.phase === 'over') return -1;
  if (!s.t.length) return s.att;
  if (s.phase === 'play' && undef(s) > 0) return s.def;
  const w = throwers(s).find(q => !s.passed.includes(q));
  return w === undefined ? s.att : w;
}
function pull(s, p, c) { s.h[p].splice(s.h[p].indexOf(c), 1); s.kn[p] = s.kn[p].filter(x => x !== c); }

function endBout(s) {
  const took = s.phase === 'take', cs = tcards(s), thr = throwers(s), oldDef = s.def;
  if (took) { s.h[oldDef].push(...cs); s.kn[oldDef].push(...cs); } else s.gone.push(...cs);
  s.t = [];
  const order = [...thr];
  for (let i = 1; i < s.N; i++) { const q = (s.att + i) % s.N; if (!order.includes(q) && q !== oldDef && !isOut(s, q)) order.push(q); }
  order.push(oldDef);
  for (const q of order) while (s.h[q].length < 6 && s.deck.length) s.h[q].push(s.deck.pop());
  if (!s.deck.length) for (const q of order) if (!s.h[q].length && !isOut(s, q)) s.out.push(q);
  s.msg = took ? 'took' : 'bito'; s.passed = [];
  const act = activeSeats(s);
  if (s.teams) {
    const a = act.filter(p => p % 2 === 0), b = act.filter(p => p % 2 === 1);
    if (!a.length || !b.length) {
      s.phase = 'over';
      if (!act.length) { s.loser = -1; s.losers = []; }
      else { const lt = a.length ? 0 : 1; s.losers = activeAll(s).filter(p => p % 2 === lt); s.loser = act[0]; }
      return;
    }
  } else if (act.length <= 1) { s.phase = 'over'; s.loser = act.length ? act[0] : -1; s.losers = act.length ? [act[0]] : []; return; }
  s.att = took ? nextActive(s, oldDef) : (isOut(s, oldDef) ? nextActive(s, oldDef) : oldDef);
  s.def = nextFoe(s, s.att);
  s.phase = 'play'; s.defStart = s.h[s.def].length;
}
const activeAll = s => Array.from({ length: s.N }, (_, i) => i);
// Automatik: wer nichts mehr dazulegen kann, ist fertig; sind alle fertig, endet die Runde
function settle(s) {
  if (s.phase === 'over' || !s.t.length) return;
  for (const q of throwers(s)) if (!s.passed.includes(q) && !s.h[q].some(c => canAddCard(s, q, c))) s.passed.push(q);
  if ((s.phase === 'take' || undef(s) === 0) && throwers(s).every(q => s.passed.includes(q))) endBout(s);
}
function apply(s, p, a) {
  if (!a || s.phase === 'over') return false;
  let ok = false, first = a.c || null;
  switch (a.t) {
    case 'attack': { // eine oder mehrere Karten auf einmal
      const cs = Array.isArray(a.cs) && a.cs.length ? a.cs : [a.c];
      if (cs.length > 6 || new Set(cs).size !== cs.length) break;
      const h0 = [...s.h[p]], k0 = [...s.kn[p]], t0 = s.t.length; let good = true;
      for (const c of cs) { if (!canAttack(s, p, c)) { good = false; break; } pull(s, p, c); s.t.push({ a: c, d: null, by: p }); }
      if (!good) { s.h[p] = h0; s.kn[p] = k0; s.t.length = t0; break; }
      s.passed = s.passed.filter(q => q !== p); first = cs[0]; ok = true; break;
    }
    case 'defend': if (canDefend(s, p, a.c, a.i)) { pull(s, p, a.c); s.t[a.i].d = a.c; s.passed = []; ok = true; } break;
    case 'transfer': if (canTransfer(s, p, a.c)) { pull(s, p, a.c); s.t.push({ a: a.c, d: null, by: p }); s.att = p; s.def = nextFoe(s, p); s.defStart = s.h[s.def].length; s.passed = []; ok = true; } break;
    case 'take': if (canTake(s, p)) { s.phase = 'take'; s.passed = []; ok = true; } break;
    case 'pass': if (canPass(s, p)) { s.passed.push(p); ok = true; } break;
  }
  if (!ok) return false;
  s.n++; s.last = { p, t: a.t, c: first }; if (a.t !== 'pass') s.msg = a.t === 'transfer' ? 'trans' : a.t === 'take' ? 'take' : '';
  settle(s);
  return true;
}
function moves(s) {
  const q = turnOf(s), out = []; if (q < 0) return out;
  if (q === s.def && s.phase === 'play' && s.t.some(x => !x.d)) {
    s.t.forEach((x, i) => { if (!x.d) for (const c of s.h[q]) if (canDefend(s, q, c, i)) out.push({ t: 'defend', c, i }); });
    for (const c of s.h[q]) if (canTransfer(s, q, c)) out.push({ t: 'transfer', c });
    out.push({ t: 'take' });
  } else {
    for (const c of s.h[q]) if (canAttack(s, q, c)) out.push({ t: 'attack', c });
    if (canPass(s, q)) out.push({ t: 'pass' });
  }
  return out;
}

// ---------- Computer ----------
const score = (s, c) => rk(c) + (su(c) === s.ts ? 100 : 0);
const pick = (a, r) => a[Math.floor(r() * a.length)];
function solve(s0, p) {
  let nodes = 0; const memo = new Map();
  const key = s => s.h.map(h => h.slice().sort().join()).join('|') + '#' + s.t.map(x => x.a + (x.d || '')).join() + s.phase + s.att + s.def + s.passed.join() + s.defStart;
  function val(s) {
    if (s.phase === 'over') return s.loser === -1 ? 0 : s.loser === p ? -1 : 1;
    if (++nodes > 12000) throw 0;
    const k = key(s); if (memo.has(k)) return memo.get(k);
    const q = turnOf(s), mx = q === p; let best = mx ? -2 : 2;
    for (const a of moves(s)) { const c = clone(s); apply(c, q, a); const v = val(c); if (mx ? v > best : v < best) best = v; if (mx && best === 1 || !mx && best === -1) break; }
    memo.set(k, best); return best;
  }
  try {
    let best = null, bv = -2;
    const ms = moves(s0).sort((a, b) => (a.c ? score(s0, a.c) : 50) - (b.c ? score(s0, b.c) : 50));
    for (const a of ms) { const c = clone(s0); apply(c, p, a); const v = val(c); if (v > bv) { bv = v; best = a; } if (bv === 1) break; }
    return bv > -1 ? best : null;
  } catch (e) { return null; }
}
function decide(s, p, level, rnd = Math.random) {
  if (!canAct(s, p)) return null;
  const ts = s.ts, hand = [...s.h[p]].sort((a, b) => score(s, a) - score(s, b)), late = s.deck.length <= 4;
  if (level === 'easy' && rnd() < .5) level = 'normal';
  if (level === 'hard' && turnOf(s) === p && !s.deck.length && activeSeats(s).length === 2 && s.h.reduce((a, h) => a + h.length, 0) + s.t.length <= 10) { const a = solve(s, p); if (a) return a; }
  if (p === s.def) {
    const open = s.t.map((x, i) => x.d ? -1 : i).filter(i => i >= 0);
    if (level === 'easy') {
      const tc = hand.find(c => canTransfer(s, p, c)); if (tc && rnd() < .5) return { t: 'transfer', c: tc };
      const i = open[0], o = hand.filter(c => beats(c, s.t[i].a, ts));
      return o.length && rnd() < .85 ? { t: 'defend', c: pick(o, rnd), i } : { t: 'take' };
    }
    const tc = hand.find(c => canTransfer(s, p, c) && (score(s, c) < 100 || late));
    const plan = [], left = [...hand];
    for (const i of [...open].sort((a, b) => score(s, s.t[b].a) - score(s, s.t[a].a))) { const c = left.find(c => beats(c, s.t[i].a, ts)); if (!c) { plan.length = 0; break; } plan.push([c, i]); left.splice(left.indexOf(c), 1); }
    const cost = plan.reduce((a, [c]) => a + (su(c) === ts ? (late ? 2 : 4) : 0) + (rk(c) >= 13 ? 1 : 0), 0);
    const pile = s.t.length * 2 + (s.deck.length ? 0 : 3);
    if (tc && (!plan.length || cost > 2)) return { t: 'transfer', c: tc };
    if (plan.length && (cost <= pile || late)) { plan.sort((a, b) => score(s, a[0]) - score(s, b[0])); return { t: 'defend', c: plan[0][0], i: plan[0][1] }; }
    return { t: 'take' };
  }
  const opts = hand.filter(c => canAttack(s, p, c));
  const pass = canPass(s, p) ? { t: 'pass' } : null;
  if (!opts.length) return pass;
  if (level === 'easy') { if (s.t.length && rnd() < .5) return pass; return { t: 'attack', c: pick(opts, rnd) }; }
  const pairs = r => hand.filter(c => rk(c) === r).length;
  const lead = [...opts].sort((a, b) => (score(s, a) - pairs(rk(a)) * 2) - (score(s, b) - pairs(rk(b)) * 2));
  if (!s.t.length) { // Ausspiel: gleiche Werte (keine Trümpfe) gern zusammen legen
    const c = lead[0], max = Math.min(6, s.defStart, s.h[s.def].length);
    const mates = hand.filter(x => x !== c && rk(x) === rk(c) && (su(x) !== ts || !s.deck.length));
    const cs = [c, ...mates].slice(0, Math.max(1, max));
    return cs.length > 1 ? { t: 'attack', c, cs } : { t: 'attack', c };
  }
  const c = opts.find(c => (score(s, c) < 100 && (s.phase === 'take' ? rk(c) < 13 : rk(c) < 12)) || (!s.deck.length && (score(s, c) < 100 || s.h[s.def].length <= 2)));
  return c ? { t: 'attack', c } : pass;
}
// Was ein Spieler sehen darf: eigene Hand, sonst nur Anzahl
function view(s, seat) {
  return { v: 2, g: s.g, n: s.n, N: s.N, tr: s.tr, seat, trump: s.deck.length ? s.trump : null, ts: s.ts, deckN: s.deck.length,
    teams: !!s.teams, counts: s.h.map(h => h.length), hand: seat >= 0 && seat < s.N ? [...s.h[seat]] : [], t: clone(s.t), att: s.att, def: s.def, tw: turnOf(s), act: actors(s),
    passed: [...s.passed], phase: s.phase, defStart: s.defStart, goneN: s.gone.length, out: [...s.out], loser: s.loser, losers: [...(s.losers || [])], msg: s.msg, last: s.last };
}
function valid(s) {
  try {
    if (!s || s.v !== 3 || !(s.N >= 2 && s.N <= 4) || s.h.length !== s.N) return false;
    const all = [...s.deck, ...s.h.flat(), ...tcards(s), ...s.gone];
    return all.length === 36 && new Set(all).size === 36 && all.every(c => CARD_RE.test(c));
  } catch (e) { return false; }
}
globalThis.DurakEngine = { SUITS, ALL, CARD_RE, rk, su, beats, clone, tcards, newGame, turnOf, canAttack, canAddCard, canDefend, canTransfer, canPass, canTake, canAct, actors, isThrower, foes, apply, moves, decide, view, valid, migrate, nextActive, nextFoe, activeSeats, throwers, score };
})();
