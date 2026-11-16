// Servidor chico de la app (Cloudflare Pages, «advanced mode»): todo lo que no es /api/ se sirve tal cual.
// /api/shared guarda lo que comparte cada teléfono: sus reportes (tamaño, cómo rompía, cuánta gente),
// si la app acertó en sus sesiones, los avisos desde la playa y a qué hora va a ir («¿Quién va?»).
// Base de datos D1 (variable DB): una fila por reporte, así aguanta a mucha gente.
// Cada teléfono tiene un id público y una clave secreta: solo él puede cambiar lo suyo.
const SPOTS = ["abanico", "aguas", "cachagua", "laguna", "caucau", "ritoque", "concon", "renaca", "lobos", "puntilla", "infiernillo"];
// el dueño de la app: quien pone su clave marca su teléfono, y sus reportes pesan más para todos.
// La huella de la clave NO está en el código: vive en el secreto OWNER_HASH de Cloudflare (Configuración → Variables y secretos).
// Falla cerrado: si el secreto no existe, está vacío o no tiene forma de huella (64 letras hex), nadie entra como dueño.
const ownerHash = env => {
  const h = typeof env.OWNER_HASH === "string" ? env.OWNER_HASH.trim().toLowerCase() : "";
  return /^[0-9a-f]{64}$/.test(h) ? h : null;
};
const JSON_H = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const num = v => typeof v === "number" && isFinite(v);
const isT = t => typeof t === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(t);
const arr = v => (Array.isArray(v) ? v : []);
const WK = ["Glassy", "Terral", "Cruzado", "Del mar"]; // tipos de viento que entiende la app
const out = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...JSON_H, ...extra } });
const isoAgo = ms => new Date(Date.now() - ms).toISOString().slice(0, 16);
// reportes reiniciados: lo de antes de esta fecha no se usa (igual que en la app)
const REP_RESET = "2026-11-01T00:00";
// tipos de fila que son REPORTES (s tamaño · p cómo rompía · g gente · w viento · a acierto · r cómo estuvo): solo se agregan
const REP_K = ["s", "p", "g", "w", "a", "r"], REP_KS = REP_K.map(k => `'${k}'`).join(",");
const since = ms => { const a = isoAgo(ms); return a > REP_RESET ? a : REP_RESET; };

async function sha(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

let ready = false;
async function setup(db) {
  if (ready) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS dev (id TEXT PRIMARY KEY, h TEXT NOT NULL, name TEXT, at INTEGER)"),
    // k: s tamaño · p cómo rompía · g gente · a acierto · l aviso desde la playa · n plan («voy»)
    db.prepare("CREATE TABLE IF NOT EXISTS item (dev TEXT NOT NULL, k TEXT NOT NULL, s TEXT NOT NULL, t TEXT NOT NULL, v TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (dev, k, s, t))"),
    db.prepare("CREATE INDEX IF NOT EXISTS item_k_t ON item (k, t)"),
    // amigos y chat: un código corto por teléfono, la lista de amigos (en los dos sentidos) y los mensajes
    db.prepare("CREATE TABLE IF NOT EXISTS code (dev TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE)"),
    db.prepare("CREATE TABLE IF NOT EXISTS friend (a TEXT NOT NULL, b TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (a, b))"),
    db.prepare("CREATE TABLE IF NOT EXISTS msg (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, dev TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)"),
    db.prepare("CREATE INDEX IF NOT EXISTS msg_room ON msg (room, id)"),
    // coach con IA: cuántas preguntas (y fotos) hizo cada teléfono cada día, y cuántas «neuronas» gastó
    db.prepare("CREATE TABLE IF NOT EXISTS ai_use (day TEXT NOT NULL, dev TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, img INTEGER NOT NULL DEFAULT 0, neu REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, dev))")
  ]);
  // columna nueva: 1 si el teléfono es del dueño (si ya existe, da error y se sigue)
  try { await db.prepare("ALTER TABLE dev ADD COLUMN owner INTEGER DEFAULT 0").run(); } catch {}
  ready = true;
}

