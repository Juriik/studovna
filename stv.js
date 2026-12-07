// Študovňa – online časť appky: prezývka, fronta odpovedí (aj offline) a synchronizácia s botom.
// Trenažéry volajú STV.answer(kind, qid, ok) a STV.exam(kind, správne, spolu). Všetko ide najprv do fronty
// v telefóne; keď je internet a bot beží, fronta sa odošle a server spočíta body do rebríčka.
(function () {
  const LS = { profile: "app.profile", queue: "app.queue", api: "app.api", me: "app.me", board: "app.board" };
  const RAW = "https://raw.githubusercontent.com/Juriik/studovna/main/api.json";
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
  const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const listeners = [];
  let syncing = null, quiet = false;

  function emit() { listeners.forEach(f => { try { f(); } catch {} }); }

  // adresa bota: na github.io z api.json v repozitári (bot ho aktualizuje), inak tá istá stránka
  async function base() {
    if (!/github\.io$/.test(location.hostname)) return location.origin;
    const c = get(LS.api, null);
    if (c && Date.now() - c.at < 10 * 60e3) return c.url;
    try {
      const r = await fetch(RAW + "?t=" + Math.floor(Date.now() / 60e3), { cache: "no-store" });
      if (r.ok) { const j = await r.json(); if (j.api) { set(LS.api, { url: j.api.replace(/\/$/, ""), at: Date.now() }); return j.api.replace(/\/$/, ""); } }
    } catch {}
    return c ? c.url : null;
  }

  async function call(action, body, method) {
    const b = await base();
    if (!b) throw Object.assign(new Error("Server rebríčka je teraz nedostupný."), { offline: true });
    let r;
    try {
      r = method === "GET"
        ? await fetch(`${b}/api/app/${action}?` + new URLSearchParams(body), { cache: "no-store" })
        : await fetch(`${b}/api/app/${action}`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body) });
    } catch {
      localStorage.removeItem(LS.api);   // adresa bota sa mohla zmeniť
      throw Object.assign(new Error("Server rebríčka je teraz nedostupný."), { offline: true });
    }
    let j = {};
    try { j = await r.json(); } catch {}
    if (!r.ok) throw Object.assign(new Error(j.error || `Chyba ${r.status}`), { status: r.status });
    return j;
  }

  function stats() {
    const out = {};
    for (const k of ["ppl", "1k"]) {
      const v = Object.values(get(k + ".state", {}) || {});
      out[k] = { seen: v.filter(s => s && s.n > 0).length, sure: v.filter(s => s && s.b >= 3).length };
    }
    return out;
  }

  // pokrok v učení: ostáva v telefóne (funguje offline) a pri prihlásení sa zlučuje so serverom,
  // takže ten istý profil má na každom zariadení všetko
  const PKEYS = ["ppl.state", "1k.state", "ppl.settings", "ppl.history", "1k.drillLv"];
  const MERGE = { "ppl.state": 1, "1k.state": 1 };
  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return s.length + ":" + h; };
  function mergeState(a, b) {
    const out = Object.assign({}, a);
    for (const [id, r] of Object.entries(b || {})) if (r && (!out[id] || (r.l || 0) > (out[id].l || 0))) out[id] = r;
    return out;
  }
  async function syncProgress(token) {
    const sent = get("app.psync", {}), items = {};
    for (const k of PKEYS) {
      const raw = localStorage.getItem(k);
      if (raw == null || sent[k] === hash(raw)) continue;
      try { items[k] = { d: JSON.parse(raw), at: Date.now() }; } catch {}
    }
    const j = await call("progress", { token, items });
    let changed = false;
    for (const [k, v] of Object.entries(j.items || {})) {
      if (!PKEYS.includes(k)) continue;
      const cur = get(k, null);
      const nv = MERGE[k] ? mergeState(cur || {}, v.d) : (items[k] && items[k].at >= v.at ? cur : v.d);
      const raw = JSON.stringify(nv);
      if (raw !== localStorage.getItem(k)) { try { localStorage.setItem(k, raw); changed = true; } catch {} }
      sent[k] = hash(raw);
    }
    set("app.psync", sent);
    if (changed) dispatchEvent(new CustomEvent("stv-progress"));
  }

  function push(ev) {
    const q = get(LS.queue, []);
    q.push(Object.assign({ id: rid(), ts: Date.now() }, ev));
    set(LS.queue, q.slice(-5000));
    emit();
    clearTimeout(push.t);
    push.t = setTimeout(() => STV.sync().catch(() => {}), ev.t === "x" ? 300 : 8000);
  }

  const STV = {
    profile: () => get(LS.profile, null),
    me: () => get(LS.me, null),
    pending: () => get(LS.queue, []).length,
    onChange: f => listeners.push(f),

    answer(kind, qid, ok) { if (!quiet) push({ k: kind, t: "a", q: String(qid), ok: ok ? 1 : 0 }); },
    // test: odpovede v teste sa rátajú cez exam (nie jednotlivo), preto quiet počas vyhodnotenia
    examStart() { quiet = true; },
    exam(kind, correct, total) { quiet = false; push({ k: kind, t: "x", c: correct, n: total }); },

    // prezývka sa uloží hneď; registrácia na serveri prebehne, keď bude internet
    setNick(nick) {
      const p = get(LS.profile, null) || {};
      if (!p.token) p.nick = nick; else if (p.nick !== nick) p.rename = nick;
      p.skipped = false; p.error = null;
      set(LS.profile, p); emit();
      return STV.sync();
    },
    skip() { const p = get(LS.profile, null) || {}; p.skipped = true; set(LS.profile, p); emit(); },

    async sync() {
      if (syncing) return syncing;
      syncing = (async () => {
        const p = get(LS.profile, null);
        if (!p || !p.nick) return;
        if (!navigator.onLine) throw Object.assign(new Error("offline"), { offline: true });
        try {
          if (!p.token) {
            const j = await call("join", { nick: p.nick });
            Object.assign(p, { token: j.token, nick: j.nick, error: null }); set(LS.profile, p);
          } else if (p.rename) {
            const j = await call("rename", { token: p.token, nick: p.rename });
            p.nick = j.nick; delete p.rename; p.error = null; set(LS.profile, p);
          }
          let q = get(LS.queue, []);
          do {
            const batch = q.slice(0, 500);
            const j = await call("sync", { token: p.token, events: batch, stats: stats() });
            const done = new Set(j.accepted);
            q = get(LS.queue, []).filter(e => !done.has(e.id));
            set(LS.queue, q);
            set(LS.me, Object.assign(j.me, { at: Date.now() }));
            if (!batch.some(e => done.has(e.id))) break;
          } while (q.length);
          try { await syncProgress(p.token); } catch (e) { if (e.status === 401) throw e; }
          p.error = null; p.synced = Date.now(); set(LS.profile, p);
        } catch (e) {
          if (e.status === 401) { delete p.token; }   // profil zmizol zo servera: prihlási sa nanovo
          if (e.status === 409 || (e.status === 400 && !p.token)) p.error = e.message;
          if (e.status === 409 && p.rename) { delete p.rename; }
          set(LS.profile, p);
          throw e;
        } finally { emit(); }
      })();
      try { return await syncing; } finally { syncing = null; }
    },

    async board(period, kind) {
      const p = get(LS.profile, null) || {};
      const key = LS.board + "." + period + "." + kind;
      try {
        const j = await call("board", { period, kind, token: p.token || "" }, "GET");
        set(key, Object.assign(j, { at: Date.now() }));
        return j;
      } catch (e) {
        const c = get(key, null);
        if (c) return Object.assign(c, { cached: true });
        throw e;
      }
    },

    // ďalšie zariadenie: kód z /appka, profil sa nájde podľa prepojeného Discordu
    async login(code) {
      const j = await call("login", { code });
      set(LS.profile, { nick: j.nick, token: j.token, skipped: false, error: null });
      set("app.psync", {});
      set(LS.me, null); emit();
      STV.sync().catch(() => {});
      return j;
    },

    async link(code) {
      const p = get(LS.profile, null) || {};
      if (!p.token) await STV.sync();
      const j = await call("link", { token: get(LS.profile, {}).token, code });
      const me = get(LS.me, {}) || {}; Object.assign(me, j); set(LS.me, me); emit();
      return j;
    },
  };
  window.STV = STV;

  addEventListener("online", () => STV.sync().catch(() => {}));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") STV.sync().catch(() => {}); });
  setInterval(() => { if (document.visibilityState === "visible" && STV.pending()) STV.sync().catch(() => {}); }, 60e3);
  setTimeout(() => STV.sync().catch(() => {}), 1500);
})();
