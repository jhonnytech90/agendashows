const encoder = new TextEncoder();
const VALID_TYPES = new Set(["CONFIRMADO", "ESTUDIO", "LIVE", "MIDIA", "OUTROS", "PODCAST", "PROGRAMA DE TV", "RESERVADO", "TRAMITACAO"]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
function bad(message, status = 400) { return json({ error: message }, status); }
function id() { return crypto.randomUUID(); }
function base64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function fromBase64url(value) {
  const raw = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function signJwt(payload, secret) {
  const header = base64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = base64url(encoder.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 })));
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${header}.${body}`)));
  return `${header}.${body}.${base64url(sig)}`;
}
async function verifyJwt(token, secret) {
  const [header, body, signature] = token.split(".");
  if (!header || !body || !signature) return null;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, fromBase64url(signature), encoder.encode(`${header}.${body}`));
  if (!valid) return null;
  const payload = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
  return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
}
async function hashPassword(password, salt = base64url(crypto.getRandomValues(new Uint8Array(16)))) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encoder.encode(salt), iterations: 100000, hash: "SHA-256" }, key, 256);
  return `pbkdf2$100000$${salt}$${base64url(new Uint8Array(bits))}`;
}
async function passwordMatches(password, stored) {
  const [kind, iterations, salt, expected] = stored.split("$");
  if (kind !== "pbkdf2") return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: encoder.encode(salt), iterations: Number(iterations), hash: "SHA-256" }, key, 256);
  const actual = base64url(new Uint8Array(bits));
  if (actual.length !== expected.length) return false;
  let diff = 0; for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
async function ensureMaster(env, username, password) {
  let account = await env.DB.prepare("SELECT * FROM users WHERE username=? AND role='master'").bind(username).first();
  if (!account && username === "master" && env.MASTER_PASSWORD && password === env.MASTER_PASSWORD) {
    const masterId = id();
    await env.DB.prepare("INSERT INTO users (id,username,password,role) VALUES (?, 'master', ?, 'master')")
      .bind(masterId, await hashPassword(password)).run();
    account = await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(masterId).first();
  }
  return account;
}

async function currentUser(request, env) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  return token ? verifyJwt(token, env.JWT_SECRET) : null;
}
function canManage(user, agendaId) { return user?.role === "master" || (user?.role === "admin" && user.agendaId === agendaId); }
function cleanAgenda(row) {
  if (!row) return null;
  const { ical_url, ...agenda } = row;
  return { ...agenda, logoUrl: agenda.logo_url };
}
function requireIcalUrl(value) {
  if (!value) return null;
  let url; try { url = new URL(value); } catch { throw new Error("Link iCal inválido"); }
  if (url.protocol !== "https:" || url.hostname !== "calendar.google.com") throw new Error("Use um link https do Google Calendar (calendar.google.com)");
  if (!url.pathname.includes("/ical/") || !url.pathname.endsWith(".ics")) throw new Error("O link deve ser o endereço privado iCal (.ics) do Google Calendar");
  return url.toString();
}

// iCalendar usa linhas dobradas e propriedades com parâmetros (DTSTART;TZID=...).
function parseIcal(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").reduce((all, line) => {
    if (/^[ \t]/.test(line) && all.length) all[all.length - 1] += line.slice(1); else all.push(line);
    return all;
  }, []);
  const entries = []; let event = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { event = {}; continue; }
    if (line === "END:VEVENT") { if (event?.UID && event.DTSTART) entries.push(event); event = null; continue; }
    if (!event) continue;
    const split = line.indexOf(":"); if (split < 0) continue;
    const key = line.slice(0, split).split(";", 1)[0];
    event[key] = line.slice(split + 1).replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
  }
  return entries;
}
function icalDate(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(value || "");
  if (!match) return null;
  return { date: `${match[1]}-${match[2]}-${match[3]}`, time: match[4] ? `${match[4]}:${match[5]}` : "" };
}
function icalToEvent(entry) {
  const start = icalDate(entry.DTSTART); if (!start) return null;
  const title = (entry.SUMMARY || "SHOW").trim();
  const cityState = /^(.+?)\s*\/\s*([A-Za-z]{2})$/.exec(title);
  const description = entry.DESCRIPTION || "";
  const field = (name) => new RegExp(`^${name}\\s*:\\s*(.+)$`, "im").exec(description)?.[1]?.trim() || "";
  const type = field("TIPO").toUpperCase();
  return {
    externalUid: entry.UID,
    date: start.date, time: start.time,
    city: (cityState ? cityState[1] : title).toUpperCase(),
    state: (cityState ? cityState[2] : field("ESTADO") || "--").toUpperCase(),
    venue: entry.LOCATION || "",
    type: VALID_TYPES.has(type) ? type : "CONFIRMADO",
    soundcheck: field("PASSAGEM DE SOM") || field("SOUNDCHECK"),
    // Preserva a descrição completa do Google Calendar para a aba "Descrição".
    notes: description
  };
}
async function syncAgenda(env, agenda) {
  try {
    const response = await fetch(agenda.ical_url, { headers: { Accept: "text/calendar" }, redirect: "follow" });
    if (!response.ok) throw new Error(`Google Calendar respondeu ${response.status}`);
    const parsed = parseIcal(await response.text()).map(icalToEvent).filter(Boolean);
    const known = await env.DB.prepare("SELECT id, external_uid FROM events WHERE agenda_id=? AND source='ical'").bind(agenda.id).all();
    const ids = new Map(known.results.map(e => [e.external_uid, e.id]));
    const statements = [];
    for (const event of parsed) {
      const eventId = ids.get(event.externalUid) || id();
      statements.push(env.DB.prepare(`INSERT INTO events (id,agenda_id,date,city,state,venue,type,time,soundcheck,notes,external_uid,source)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'ical')
        ON CONFLICT(agenda_id,external_uid) DO UPDATE SET date=excluded.date,city=excluded.city,state=excluded.state,venue=excluded.venue,type=excluded.type,time=excluded.time,soundcheck=excluded.soundcheck,notes=excluded.notes,updated_at=datetime('now')`)
        .bind(eventId, agenda.id, event.date, event.city, event.state, event.venue, event.type, event.time, event.soundcheck, event.notes, event.externalUid));
    }
    const received = new Set(parsed.map(e => e.externalUid));
    for (const stale of known.results) if (!received.has(stale.external_uid)) statements.push(env.DB.prepare("DELETE FROM events WHERE id=?").bind(stale.id));
    for (let i = 0; i < statements.length; i += 25) await env.DB.batch(statements.slice(i, i + 25));
    await env.DB.prepare("UPDATE agendas SET last_synced_at=datetime('now'), last_sync_error=NULL WHERE id=?").bind(agenda.id).run();
    return { ok: true, count: parsed.length };
  } catch (error) {
    await env.DB.prepare("UPDATE agendas SET last_sync_error=? WHERE id=?").bind(String(error.message || error).slice(0, 500), agenda.id).run();
    return { ok: false, error: String(error.message || error) };
  }
}
async function syncAll(env) {
  const { results } = await env.DB.prepare("SELECT * FROM agendas WHERE ical_url IS NOT NULL AND ical_url != ''").all();
  for (const agenda of results) await syncAgenda(env, agenda);
}

async function handleApi(request, env, url) {
  const path = url.pathname.replace(/^\/api/, "");
  const method = request.method;
  const user = await currentUser(request, env);
  const body = async () => request.json().catch(() => ({}));

  if (method === "POST" && path === "/auth/login") {
    const { username, password, slug } = await body();
    if (!username || !password) return bad("Campos obrigatórios");
    let account, agenda = null;
    if (slug) {
      agenda = await env.DB.prepare("SELECT * FROM agendas WHERE slug=?").bind(slug).first();
      if (!agenda) return bad("Agenda não encontrada", 404);
      account = await env.DB.prepare("SELECT * FROM users WHERE username=? AND agenda_id=?").bind(username, agenda.id).first();
    } else account = await ensureMaster(env, username, password);
    if (!account || !(await passwordMatches(password, account.password))) return bad("Usuário ou senha incorretos", 401);
    const token = await signJwt({ id: account.id, username: account.username, role: account.role, agendaId: account.agenda_id, slug: agenda?.slug }, env.JWT_SECRET);
    return json({ token, user: { id: account.id, username: account.username, role: account.role }, agenda: cleanAgenda(agenda) });
  }
  if (method === "GET" && path === "/auth/me") {
    if (!user) return bad("Token inválido ou expirado", 401);
    const account = await env.DB.prepare("SELECT id,username,role,agenda_id FROM users WHERE id=?").bind(user.id).first();
    if (!account) return bad("Usuário não encontrado", 404);
    const agenda = account.agenda_id ? await env.DB.prepare("SELECT * FROM agendas WHERE id=?").bind(account.agenda_id).first() : null;
    return json({ user: account, agenda: cleanAgenda(agenda) });
  }

  const syncMatch = path.match(/^\/agenda\/([^/]+)\/integration\/sync$/);
  if (syncMatch && method === "POST") {
    const agenda = await env.DB.prepare("SELECT * FROM agendas WHERE slug=?").bind(syncMatch[1]).first();
    if (!agenda) return bad("Agenda não encontrada", 404);
    if (!canManage(user, agenda.id)) return bad("Acesso negado", 403);
    if (!agenda.ical_url) return bad("Cadastre o link iCal antes de sincronizar");
    const result = await syncAgenda(env, agenda);
    return result.ok ? json(result) : bad(`Falha na sincronização: ${result.error}`, 502);
  }

  const agendaMatch = path.match(/^\/agenda\/([^/]+)(?:\/events(?:\/([^/]+))?|\/integration)?$/);
  if (agendaMatch) {
    const [, slug, eventId] = agendaMatch;
    const agenda = await env.DB.prepare("SELECT * FROM agendas WHERE slug=?").bind(slug).first();
    if (!agenda) return bad("Agenda não encontrada", 404);
    if (method === "GET" && !eventId && !path.endsWith("/integration")) {
      const events = await env.DB.prepare("SELECT * FROM events WHERE agenda_id=? ORDER BY date,time").bind(agenda.id).all();
      return json({ agenda: cleanAgenda(agenda), events: events.results });
    }
    if (path.endsWith("/integration")) {
      if (!canManage(user, agenda.id)) return bad("Acesso negado", 403);
      if (method === "GET") return json({ icalUrl: agenda.ical_url || "", lastSyncedAt: agenda.last_synced_at, lastSyncError: agenda.last_sync_error });
      if (method === "PUT") {
        const { icalUrl: submittedIcalUrl } = await body(); let icalUrl;
        try { icalUrl = requireIcalUrl(submittedIcalUrl); } catch (e) { return bad(e.message); }
        await env.DB.prepare("UPDATE agendas SET ical_url=?, last_sync_error=NULL WHERE id=?").bind(icalUrl, agenda.id).run();
        return json({ ok: true, message: icalUrl ? "Link salvo. A primeira sincronização ocorrerá em até uma hora." : "Sincronização desativada." });
      }
    }
    if (!canManage(user, agenda.id)) return bad("Acesso negado", 403);
    if (method === "POST" && path.endsWith("/events")) {
      const event = await body(); if (!event.date || !event.city || !event.state) return bad("Campos obrigatórios: date, city, state");
      const eventId = id();
      await env.DB.prepare("INSERT INTO events (id,agenda_id,date,city,state,venue,type,time,soundcheck,lat,lng,notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(eventId, agenda.id, event.date, event.city, event.state, event.venue || "", VALID_TYPES.has(event.type) ? event.type : "CONFIRMADO", event.time || "", event.soundcheck || "", event.lat || null, event.lng || null, event.notes || "").run();
      return json(await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(eventId).first(), 201);
    }
    if (eventId && method === "PUT") {
      const event = await body();
      await env.DB.prepare("UPDATE events SET date=?,city=?,state=?,venue=?,type=?,time=?,soundcheck=?,lat=?,lng=?,notes=?,updated_at=datetime('now') WHERE id=? AND agenda_id=?")
        .bind(event.date, event.city, event.state, event.venue || "", VALID_TYPES.has(event.type) ? event.type : "CONFIRMADO", event.time || "", event.soundcheck || "", event.lat || null, event.lng || null, event.notes || "", eventId, agenda.id).run();
      return json(await env.DB.prepare("SELECT * FROM events WHERE id=?").bind(eventId).first());
    }
    if (eventId && method === "DELETE") { await env.DB.prepare("DELETE FROM events WHERE id=? AND agenda_id=?").bind(eventId, agenda.id).run(); return json({ ok: true }); }
  }

  if (!path.startsWith("/admin")) return bad("Rota não encontrada", 404);
  if (user?.role !== "master") return bad("Acesso negado", 403);
  if (method === "GET" && path === "/admin/agendas") {
    const { results } = await env.DB.prepare("SELECT * FROM agendas ORDER BY created_at DESC").all();
    const output = await Promise.all(results.map(async agenda => ({ ...cleanAgenda(agenda), ical_url: agenda.ical_url, users: (await env.DB.prepare("SELECT id,username,role,created_at FROM users WHERE agenda_id=?").bind(agenda.id).all()).results, eventCount: (await env.DB.prepare("SELECT COUNT(*) n FROM events WHERE agenda_id=?").bind(agenda.id).first()).n })));
    return json(output);
  }
  if (method === "POST" && path === "/admin/agendas") {
    const { name, slug, adminUsername, adminPassword, logoUrl, icalUrl } = await body();
    if (!name || !slug || !adminUsername || !adminPassword) return bad("Campos obrigatórios: name, slug, adminUsername, adminPassword");
    if (!/^[a-z0-9-]+$/.test(slug)) return bad("Slug inválido");
    let validIcal; try { validIcal = requireIcalUrl(icalUrl); } catch (e) { return bad(e.message); }
    const agendaId = id();
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO agendas (id,slug,name,logo_url,ical_url) VALUES (?,?,?,?,?)").bind(agendaId, slug, name, logoUrl || null, validIcal),
        env.DB.prepare("INSERT INTO users (id,agenda_id,username,password,role) VALUES (?,?,?,?, 'admin')").bind(id(), agendaId, adminUsername, await hashPassword(adminPassword))
      ]);
    } catch { return bad("Slug ou usuário já está em uso", 409); }
    return json({ agenda: cleanAgenda(await env.DB.prepare("SELECT * FROM agendas WHERE id=?").bind(agendaId).first()) }, 201);
  }
  const adminAgenda = path.match(/^\/admin\/agendas\/([^/]+)$/);
  if (adminAgenda) {
    const agenda = await env.DB.prepare("SELECT * FROM agendas WHERE id=?").bind(adminAgenda[1]).first(); if (!agenda) return bad("Agenda não encontrada", 404);
    if (method === "PUT") {
      const { name, slug, logoUrl, icalUrl } = await body(); let validIcal;
      try { validIcal = requireIcalUrl(icalUrl); } catch (e) { return bad(e.message); }
      if (!name || !slug || !/^[a-z0-9-]+$/.test(slug)) return bad("Nome e slug válidos são obrigatórios");
      try { await env.DB.prepare("UPDATE agendas SET name=?,slug=?,logo_url=?,ical_url=?,last_sync_error=NULL WHERE id=?").bind(name, slug, logoUrl || null, validIcal, agenda.id).run(); } catch { return bad("Slug já está em uso", 409); }
      return json(cleanAgenda(await env.DB.prepare("SELECT * FROM agendas WHERE id=?").bind(agenda.id).first()));
    }
    if (method === "DELETE") { await env.DB.prepare("DELETE FROM agendas WHERE id=?").bind(agenda.id).run(); return json({ ok: true }); }
  }
  const newUser = path.match(/^\/admin\/agendas\/([^/]+)\/users$/);
  if (newUser && method === "POST") {
    const { username, password, role } = await body(); if (!username || !password || !["admin", "user"].includes(role)) return bad("Dados de usuário inválidos");
    const userId = id(); try { await env.DB.prepare("INSERT INTO users (id,agenda_id,username,password,role) VALUES (?,?,?,?,?)").bind(userId, newUser[1], username, await hashPassword(password), role).run(); } catch { return bad("Usuário já está em uso", 409); }
    return json({ id: userId, username, role }, 201);
  }
  const deleteUser = path.match(/^\/admin\/users\/([^/]+)$/);
  if (deleteUser && method === "DELETE") { await env.DB.prepare("DELETE FROM users WHERE id=? AND role!='master'").bind(deleteUser[1]).run(); return json({ ok: true }); }
  const resetUser = path.match(/^\/admin\/users\/([^/]+)\/password$/);
  if (resetUser && method === "PUT") { const { password } = await body(); if (!password || password.length < 4) return bad("Senha muito curta"); await env.DB.prepare("UPDATE users SET password=? WHERE id=?").bind(await hashPassword(password), resetUser[1]).run(); return json({ ok: true }); }
  return bad("Rota não encontrada", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": url.origin, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS" } });

    if (url.pathname.startsWith("/api/")) {
      if (!env.JWT_SECRET) return bad("JWT_SECRET não configurado", 500);
      return handleApi(request, env, url);
    }

    // ── Serve manifest dinamico por slug ──────────────────────────────────────
    // O Safari so le o manifest que estava no HTML no momento do carregamento.
    // Manifest injetado via JS e ignorado para "Adicionar a Tela Inicial".
    // Solucao: interceptar as paginas de slug e injetar o manifest correto
    // diretamente no <head> do HTML antes de servir para o browser.
    const slugMatch = url.pathname.match(/^\/([a-z0-9-]+)(\/.*)?$/);
    if (slugMatch) {
      const slug = slugMatch[1];
      const skip = ["admin", "api", "static", "uploads", "favicon.ico", "logo192.png", "logo512.png", "manifest.json", "app.webmanifest", "robots.txt"];
      const hasExt = url.pathname.includes(".");

      if (!skip.includes(slug) && !hasExt) {
        const agenda = await env.DB.prepare("SELECT * FROM agendas WHERE slug=?").bind(slug).first();
        if (agenda) {
          // Busca o index.html original dos assets estaticos
          const assetRes = await env.ASSETS.fetch(new Request(url.origin + "/index.html", { headers: request.headers }));
          let html = await assetRes.text();

          const origin = url.origin;
          const logoUrl = agenda.logo_url
            ? (agenda.logo_url.startsWith("http") ? agenda.logo_url : origin + agenda.logo_url)
            : origin + "/logo192.png";

          // Manifest inline como data URI para garantir que o Safari leia
          const manifest = JSON.stringify({
            short_name: agenda.name,
            name: agenda.name,
            icons: [
              { src: logoUrl, sizes: "192x192", type: "image/png", purpose: "any maskable" },
              { src: logoUrl, sizes: "512x512", type: "image/png", purpose: "any maskable" }
            ],
            start_url: origin + "/" + slug + "/login",
            scope: origin + "/",
            display: "standalone",
            theme_color: "#1a1a1a",
            background_color: "#111111"
          });
          const manifestDataUri = "data:application/manifest+json," + encodeURIComponent(manifest);

          // Substitui o link do manifest pelo data URI com dados da agenda
          html = html.replace(
            /<link rel="manifest"[^>]*>/,
            '<link rel="manifest" href="' + manifestDataUri + '">'
          );
          // Substitui o apple-touch-icon pelo logo da agenda
          html = html.replace(
            /<link rel="apple-touch-icon"[^>]*>/,
            '<link rel="apple-touch-icon" href="' + logoUrl + '">'
          );
          // Atualiza o titulo da pagina
          html = html.replace(
            /<title>[^<]*<\/title>/,
            "<title>" + agenda.name + "</title>"
          );

          return new Response(html, {
            headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
          });
        }
      }
    }

    return env.ASSETS.fetch(request);
  },
  async scheduled(_controller, env, ctx) { ctx.waitUntil(syncAll(env)); }
};