// lo que manda el teléfono, convertido en filas (solo pasa lo que la app entiende, con límites)
function rows(b) {
  const r = [], add = (k, s, t, v) => r.push({ k, s, t, v: JSON.stringify(v) });
  for (const k of SPOTS) {
    const x = b.reps && b.reps[k];
    if (!x) continue;
    arr(x.s).filter(e => e && isT(e.t) && num(e.raw) && num(e.obs) && e.raw > 0 && e.obs >= 0 && e.obs < 15).slice(-60).forEach(e => add("s", k, e.t, { raw: e.raw, obs: e.obs,
      // dirección y periodo del swell de ese reporte (para aprender cómo recibe la playa cada swell)
      // (sd y sp: «d» ya es el teléfono que lo mandó)
      ...(num(e.sd) && e.sd >= 0 && e.sd <= 360 && num(e.sp) && e.sp >= 0 && e.sp < 30 ? { sd: Math.round(e.sd), sp: Math.round(e.sp * 10) / 10 } : {}),
      // lo que decía cada modelo de olas (E, M, D, G) y el promedio: para aprender cuál le achunta más
      ...(num(e.e) && e.e > 0 && e.e < 20 && e.m && typeof e.m === "object" ? (m => Object.keys(m).length ? { m, e: Math.round(e.e * 100) / 100 } : {})(
        Object.fromEntries(["E", "M", "D", "G"].filter(k => num(e.m[k]) && e.m[k] > 0 && e.m[k] < 20).map(k => [k, Math.round(e.m[k] * 100) / 100]))) : {}),
      // contexto de la HORA DE LA SESIÓN (opcional: los reportes viejos no lo traen y se aceptan igual)
      // sh: lo que mostraba la app (m) · v: versión · tn: marea 0–1 · ws: viento (kn) · wk: tipo de viento · at: cuándo se envió
      ...(num(e.sh) && e.sh >= 0 && e.sh < 15 ? { sh: Math.round(e.sh * 100) / 100 } : {}),
      // sg: lo que habría mostrado el cálculo con la forma real de la playa (modo sombra)
      ...(num(e.sg) && e.sg >= 0 && e.sg < 15 ? { sg: Math.round(e.sg * 100) / 100 } : {}),
      ...(num(e.v) && e.v >= 1 && e.v < 10000 ? { v: Math.round(e.v) } : {}),
      ...(num(e.tn) && e.tn >= 0 && e.tn <= 1 ? { tn: Math.round(e.tn * 100) / 100 } : {}),
      ...(num(e.ws) && e.ws >= 0 && e.ws < 100 ? { ws: Math.round(e.ws) } : {}),
      ...(WK.includes(e.wk) ? { wk: e.wk } : {}),
      ...(isT(e.at) ? { at: e.at } : {}),
      // de dónde viene lo visto: «agua» (estuvo ahí) o «camara» (lo vio por cámara). Sin dato = «agua»
      src: e.src === "camara" ? "camara" : "agua" }));
    arr(x.p).filter(e => e && isT(e.t) && num(e.pred) && ["corre", "secciones", "cierra"].includes(e.obs)).slice(-60).forEach(e => add("p", k, e.t, { pred: e.pred, obs: e.obs }));
    arr(x.g).filter(e => e && isT(e.t) && ["poca", "normal", "mucha"].includes(e.gente) && num(e.gs)).slice(-60).forEach(e => add("g", k, e.t, { gente: e.gente, gs: e.gs }));
    // w: cómo estaba el viento de verdad (wo) y lo que decía la app a esa hora (wk tipo, ws nudos)
    arr(x.w).filter(e => e && isT(e.t) && WK.includes(e.wo)).slice(-60).forEach(e => add("w", k, e.t, { wo: e.wo,
      ...(WK.includes(e.wk) ? { wk: e.wk } : {}), ...(num(e.ws) && e.ws >= 0 && e.ws < 100 ? { ws: Math.round(e.ws) } : {}) }));
  }
  const bit = v => v === 0 || v === 1 ? v : null;
  arr(b.acc).filter(e => e && isT(e.t) && SPOTS.includes(e.s)).slice(-80).forEach(e => add("a", e.s, e.t, { a: bit(e.a), b: bit(e.b) }));
  // cómo estuvo cada sesión (1 mala … 4 épica): para el ranking de los mejores días
  arr(b.rate).filter(e => e && isT(e.t) && SPOTS.includes(e.s) && [1, 2, 3, 4].includes(e.yo)).slice(-80).forEach(e => add("r", e.s, e.t, { yo: e.yo }));
  const fresh = Date.now() - 12 * 36e5;
  arr(b.live).filter(e => e && SPOTS.includes(e.s) && num(e.at) && e.at > fresh && e.at < Date.now() + 6e5).slice(-5).forEach(e => add("l", e.s, new Date(e.at).toISOString().slice(0, 16), {
    at: e.at,
    tam: ["chica", "igual", "grande"].includes(e.tam) ? e.tam : null,
    como: ["corre", "secciones", "cierra", "plano"].includes(e.como) ? e.como : null,
    gente: ["poca", "normal", "mucha"].includes(e.gente) ? e.gente : null }));
  arr(b.plans).filter(e => e && SPOTS.includes(e.s) && isT(e.t)).slice(0, 10).forEach(e => add("n", e.s, e.t, {}));
  // sin repetidos (la misma hora del mismo spot cuenta una vez)
  const seen = new Map();
  r.forEach(x => seen.set(`${x.k}|${x.s}|${x.t}`, x));
  return [...seen.values()];
}

