// Durak-Spielleiter: hält den vollständigen Spielstand geheim, prüft jeden Zug,
// spielt für Computer-Gegner und führt Profile und Rangliste.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import "./engine.js";
// deno-lint-ignore no-explicit-any
const E: any = (globalThis as any).DurakEngine;

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-durak-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
class Fail extends Error { constructor(msg: string, public status = 400) { super(msg); } }

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const cleanName = (n: unknown) => String(n ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 16) || "Spieler";
const UUID = /^[0-9a-f-]{36}$/i, CODE = /^[A-Z0-9]{4}$/;

// deno-lint-ignore no-explicit-any
async function auth(b: any) {
  if (!UUID.test(String(b.pid)) || typeof b.secret !== "string") throw new Fail("Profil fehlt", 401);
  const { data } = await sb.from("durak_profiles").select("id,name,secret_hash").eq("id", b.pid).maybeSingle();
  if (!data || data.secret_hash !== await sha(b.secret)) throw new Fail("Profil ungültig", 401);
  return data as { id: string; name: string };
}
async function room(code: unknown) {
  const c = String(code ?? "").toUpperCase();
  if (!CODE.test(c)) throw new Fail("Code ungültig");
  const { data } = await sb.from("durak_rooms").select("*").eq("code", c).maybeSingle();
  if (!data) throw new Fail("Raum nicht gefunden", 404);
  return data;
}
async function loadState(code: string) {
  const { data } = await sb.from("durak_state").select("n,state").eq("code", code).maybeSingle();
  return data as { n: number; state: any } | null;
}
// Speichert den Stand nur, wenn niemand dazwischen gezogen hat (n als Versionszähler)
// deno-lint-ignore no-explicit-any
async function save(rm: any, s: any, prevN: number | null) {
  if (prevN === null) {
    const { error } = await sb.from("durak_state").upsert({ code: rm.code, n: s.n, state: s });
    if (error) throw new Fail("Speichern fehlgeschlagen", 500);
  } else {
    const { data, error } = await sb.from("durak_state").update({ n: s.n, state: s }).eq("code", rm.code).eq("n", prevN).select("code");
    if (error) throw new Fail("Speichern fehlgeschlagen", 500);
    if (!data?.length) throw new Fail("Jemand war schneller – bitte nochmal", 409);
  }
  const hands = rm.seats.map((st: any, i: number) => ({ code: rm.code, seat: i, pid: st.pid ?? "00000000-0000-0000-0000-000000000000", n: s.n, cards: s.h[i] }));
  await sb.from("durak_hands").upsert(hands);
  const upd: any = { pub: E.view(s, -1), updated_at: new Date().toISOString() };
  if (s.phase === "over" && rm.pub?.phase !== "over" ) {
    const sc = Array.isArray(rm.sc) && rm.sc.length === rm.size ? [...rm.sc] : Array(rm.size).fill(0);
    if (s.loser >= 0) sc[s.loser]++;
    upd.sc = sc;
    await recordResult(rm, s);
  }
  await sb.from("durak_rooms").update(upd).eq("code", rm.code);
  rm.pub = upd.pub; if (upd.sc) rm.sc = upd.sc;
}
// deno-lint-ignore no-explicit-any
async function recordResult(rm: any, s: any) {
  const humans = rm.seats.map((st: any, i: number) => ({ ...st, i })).filter((st: any) => !st.bot && st.pid);
  if (humans.length < 2) return; // nur Spiele unter Menschen zählen für die Rangliste
  const loserSeat = rm.seats[s.loser];
  const loser = s.loser >= 0 && loserSeat && !loserSeat.bot ? loserSeat.pid : null;
  await sb.from("durak_results").insert({ code: rm.code, players: humans.map((h: any) => h.pid), loser });
  for (const h of humans) {
    const { data } = await sb.from("durak_profiles").select("games,durak").eq("id", h.pid).maybeSingle();
    if (data) await sb.from("durak_profiles").update({ games: data.games + 1, durak: data.durak + (h.pid === loser ? 1 : 0) }).eq("id", h.pid);
  }
}
// deno-lint-ignore no-explicit-any
async function start(rm: any) {
  const s = E.newGame(rm.size, rm.tr);
  await save(rm, s, null);
  return s;
}
const seatOf = (rm: any, pid: string) => rm.seats.findIndex((s: any) => s.pid === pid);

// deno-lint-ignore no-explicit-any
async function handle(b: any) {
  switch (b.action) {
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
      const me = await auth(b);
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
      const me = await auth(b);
      for (let attempt = 0; attempt < 3; attempt++) {
        const rm = await room(b.code);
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
      const me = await auth(b);
      const rm = await room(b.code);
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
      const me = await auth(b);
      const rm = await room(b.code);
      const seat = seatOf(rm, me.id); if (seat < 0) throw new Fail("Du sitzt nicht in diesem Raum", 403);
      const st = await loadState(rm.code); if (!st) throw new Fail("Spiel läuft noch nicht");
      const s = st.state;
      const a = b.a && typeof b.a === "object" ? { t: String(b.a.t), c: b.a.c == null ? undefined : String(b.a.c), i: b.a.i == null ? undefined : Number(b.a.i) } : null;
      if (!E.apply(s, seat, a)) throw new Fail("Zug nicht erlaubt", 422);
      await save(rm, s, st.n);
      return { n: s.n };
    }
    case "tick": { // ein Computer-Zug, wenn ein Computer dran ist
      const rm = await room(b.code);
      const st = await loadState(rm.code); if (!st) return { n: null };
      const s = st.state, p = E.turnOf(s);
      if (p < 0 || !rm.seats[p]?.bot || (typeof b.n === "number" && b.n !== st.n)) return { n: st.n };
      const a = E.decide(E.clone(s), p, rm.seats[p].lvl || "normal");
      if (!E.apply(s, p, a) && !E.apply(s, p, { t: "take" }) && !E.apply(s, p, { t: "pass" })) return { n: st.n };
      try { await save(rm, s, st.n); } catch (e) { if (e instanceof Fail && e.status === 409) return { n: null }; throw e; }
      return { n: s.n, a };
    }
    case "again": {
      const me = await auth(b);
      const rm = await room(b.code);
      if (seatOf(rm, me.id) < 0) throw new Fail("Du sitzt nicht in diesem Raum", 403);
      const st = await loadState(rm.code);
      if (st && st.state.phase !== "over") return { ok: true };
      const s = E.newGame(rm.size, rm.tr);
      if (st) { s.n = st.n + 1; await save(rm, s, st.n); } else await save(rm, s, null);
      return { ok: true };
    }
    case "hint": {
      const me = await auth(b);
      const rm = await room(b.code);
      const seat = seatOf(rm, me.id); if (seat < 0) throw new Fail("Du sitzt nicht in diesem Raum", 403);
      const st = await loadState(rm.code); if (!st) return { a: null };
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
