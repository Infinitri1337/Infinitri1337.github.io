// Durak-Spielleiter: hält den vollständigen Spielstand geheim, prüft jeden Zug,
// spielt für Computer-Gegner und führt Profile und Rangliste.
// Schnell: ein Datenbankaufruf zum Laden, einer zum Speichern; Computer ziehen im Hintergrund.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import "./engine.js";
// deno-lint-ignore no-explicit-any
const E: any = (globalThis as any).DurakEngine;
// deno-lint-ignore no-explicit-any
declare const EdgeRuntime: any;

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-durak-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
class Fail extends Error { constructor(msg: string, public status = 400) { super(msg); } }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BOT_DELAY = 550;

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const cleanName = (n: unknown) => String(n ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 16) || "Spieler";
const UUID = /^[0-9a-f-]{36}$/i, CODE = /^[A-Z0-9]{4}$/;
const NOBODY = "00000000-0000-0000-0000-000000000000";

// deno-lint-ignore no-explicit-any
type Loaded = { room: any; st: { n: number; state: any } | null; prof: any };
async function load(code: unknown, pid?: unknown): Promise<Loaded> {
  const c = String(code ?? "").toUpperCase();
  if (!CODE.test(c)) throw new Fail("Code ungültig");
  const p = UUID.test(String(pid)) ? String(pid) : NOBODY;
  const { data, error } = await sb.rpc("durak_srv_load", { p_code: c, p_pid: p });
  if (error) throw new Fail("Server gerade nicht erreichbar", 500);
  if (!data?.room) throw new Fail("Raum nicht gefunden", 404);
  if (data.st?.state) E.migrate(data.st.state);
  return data as Loaded;
}
// deno-lint-ignore no-explicit-any
async function authed(b: any, prof: any) {
  if (!prof || typeof b.secret !== "string" || prof.secret_hash !== await sha(b.secret)) throw new Fail("Profil ungültig", 401);
  return prof as { id: string; name: string };
}
// deno-lint-ignore no-explicit-any
async function authOnly(b: any) {
  if (!UUID.test(String(b.pid)) || typeof b.secret !== "string") throw new Fail("Profil fehlt", 401);
  const { data } = await sb.from("durak_profiles").select("id,name,secret_hash").eq("id", b.pid).maybeSingle();
  return authed(b, data);
}
// Speichert nur, wenn niemand dazwischen gezogen hat (n als Versionszähler). false = zu spät.
// deno-lint-ignore no-explicit-any
async function save(rm: any, s: any, prevN: number | null) {
  const ended = s.phase === "over" && rm.pub?.phase !== "over";
  let sc = null;
  if (ended) { sc = Array.isArray(rm.sc) && rm.sc.length === rm.size ? [...rm.sc] : Array(rm.size).fill(0); for (const l of (s.losers || [])) sc[l]++; }
  const hands = rm.seats.map((st: any, i: number) => ({ seat: i, pid: st.pid ?? NOBODY, cards: s.h[i] }));
  const pub = E.view(s, -1);
  const { data, error } = await sb.rpc("durak_srv_save", { p_code: rm.code, p_prev: prevN, p_n: s.n, p_state: s, p_hands: hands, p_pub: pub, p_sc: sc });
  if (error) throw new Fail("Speichern fehlgeschlagen", 500);
  if (data !== true) return false;
  rm.pub = pub; if (sc) rm.sc = sc;
  if (ended) await recordResult(rm, s);
  return true;
}
// deno-lint-ignore no-explicit-any
async function recordResult(rm: any, s: any) {
  const humans = rm.seats.filter((st: any) => !st.bot && st.pid);
  if (humans.length < 2) return; // nur Spiele unter Menschen zählen für die Rangliste
  // im Team verlieren beide Partner
  const lost: string[] = (s.losers || []).map((i: number) => rm.seats[i]).filter((x: any) => x && !x.bot && x.pid).map((x: any) => x.pid);
  await sb.from("durak_results").insert({ code: rm.code, players: humans.map((h: any) => h.pid), loser: lost[0] ?? null });
  await Promise.all(humans.map(async (h: any) => {
    const { data } = await sb.from("durak_profiles").select("games,durak").eq("id", h.pid).maybeSingle();
    if (data) await sb.from("durak_profiles").update({ games: data.games + 1, durak: data.durak + (lost.includes(h.pid) ? 1 : 0) }).eq("id", h.pid);
  }));
}
// deno-lint-ignore no-explicit-any
const botSeats = (rm: any, s: any): number[] => E.actors(s).filter((p: number) => rm.seats[p]?.bot);
// Ein Computer-Zug: Verteidiger zuerst, sonst zufällig einer der Angreifer. false = keiner will gerade.
// deno-lint-ignore no-explicit-any
function botStep(rm: any, s: any) {
  const c = botSeats(rm, s).sort((a, b) => (a === s.def ? -1 : b === s.def ? 1 : Math.random() - .5));
  for (const p of c) { const a = E.decide(E.clone(s), p, rm.seats[p].lvl || "normal"); if (a && E.apply(s, p, a)) return a; }
  return null;
}
// Computer ziehen im Hintergrund nacheinander, solange einer dran ist
// deno-lint-ignore no-explicit-any
function runBots(code: string, n: number) {
  const job = (async () => {
    let expect = n;
    for (let k = 0; k < 60; k++) {
      await sleep(BOT_DELAY);
      const { room: rm, st } = await load(code);
      if (!st || st.n !== expect) return; // jemand anderes hat übernommen
      const s = st.state;
      if (!botStep(rm, s)) return;
      if (!await save(rm, s, st.n)) return;
      expect = s.n;
    }
  })().catch((e) => console.error("bots", e));
  try { EdgeRuntime.waitUntil(job); } catch (_) { /* lokal */ }
}
// deno-lint-ignore no-explicit-any
function after(rm: any, s: any) { if (s.phase !== "over" && botSeats(rm, s).length) runBots(rm.code, s.n); }
// deno-lint-ignore no-explicit-any
async function start(rm: any) {
  const s = E.newGame(rm.size, rm.tr);
  await save(rm, s, null);
  after(rm, s);
  return s;
}
const seatOf = (rm: any, pid: string) => rm.seats.findIndex((s: any) => s.pid === pid);
// Was der Aufrufer nach seinem Zug braucht: seine Sicht samt Hand
// deno-lint-ignore no-explicit-any
const mine = (rm: any, s: any, seat: number) => ({ n: s.n, view: E.view(s, seat), seats: rm.seats, sc: rm.sc });