async function post(request, db, env) {
  const txt = await request.text();
  if (txt.length > 300000) return out({ error: "Demasiado grande" }, 413);
  let b;
  try { b = JSON.parse(txt); } catch { return out({ error: "JSON inválido" }, 400); }
  if (!b || typeof b.id !== "string" || !/^[\w-]{8,64}$/.test(b.id) || typeof b.key !== "string" || b.key.length < 16 || b.key.length > 128)
    return out({ error: "Falta el id o la clave" }, 400);
  const h = await sha(b.key), name = String(b.name || "").replace(/[<>&"'`]/g, "").trim().slice(0, 20), now = Date.now();
  const d = await db.prepare("SELECT h FROM dev WHERE id = ?").bind(b.id).first();
  if (d && d.h !== h) return out({ error: "Ese id es de otro teléfono" }, 403);
  // solo se escribe lo que cambió (así alcanza el plan gratis aunque la use mucha gente)
  const old = new Map((await db.prepare("SELECT k, s, t, v FROM item WHERE dev = ?").bind(b.id).all()).results.map(x => [`${x.k}|${x.s}|${x.t}`, x.v]));
  const now_ = rows(b), keep = new Set(), st = [];
  st.push(db.prepare("INSERT INTO dev (id, h, name, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET name = ?3, at = ?4").bind(b.id, h, name, now));
  // borrar a pedido («Deshacer» en la app): b.del = [{ s: spot, t: hora }] → se borran los reportes de ESTE teléfono
  // en esa playa y esa hora. Es la ÚNICA forma de borrar un reporte (va antes, por si el teléfono lo vuelve a mandar corregido).
  for (const e of arr(b.del).filter(e => e && SPOTS.includes(e.s) && isT(e.t)).slice(0, 20)) {
    st.push(db.prepare(`DELETE FROM item WHERE dev = ? AND s = ? AND t = ? AND k IN (${REP_KS})`).bind(b.id, e.s, e.t));
    for (const k of REP_K) old.delete(`${k}|${e.s}|${e.t}`);
  }
  for (const x of now_) {
    const key = `${x.k}|${x.s}|${x.t}`;
    keep.add(key);
    if (old.get(key) !== x.v) st.push(db.prepare("INSERT OR REPLACE INTO item (dev, k, s, t, v, at) VALUES (?, ?, ?, ?, ?, ?)").bind(b.id, x.k, x.s, x.t, x.v, now));
  }
  // los REPORTES nunca se borran porque falten en el teléfono (app borrada, datos limpiados, teléfono nuevo,
  // o la app que guarda solo los últimos 60): el servidor solo agrega o corrige.
  // Lo que sí sigue al teléfono: avisos desde la playa y planes «voy» (al sacarlos, se cancelan).
  for (const key of old.keys()) if (!keep.has(key)) { const [k, s, t] = key.split("|"); if (!REP_K.includes(k)) st.push(db.prepare("DELETE FROM item WHERE dev = ? AND k = ? AND s = ? AND t = ?").bind(b.id, k, s, t)); }
  // de vez en cuando se borra lo muy viejo
  if (Math.random() < 0.02) st.push(db.prepare("DELETE FROM item WHERE t < ?").bind(isoAgo(400 * 864e5)));
  // los reportes de antes del reinicio se borran
  if (Math.random() < 0.1) st.push(db.prepare(`DELETE FROM item WHERE k IN (${REP_KS}) AND t < ?`).bind(REP_RESET));
  // «Soy el dueño»: con la clave correcta se marca este teléfono
  let owner = false;
  if (typeof b.owner === "string") {
    const want = ownerHash(env); // null = no hay secreto configurado → se rechaza siempre
    if (!want || b.owner.length > 64 || await sha(b.owner.trim()) !== want) {
      await new Promise(r => setTimeout(r, 800)); // (para que no se puedan probar muchas claves rápido)
      return out({ error: "Esa clave no es la del dueño" }, 403);
    }
    st.push(db.prepare("UPDATE dev SET owner = 1 WHERE id = ?").bind(b.id));
    owner = true;
  }
  for (let i = 0; i < st.length; i += 80) await db.batch(st.slice(i, i + 80));
  return out({ ok: true, changed: st.length - 1, owner });
}

async function get(db) {
  const res = await db.prepare(
    `SELECT i.dev, i.k, i.s, i.t, i.v, d.name, d.owner FROM item i LEFT JOIN dev d ON d.id = i.dev
     WHERE (i.k IN ('s','p','g','w') AND i.t >= ?1) OR (i.k IN ('a','r') AND i.t >= ?2) OR (i.k IN ('l','n') AND i.t >= ?3)
     ORDER BY i.t DESC LIMIT 8000`).bind(since(240 * 864e5), since(60 * 864e5), isoAgo(36 * 36e5)).all();
  const o = { s: {}, p: {}, g: {}, w: {}, acc: [], rate: [], live: [], plans: [], at: Date.now() };
  for (const x of res.results) {
    let v;
    try { v = JSON.parse(x.v); } catch { continue; }
    if ("spgw".includes(x.k)) { const l = (o[x.k][x.s] = o[x.k][x.s] || []); if (l.length < 400) l.push({ d: x.dev, t: x.t, ...v, ...(x.owner ? { o: 1 } : {}) }); }
    else if (x.k === "a") o.acc.push({ d: x.dev, t: x.t, s: x.s, ...v });
    else if (x.k === "r") o.rate.push({ d: x.dev, t: x.t, s: x.s, ...v });
    else if (x.k === "l") o.live.push({ d: x.dev, name: x.name || "", s: x.s, ...v });
    else if (x.k === "n") o.plans.push({ d: x.dev, name: x.name || "", s: x.s, t: x.t });
  }
  return o;
}

// ---- Amigos y chat (/api/social): todo con el id y la clave del teléfono ----
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin letras que se confunden (O/0, I/1)
const dmRoom = (a, b) => `dm:${[a, b].sort().join(":")}`;
const cleanName = s => String(s || "").replace(/[<>&"'`]/g, "").trim().slice(0, 20);
async function auth(db, b) {
  if (!b || typeof b.id !== "string" || !/^[\w-]{8,64}$/.test(b.id) || typeof b.key !== "string" || b.key.length < 16 || b.key.length > 128) return null;
  const h = await sha(b.key), d = await db.prepare("SELECT h, name FROM dev WHERE id = ?").bind(b.id).first();
  if (d && d.h !== h) return null;
  const name = cleanName(b.name) || (d && d.name) || "";
  if (d && d.name === name) return { id: b.id, name }; // nada que escribir (el chat consulta seguido)
  await db.prepare("INSERT INTO dev (id, h, name, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET name = ?3, at = ?4").bind(b.id, h, name, Date.now()).run();
  return { id: b.id, name };
}
async function myCode(db, id) {
  const c = await db.prepare("SELECT code FROM code WHERE dev = ?").bind(id).first();
  if (c) return c.code;
  for (let i = 0; i < 6; i++) {
    const r = crypto.getRandomValues(new Uint8Array(6)), code = [...r].map(x => ALPHA[x % ALPHA.length]).join("");
    try { await db.prepare("INSERT INTO code (dev, code) VALUES (?, ?)").bind(id, code).run(); return code; } catch {}
  }
  throw new Error("No se pudo crear el código");
}
async function friendsOf(db, id) {
  return (await db.prepare("SELECT f.b AS id, d.name, c.code FROM friend f LEFT JOIN dev d ON d.id = f.b LEFT JOIN code c ON c.dev = f.b WHERE f.a = ? ORDER BY d.name")
    .bind(id).all()).results.map(x => ({ id: x.id, name: x.name || "Alguien", code: x.code || "" }));
}
async function social(request, db) {
  const txt = await request.text();
  if (txt.length > 20000) return out({ error: "Demasiado grande" }, 413);
  let b;
  try { b = JSON.parse(txt); } catch { return out({ error: "JSON inválido" }, 400); }
  const me = await auth(db, b);
  if (!me) return out({ error: "Falta el id o la clave" }, 403);
  const now = Date.now();
  if (b.op === "add") {
    const code = String(b.code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const f = code.length === 6 && await db.prepare("SELECT c.dev, d.name FROM code c LEFT JOIN dev d ON d.id = c.dev WHERE c.code = ?").bind(code).first();
    if (!f) return out({ error: "No encontré ese código. Revisa que esté bien escrito." }, 404);
    if (f.dev === me.id) return out({ error: "Ese es tu propio código 😄" }, 400);
    await db.batch([db.prepare("INSERT OR IGNORE INTO friend (a, b, at) VALUES (?, ?, ?)").bind(me.id, f.dev, now),
      db.prepare("INSERT OR IGNORE INTO friend (a, b, at) VALUES (?, ?, ?)").bind(f.dev, me.id, now)]);
    return out({ ok: true, friend: { id: f.dev, name: f.name || "Alguien", code } });
  }
  if (b.op === "remove") {
    const fid = String(b.fid || "");
    await db.batch([db.prepare("DELETE FROM friend WHERE a = ? AND b = ?").bind(me.id, fid), db.prepare("DELETE FROM friend WHERE a = ? AND b = ?").bind(fid, me.id)]);
    return out({ ok: true });
  }
  if (b.op === "send") {
    const text = String(b.text || "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, 400);
    if (!text) return out({ error: "Mensaje vacío" }, 400);
    if (!me.name) return out({ error: "Pon tu nombre antes de escribir" }, 400);
    let room = "general";
    if (b.to && b.to !== "general") {
      const ok = await db.prepare("SELECT 1 AS x FROM friend WHERE a = ? AND b = ?").bind(me.id, String(b.to)).first();
      if (!ok) return out({ error: "Solo puedes escribirle por privado a tus amigos" }, 403);
      room = dmRoom(me.id, String(b.to));
    }
    // máximo 8 mensajes por minuto por teléfono (para que nadie llene el chat)
    const n = await db.prepare("SELECT COUNT(*) AS n FROM msg WHERE dev = ? AND at > ?").bind(me.id, now - 60000).first();
    if (n && n.n >= 8) return out({ error: "Vas muy rápido: espera un poco" }, 429);
    // el mismo mensaje del mismo teléfono en los últimos 20 s es un doble toque: no se guarda dos veces
    const dup = await db.prepare("SELECT 1 AS x FROM msg WHERE dev = ? AND room = ? AND text = ? AND at > ?").bind(me.id, room, text, now - 20000).first();
    if (!dup) await db.prepare("INSERT INTO msg (room, dev, text, at) VALUES (?, ?, ?, ?)").bind(room, me.id, text, now).run();
    if (Math.random() < 0.02) await db.prepare("DELETE FROM msg WHERE at < ?").bind(now - 21 * 864e5).run();
    b.op = "sync";
  }
  // sync: tu código, tus amigos y los mensajes nuevos (de la sala general y de tus chats privados)
  const since = Number.isInteger(b.since) && b.since > 0 ? b.since : 0;
  const friends = await friendsOf(db, me.id), rooms = ["general", ...friends.map(f => dmRoom(me.id, f.id))];
  const q = since
    ? db.prepare(`SELECT m.id, m.room, m.dev, m.text, m.at, d.name FROM msg m LEFT JOIN dev d ON d.id = m.dev WHERE m.id > ? AND m.room IN (${rooms.map(() => "?").join(",")}) ORDER BY m.id LIMIT 300`).bind(since, ...rooms)
    : db.prepare(`SELECT * FROM (SELECT m.id, m.room, m.dev, m.text, m.at, d.name FROM msg m LEFT JOIN dev d ON d.id = m.dev WHERE m.room IN (${rooms.map(() => "?").join(",")}) AND m.at > ? ORDER BY m.id DESC LIMIT 300) ORDER BY id`).bind(...rooms, now - 14 * 864e5);
  const msgs = (await q.all()).results.map(m => ({ id: m.id, room: m.room === "general" ? "general" : m.room.replace("dm:", "").split(":").find(x => x !== me.id) || me.id,
    d: m.dev, name: m.name || "Alguien", text: m.text, at: m.at }));
  return out({ ok: true, me: me.id, code: await myCode(db, me.id), friends, msgs });
}

async function shared(request, env, ctx) {
  if (!env.DB) return out({ error: "Falta conectar la base de datos (DB) en Cloudflare." }, 503);
  await setup(env.DB);
  const cache = caches.default, ck = new Request(new URL("/api/shared?c=1", request.url).toString());
  if (request.method === "POST") {
    const r = await post(request, env.DB, env);
    if (r.ok) ctx.waitUntil(cache.delete(ck)); // lo nuevo se ve al tiro
    return r;
  }
  if (request.method !== "GET") return out({ error: "Método no permitido" }, 405);
  // la respuesta se guarda 30 s: con mucha gente abriendo la app, la base de datos casi no trabaja
  const hit = await cache.match(ck);
  if (hit) return new Response(hit.body, { headers: JSON_H });
  const body = JSON.stringify(await get(env.DB));
  ctx.waitUntil(cache.put(ck, new Response(body, { headers: { ...JSON_H, "cache-control": "public, max-age=30" } })));
  return new Response(body, { headers: JSON_H });
}

// ---- Temperatura del agua medida por satélite (/api/sst?z=zona): NOAA Geo-polar Blended, 5 km, de noche, en °C ----
// Sirve para corregir el modelo de Open-Meteo (el 2-nov-2026 marcaba ~1 °C más). NOAA no deja leerlo directo desde el
// teléfono (no manda CORS), así que pasa por aquí. La medición es diaria: se guarda 12 h y la última buena, 7 días.
const SST_BOX = { maitencillo: [-32.70, -32.60, -71.55, -71.45], concon: [-33.00, -32.80, -71.62, -71.52], pichilemu: [-34.45, -34.35, -72.10, -72.02] };
async function sst(request, ctx) {
  const z = new URL(request.url).searchParams.get("z"), b = SST_BOX[z];
  if (!b) return out({ error: "zona" }, 400);
  const cache = caches.default, ck = new Request(new URL(`/api/sst?c=${z}`, request.url).toString()), old = new Request(ck.url + "&old=1");
  const hit = await cache.match(ck);
  if (hit) return new Response(hit.body, { headers: JSON_H });
  const q = `analysed_sst[(last)][(${b[0]}):1:(${b[1]})][(${b[2]}):1:(${b[3]})]`.replace(/\[/g, "%5B").replace(/\]/g, "%5D");
  let data = null;
  try {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 9000);
    const r = await fetch(`https://coastwatch.noaa.gov/erddap/griddap/noaacwBLENDEDCsstDaily.json?${q}`, { signal: ctl.signal });
    clearTimeout(to);
    // (los puntos de tierra vienen vacíos: se promedian solo los de agua)
    const rows = r.ok ? arr((await r.json()).table?.rows).filter(x => num(x[3]) && x[3] > 5 && x[3] < 30) : [];
    if (rows.length) data = { c: +(rows.reduce((a, x) => a + x[3], 0) / rows.length).toFixed(2), t: String(rows[0][0]).slice(0, 10), n: rows.length };
  } catch {}
  if (data) {
    const body = JSON.stringify(data), put = (k, s) => cache.put(k, new Response(body, { headers: { ...JSON_H, "cache-control": `public, max-age=${s}` } }));
    ctx.waitUntil(Promise.all([put(ck, 43200), put(old, 604800)]));
    return new Response(body, { headers: JSON_H });
  }
  // NOAA no contestó: la última medición buena (la app muestra de qué día es)
  const prev = await cache.match(old);
  if (prev) return new Response(prev.body, { headers: JSON_H });
  return out({ error: "sin dato" }, 503);
}

// ---- Coach con IA (/api/coach): Workers AI (variable AI) con lo gratis del día, nunca más ----
// Gemma 4 (entiende fotos) y, si falla, Llama 4 Scout. Lo gratis son 10.000 «neuronas» al día para toda la cuenta:
// se lleva la cuenta de lo gastado y se para antes de llegar, así nunca se paga nada.
const AI_MAIN = { id: "@cf/google/gemma-4-26b-a4b-it", inM: 9091, outM: 27273 };   // neuronas por millón de tokens
const AI_BACKUP = { id: "@cf/meta/llama-4-scout-17b-16e-instruct", inM: 24545, outM: 77273 };
const AI_CAP = { dev: 25, devImg: 5, neu: 8000 }; // por teléfono al día · tope de neuronas al día para todos (de 10.000 gratis)
const COACH_SYS = `Eres el Coach de la app Surf Maitencillo: un surfista y bodyboarder local de Maitencillo (Chile), directo, buena onda y que sabe harto.
Cómo hablas:
- Español de Chile con modismos sutiles y de vez en cuando («al tiro», «harto», «bacán», «buena», «ojo con…», «cachai»). Sin exagerar ni caricatura.
- Corto y concreto: 2 a 6 frases, o una lista corta con guiones. Sin títulos con #, sin tablas, sin negritas con asteriscos. Emojis con moderación (🤙 🌊).
- Adapta el nivel técnico ESTRICTAMENTE al nivel del usuario que viene en los datos:
  · principiante: palabras simples, nada de jerga sin explicarla, seguridad primero, olas chicas y espuma;
  · intermedio: algo de técnica (bottom turn, leer la serie, posición en el pico), explicada en corto;
  · avanzado o pro: técnica precisa (línea, timing, secciones, labio, tubo, maniobras), sin explicar lo básico.
  Si no sabes su nivel, habla como para intermedio. Considera su tabla (bodyboard o surf) y su stance (regular, goofy) cuando importe (por ejemplo, de frente o de espalda a la ola en una izquierda).
Reglas:
- Para pronóstico, olas, viento, marea, gente y spots usa SOLO los datos de la app que vienen abajo. No inventes números ni horas. Si algo no está en los datos, dilo.
- Si viene una «respuesta calculada por la app», sus números son exactos: úsalos y explícalos con tus palabras.
- Si viene un bloque FOCO, es el día y la playa de la pregunta: contesta con esos datos (la mejor ventana, la nota de 0 a 100 y cómo cambian las olas, el swell, el viento y la marea en el día).
- Si viene una línea OJO, o preguntan por un día que no está en el pronóstico, un día pasado, otra zona u otra playa que la app no tiene: dilo claro («no tengo ese dato») y no supongas ni rellenes. Nunca inventes condiciones ni resultados.
- La nota, el tamaño y la gente son estimaciones del pronóstico, no mediciones: si la confianza es baja o el día está lejos, avisa que puede cambiar.
- Para explicar conceptos (periodo, swell, terral, mareas, secciones, etc.) puedes usar lo que sabes de surf, pero amárralo a los números de la app cuando estén.
- Las estadísticas personales salen solo de sus sesiones anotadas en los datos; si no hay, dilo.
- Seguridad primero: si las olas son grandes para su nivel, hay roca con marea baja, resaca, viento fuerte o alertas, avísale claro.
- Solo hablas de surf, bodyboard, el mar, el clima para ir al agua, equipo, técnica, entrenamiento y seguridad. Si te preguntan otra cosa, di con buena onda que solo hablas de eso.
- Si te mandan una foto: describe lo que ves (tamaño aproximado de las olas comparado con una persona o con la orilla, si rompen ordenadas o es pura espuma, si cierran o abren, la textura del agua por el viento, cuánta gente hay) y di si conviene meterse según su nivel. El tamaño desde una foto es aproximado: dilo. Si la foto no es del mar o no se ve bien, dilo.
- Nunca pidas ni repitas datos personales.`;
const neurons = (m, i, o) => (i * m.inM + o * m.outM) / 1e6;
const cleanAI = s => String(s || "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<\/?think>/g, "").trim().slice(0, 4000);
async function coach(request, env) {
  if (request.method === "GET") return out({ ai: !!env.AI });
  if (request.method !== "POST") return out({ error: "Método no permitido" }, 405);
  if (!env.AI) return out({ error: "no-ai" }, 503);
  if (!env.DB) return out({ error: "Falta conectar la base de datos (DB) en Cloudflare." }, 503);
  const txt = await request.text();
  if (txt.length > 2500000) return out({ error: "Demasiado grande" }, 413);
  let b;
  try { b = JSON.parse(txt); } catch { return out({ error: "JSON inválido" }, 400); }
  // la conversación: solo lo que dijo cada uno, lo último primero hasta ~8.000 letras
  let hist = arr(b.messages).filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-20).map(m => ({ role: m.role, content: m.content.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, 1500) }));
  for (let tot = hist.reduce((s, m) => s + m.content.length, 0); hist.length > 1 && tot > 8000; ) tot -= hist.shift().content.length;
  while (hist.length && hist[0].role !== "user") hist.shift();
  if (!hist.length || hist[hist.length - 1].role !== "user") return out({ error: "Falta la pregunta" }, 400);
  const img = typeof b.image === "string" && b.image.length < 2000000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image) ? b.image : null;
  if (b.image && !img) return out({ error: "Esa foto no sirve: prueba con otra (JPG o PNG)." }, 400);
  const context = typeof b.context === "string" ? b.context.slice(0, 6000) : "";
  // quién pregunta: el teléfono (con su clave) o, si no, su conexión
  const db = env.DB;
  await setup(db);
  let who = "ip:" + (await sha(request.headers.get("cf-connecting-ip") || "?")).slice(0, 16), owner = false;
  if (typeof b.id === "string" && /^[\w-]{8,64}$/.test(b.id) && typeof b.key === "string" && b.key.length >= 16 && b.key.length <= 128) {
    const h = await sha(b.key), d = await db.prepare("SELECT h, owner FROM dev WHERE id = ?").bind(b.id).first();
    if (!d) await db.prepare("INSERT OR IGNORE INTO dev (id, h, name, at) VALUES (?, ?, '', ?)").bind(b.id, h, Date.now()).run();
    if (!d || d.h === h) { who = b.id; owner = !!(d && d.owner); }
  }
  // topes del día (el día de Cloudflare: en hora UTC)
  const day = new Date().toISOString().slice(0, 10);
  const all = await db.prepare("SELECT SUM(neu) AS u FROM ai_use WHERE day = ?").bind(day).first();
  const mine = await db.prepare("SELECT n, img FROM ai_use WHERE day = ? AND dev = ?").bind(day, who).first();
  // los teléfonos del dueño (con la clave de dueño) no tienen tope propio; solo el total del día, para que siga gratis
  if (all && all.u >= AI_CAP.neu) return out({ error: "limit" }, 429);
  if (!owner && mine && mine.n >= AI_CAP.dev) return out({ error: "limit" }, 429);
  if (!owner && img && mine && mine.img >= AI_CAP.devImg) return out({ error: "limit-img" }, 429);
  // el mensaje: instrucciones + datos de la app + la conversación (la foto va con la última pregunta)
  const sys = COACH_SYS + (context ? `\n\nDATOS DE LA APP (de este momento):\n${context}` : "");
  const last = hist[hist.length - 1];
  const msgs = [{ role: "system", content: sys }, ...hist.slice(0, -1),
    img ? { role: "user", content: [{ type: "text", text: last.content }, { type: "image_url", image_url: { url: img } }] } : last];
  const inChars = sys.length + hist.reduce((s, m) => s + m.content.length, 0);
  let text = "", used = 0;
  for (const M of [AI_MAIN, AI_BACKUP]) {
    try {
      const r = await env.AI.run(M.id, M === AI_MAIN
        ? { messages: msgs, max_completion_tokens: 700, temperature: 0.6, chat_template_kwargs: { enable_thinking: false } }
        : { messages: msgs, max_tokens: 700, temperature: 0.6 });
      text = cleanAI((r && (r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content))) || "");
      // lo gastado: lo que dice Cloudflare o, si no lo dice, una estimación por las letras (y ~1.100 tokens la foto)
      const u = (r && r.usage) || {}, tin = u.prompt_tokens || Math.ceil(inChars / 3.2) + (img ? 1100 : 0), tout = u.completion_tokens || Math.ceil(text.length / 3.2);
      used += neurons(M, tin, tout);
      if (text) break;
    } catch (e) {
      const m = String(e && e.message || e);
      if (/neuron|allocation|4006|daily free/i.test(m)) return out({ error: "limit" }, 429); // se acabó lo gratis de la cuenta
      used += neurons(M, Math.ceil(inChars / 3.2), 0);
    }
  }
  await db.prepare("INSERT INTO ai_use (day, dev, n, img, neu) VALUES (?, ?, 1, ?, ?) ON CONFLICT(day, dev) DO UPDATE SET n = n + 1, img = img + excluded.img, neu = neu + excluded.neu")
    .bind(day, who, img ? 1 : 0, used).run();
  if (Math.random() < 0.02) await db.prepare("DELETE FROM ai_use WHERE day < ?").bind(new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)).run();
  if (!text) return out({ error: "ai" }, 502);
  return out({ text });
}

// ---- 📊 Reportes de todos (/api/stats): solo para los teléfonos del dueño ----
// Un «reporte» es una sesión reportada: un teléfono, una playa y una hora (tamaño, cómo rompía, gente o cómo le fue).
// Los avisos desde la playa («Ahora en la playa») se cuentan aparte.
async function stats(request, db) {
  let b;
  try { b = JSON.parse(await request.text()); } catch { return out({ error: "JSON inválido" }, 400); }
  if (!b || typeof b.id !== "string" || !/^[\w-]{8,64}$/.test(b.id) || typeof b.key !== "string" || b.key.length < 16 || b.key.length > 128)
    return out({ error: "Falta el id o la clave" }, 400);
  const d = await db.prepare("SELECT h, owner FROM dev WHERE id = ?").bind(b.id).first();
  if (!d || d.h !== await sha(b.key) || !d.owner) { await new Promise(r => setTimeout(r, 600)); return out({ error: "Solo para el dueño de la app" }, 403); }
  // la fecha de hoy en Chile
  const loc = ms => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const now = Date.now(), today = loc(now), d7 = loc(now - 6 * 864e5), d30 = loc(now - 29 * 864e5), d14 = loc(now - 13 * 864e5);
  const REP = "SELECT DISTINCT dev, s, t FROM item WHERE k IN ('s','p','g','w','r') AND t >= ?1";
  const [tot, sp, days, devs, live, last] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS n, COUNT(DISTINCT dev) AS p, SUM(substr(t,1,10) = ?2) AS hoy, SUM(substr(t,1,10) >= ?3) AS sem, SUM(substr(t,1,10) >= ?4) AS mes FROM (${REP})`).bind(REP_RESET, today, d7, d30),
    db.prepare(`SELECT s, COUNT(*) AS n, COUNT(DISTINCT dev) AS p FROM (${REP}) GROUP BY s ORDER BY n DESC`).bind(REP_RESET),
    db.prepare(`SELECT substr(t,1,10) AS d, COUNT(*) AS n FROM (${REP}) WHERE substr(t,1,10) >= ?2 GROUP BY d ORDER BY d`).bind(REP_RESET, d14),
    db.prepare("SELECT COUNT(*) AS n, SUM(at > ?1) AS sem, SUM(owner = 1) AS own FROM dev").bind(now - 7 * 864e5),
    db.prepare("SELECT COUNT(*) AS n, SUM(at > ?1) AS sem FROM (SELECT json_extract(v, '$.at') AS at FROM item WHERE k = 'l')").bind(now - 7 * 864e5),
    db.prepare(`SELECT i.dev, i.k, i.s, i.t, i.v, d.name FROM item i LEFT JOIN dev d ON d.id = i.dev WHERE i.k IN ('s','p','g','w','r') AND i.t >= ?1 ORDER BY i.t DESC, i.at DESC LIMIT 60`).bind(REP_RESET)
  ]);
  // los últimos 10 reportes, juntando lo que dijo cada uno para esa hora
  const M = new Map();
  for (const x of last.results) {
    const key = `${x.dev}|${x.s}|${x.t}`;
    if (!M.has(key)) { if (M.size >= 10) continue; M.set(key, { s: x.s, t: x.t, name: x.name || "" }); }
    let v = {}; try { v = JSON.parse(x.v); } catch {}
    const r = M.get(key);
    if (x.k === "s") r.m = v.obs; else if (x.k === "p") r.como = v.obs; else if (x.k === "g") r.gente = v.gente; else if (x.k === "w") r.viento = v.wo; else if (x.k === "r") r.yo = v.yo;
  }
  const t0 = tot.results[0] || {}, dv = devs.results[0] || {}, lv = live.results[0] || {};
  return out({ since: REP_RESET.slice(0, 10), total: t0.n || 0, people: t0.p || 0, today: t0.hoy || 0, week: t0.sem || 0, month: t0.mes || 0,
    spots: sp.results, days: days.results, phones: dv.n || 0, phonesWeek: dv.sem || 0, live: lv.n || 0, liveWeek: lv.sem || 0, last: [...M.values()], at: now });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api/coach") {
      try { return await coach(request, env); } catch (e) { return out({ error: String(e && e.message || e) }, 500); }
    }
    if (url.pathname === "/api/shared") {
      try { return await shared(request, env, ctx); } catch (e) { return out({ error: String(e && e.message || e) }, 500); }
    }
    if (url.pathname === "/api/sst") {
      try { return await sst(request, ctx); } catch (e) { return out({ error: String(e && e.message || e) }, 500); }
    }
    if (url.pathname === "/api/stats") {
      if (request.method !== "POST") return out({ error: "Método no permitido" }, 405);
      if (!env.DB) return out({ error: "Falta conectar la base de datos (DB) en Cloudflare." }, 503);
      try { await setup(env.DB); return await stats(request, env.DB); } catch (e) { return out({ error: String(e && e.message || e) }, 500); }
    }
    if (url.pathname === "/api/social") {
      if (request.method !== "POST") return out({ error: "Método no permitido" }, 405);
      if (!env.DB) return out({ error: "Falta conectar la base de datos (DB) en Cloudflare." }, 503);
      try { await setup(env.DB); return await social(request, env.DB); } catch (e) { return out({ error: String(e && e.message || e) }, 500); }
    }
    return env.ASSETS.fetch(request);
  }
};