// deno-lint-ignore no-explicit-any
async function handle(b: any) {
  switch (b.action) {
    case "ping": return { ok: true };
    case "profile": {
      const name = cleanName(b.name);
      if (UUID.test(String(b.pid)) && typeof b.secret === "string") {
        const { data } = await sb.from("durak_profiles").select("id,secret_hash").eq("id", b.pid).maybeSingle();
        if (data && data.secret_hash === await sha(b.secret)) {
          await sb.from("durak_profiles").update({ name, last_seen: new Date().toISOString() }).eq("id", b.pid);
          return { pid: b.pid, secret: b.secret, name };
        }
      }
      const secret = crypto.randomUUID() + crypto.randomUUID();
      const { data, error } = await sb.from("durak_profiles").insert({ name, secret_hash: await sha(secret) }).select("id").single();
      if (error) throw new Fail("Profil konnte nicht angelegt werden", 500);
      return { pid: data.id, secret, name };
    }
    case "create": {
      const me = await authOnly(b);
      const size = Math.max(2, Math.min(4, Number(b.size) | 0));
      for (let i = 0; i < 6; i++) {
        const code = Array.from({ length: 4 }, () => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 31)]).join("");
        const { error } = await sb.from("durak_rooms").insert({ code, size, tr: !!b.tr, host: me.id, seats: [{ pid: me.id, name: me.name }], sc: Array(size).fill(0) });
        if (!error) return { code, seat: 0 };
        if (error.code !== "23505") throw new Fail("Raum konnte nicht erstellt werden", 500);
      }
      throw new Fail("Kein freier Code gefunden", 500);
    }
    case "join": {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { room: rm, prof } = await load(b.code, b.pid);
        const me = await authed(b, prof);
        const have = seatOf(rm, me.id);
        if (have >= 0) {
          if (rm.seats[have].name !== me.name) { rm.seats[have].name = me.name; await sb.from("durak_rooms").update({ seats: rm.seats }).eq("code", rm.code); }
          return { code: rm.code, seat: have };
        }
        if (rm.pub || rm.seats.length >= rm.size) throw new Fail("Raum ist schon voll");
        const seats = [...rm.seats, { pid: me.id, name: me.name }];
        const { data } = await sb.from("durak_rooms").update({ seats, updated_at: new Date().toISOString() }).eq("code", rm.code).eq("seats", JSON.stringify(rm.seats)).select("code");
        if (!data?.length) continue;
        rm.seats = seats;
        if (seats.length === rm.size) await start(rm);
        return { code: rm.code, seat: seats.length - 1 };
      }
      throw new Fail("Beitreten gerade nicht möglich – nochmal versuchen", 409);
    }
    case "fill": {
      const { room: rm, prof } = await load(b.code, b.pid);
      const me = await authed(b, prof);
      if (rm.host !== me.id) throw new Fail("Nur wer den Raum erstellt hat, kann auffüllen", 403);
      if (rm.pub) return { ok: true };
      const lvl = ["easy", "normal", "hard"].includes(b.lvl) ? b.lvl : "normal";
      const seats = [...rm.seats];
      let k = 1; while (seats.length < rm.size) seats.push({ bot: true, lvl, name: `Computer ${k++}` });
      const { data } = await sb.from("durak_rooms").update({ seats }).eq("code", rm.code).eq("seats", JSON.stringify(rm.seats)).select("code");
      if (!data?.length) throw new Fail("Gerade ist jemand beigetreten – nochmal versuchen", 409);
      rm.seats = seats; await start(rm);
      return { ok: true };
    }
    case "act": {
      const a = b.a && typeof b.a === "object" ? { t: String(b.a.t), c: b.a.c == null ? undefined : String(b.a.c), i: b.a.i == null ? undefined : Number(b.a.i),
        cs: Array.isArray(b.a.cs) ? b.a.cs.slice(0, 6).map(String) : undefined } : null;
      // Alle dürfen gleichzeitig ziehen: kam jemand dazwischen, wird der Zug auf dem neuen Stand wiederholt
      for (let attempt = 0; attempt < 4; attempt++) {
        const { room: rm, st, prof } = await load(b.code, b.pid);
        const me = await authed(b, prof);
        const seat = seatOf(rm, me.id); if (seat < 0) throw new Fail("Du sitzt nicht in diesem Raum", 403);
        if (!st) throw new Fail("Spiel läuft noch nicht");
        const s = st.state;
        if (!E.apply(s, seat, a)) throw new Fail("Zug nicht mehr möglich", 422);
        if (!await save(rm, s, st.n)) continue;
        after(rm, s);
        return mine(rm, s, seat);
      }
      throw new Fail("Gerade viel los – bitte nochmal", 409);
    }
    case "tick": { // Rückfall: falls die Computer im Hintergrund hängen
      const { room: rm, st } = await load(b.code);
      if (!st) return { n: null };
      const s = st.state;
      if (typeof b.n === "number" && b.n !== st.n) return { n: st.n };
      const a = botStep(rm, s);
      if (!a) return { n: st.n };
      if (!await save(rm, s, st.n)) return { n: null };
      after(rm, s);
      return { n: s.n, a };
    }
    case "again": {
      const { room: rm, st, prof } = await load(b.code, b.pid);
      const me = await authed(b, prof);
      const seat = seatOf(rm, me.id); if (seat < 0) throw new Fail("Du sitzt nicht in diesem Raum", 403);
      if (st && st.state.phase !== "over") return mine(rm, st.state, seat);
      const s = E.newGame(rm.size, rm.tr);
      if (st) s.n = st.n + 1;
      // Revanche: der Durak der letzten Runde wird zuerst angegriffen (vom Spieler vor ihm)
      const L = st?.state?.loser;
      if (typeof L === "number" && L >= 0 && L < s.N) {
        s.def = L; s.att = (L - 1 + s.N) % s.N; s.defStart = s.h[L].length; s.msg = "rev";
      }
      if (!await save(rm, s, st ? st.n : null)) throw new Fail("Jemand war schneller", 409);
      after(rm, s);
      return mine(rm, s, seat);
    }
    case "hint": {
      const { room: rm, st, prof } = await load(b.code, b.pid);
      const me = await authed(b, prof);
      const seat = seatOf(rm, me.id); if (seat < 0) throw new Fail("Du sitzt nicht in diesem Raum", 403);
      if (!st) return { a: null };
      return { a: E.decide(E.clone(st.state), seat, "hard") };
    }
  }
  throw new Fail("Unbekannte Aktion");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Nur POST" }, 405);
  try {
    const b = await req.json();
    return json(await handle(b));
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Serverfehler" }, 500);
  }
});
