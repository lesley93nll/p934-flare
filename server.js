"use strict";
// p934-flare (server): a living player who finds a dead body presses G next to it and a red flare goes up
// above the body for 5 minutes, so help can find it. Standalone: only the built-in ArcaneMP API
// (PlayerManager, Fx, Light, TextLabel, Character, Chat, Events) and one JSON file in data/. No database,
// no HMP Foundations, no other resource.
//
// Rules (all checked here, never trusted from the client):
// - only next to a real dead body, never yourself, never while dead (a test dummy only with testMode)
// - 1 flare per body, 1 active flare per player, a cooldown, and at most maxFlares on the whole server
// - outdoors only: the configured map, and not in indoorRegions
// - the flare goes away after durationSec, when the dead player is back up, or when the dead player or
//   the player who fired it goes offline
// - nothing is saved: a restart of the resource or the server removes every flare
// The bright part of the flare (core, trail, embers) is drawn by each player's own game: see client.js.
(() => {
  const fs = require("node:fs");
  const path = require("node:path");

  const RES = "p934-flare";
  const DATA_DIR = path.resolve("data");
  const FILE = path.join(DATA_DIR, "p934-flare.json");
  const TICK_MS = 500;
  const CLIENT_V = 3; // the client.js version this server expects
  const REVIVE_GRACE_MS = 5000;   // after a death, ignore isDead() false for this long (it lags the event)
  const ALIVE_CONFIRM_MS = 3000;  // then isDead() false this long = back up (a missed revive event)
  const RESPAWN_JUMP_CM = 1000;   // a dead player who suddenly moves this far has respawned elsewhere

  const log = (...a) => console.info(...a);
  const warn = (...a) => console.warn(...a);
  const quiet = (fn, fallback) => { try { return fn(); } catch (_) { return fallback; } };

  // ------------------------------------------------------------------ settings
  const DEFAULTS = {
    key: "g",
    fireRangeCm: 300,
    rangeToleranceCm: 200,
    durationSec: 300,
    heightCm: 6000,
    cooldownSec: 20,
    maxFlares: 6,
    // no flares indoors: the game's region names. "x*" matches every region starting with x (case ignored).
    // outdoorRegions wins, for an open courtyard inside an indoor area. Check a spot in game with /flare where.
    indoorRegions: ["Hogwarts", "HOG_*", "HM_*"],
    outdoorRegions: [],                // flares in the sky at once on the whole server (a safety cap)
    bodyStreamCm: 5000,
    areaId: "Overland",
    flightMs: 1800,              // the flare rises from the wand to its spot in this time
    fadeMs: 1500,                // fades out over the last part of its life
    viewCm: 200000,              // players this close see the glowing core and embers (drawn by their own game)
    embers: 24,                  // falling sparks around the core, 0 = none
    coreRadiusCm: 9,
    swayCm: 70,                  // how far the hanging flare sways (drawn by each player's game)
    dropCm: 250,                 // how far it sinks over its life (keep small: the native fire stays put)
    smokeSec: 0.7,               // launch streak: how far (in seconds) its bottom end follows the flare up (0 = none)
    sputterSec: 30,              // the last seconds it dims and sputters, so help knows it is about to go out             // the glowing core: kept tiny and very bright, the game's bloom makes the glow
    fx: {
      core: { path: "/Game/VFX/Niagara/AncientMagic/Fire/VFX_NS_AncMag_Fire_Brazier_Med_PortalRed.VFX_NS_AncMag_Fire_Brazier_Med_PortalRed", scale: 4.5 },
      burst: { path: "/Game/VFX/Niagara/CinematicFX/CIN_HCP_01_01_ENDOFYEAR_HouseCeleb/VFX_NS_CIN_EOY_Fireworks_Standard_Red.VFX_NS_CIN_EOY_Fireworks_Standard_Red", scale: 1 },
      smoke: { path: "/Game/VFX/Niagara/AmbientFX/Outdoor/VFX_NS_ChimneySmoke.VFX_NS_ChimneySmoke", scale: 1.5 },
    },
    light: { color: "#FF1425", intensity: 60000, radius: 14000, volumetric: 2 },
    sounds: { launch: "BP_Firework_Launch", burst: "BP_Firework_Explode" },
    flashFx: "/Game/VFX/Particles/Magic/Lumos/P_Lumos_Muzzle.P_Lumos_Muzzle",
    castClip: "/Game/Animation/Human/Hu_BM_Spell_Episky_anm.Hu_BM_Spell_Episky_anm",
    castAbility: "",
    testMode: false,             // true only on a test server: allows /flare dummy (a fake body to fire at)
    dummyCharacterId: "NoreenBlainey",
    dummyPose: "/Game/Animation/Human/Hu_Rct_Knockdown_Fwd_SplatHold_anm.Hu_Rct_Knockdown_Fwd_SplatHold_anm",
    dummyMinutes: 10,
    hintText: "Fire flare",
    incantation: "Periculum!",   // shown above the caster's head when they fire, "" = none
    incantationSec: 2.5,
    incantationCm: 3000,         // players this close see it (30 m)
  };

  function loadSettings() {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(FILE, "utf8").replace(/^﻿/, "")); }
    catch (e) { if (e && e.code !== "ENOENT") warn(`could not read p934-flare.json, using defaults: ${e.message}`); }
    const s = JSON.parse(JSON.stringify(DEFAULTS));
    if (raw && typeof raw === "object") {
      for (const k of Object.keys(DEFAULTS)) {
        if (!(k in raw)) continue;
        if (Array.isArray(DEFAULTS[k]) ? Array.isArray(raw[k]) : typeof raw[k] === typeof DEFAULTS[k] && !Array.isArray(raw[k])) s[k] = raw[k];
      }
    }
    for (const k of Object.keys(s.fx)) { const f = s.fx[k]; if (!f || typeof f.path !== "string" || !f.path.startsWith("/")) delete s.fx[k]; }
    s.flightMs = Math.max(200, Math.min(10000, Number(s.flightMs) || DEFAULTS.flightMs));
    s.durationSec = Math.max(10, Math.min(3600, Number(s.durationSec) || DEFAULTS.durationSec));
    s.viewCm = Math.max(5000, Math.min(1000000, Number(s.viewCm) || DEFAULTS.viewCm));
    s.maxFlares = Math.max(1, Math.min(50, Math.round(Number(s.maxFlares) || DEFAULTS.maxFlares)));
    s.embers = Math.max(0, Math.min(64, Math.round(Number(s.embers) || 0)));
    if (!raw) {
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify(s, null, 2)); // Node writes no BOM
      } catch (e) { warn(`could not write data/p934-flare.json: ${e.message}`); }
    }
    return s;
  }

  const S = loadSettings();

  // ------------------------------------------------------------------ state (memory only)
  const bodies = new Map();       // key -> { key, kind, playerId?, dummy?, name, x, y, z, map, since, aliveSince }
  const flares = new Map();       // bodyKey -> { bodyKey, key, firerId, name, map, origin, peak, started, expiresAt, fxKeys, lightKey, viewers, timer }
  let flareSeq = 0;
  const labels = new Map();       // firer id -> { label, timer }: the spoken incantation, a few seconds only
  const lastFire = new Map();     // firer id -> timestamp of their last flare
  const sent = new Map();         // player id -> last bodies payload sent
  const setupPlayers = new Set(); // player ids allowed to use /flare (granted from the console only)
  const dummies = new Map();      // n -> { n, charKey, expiresAt }
  let dummySeq = 0;
  const transient = new Set();    // flash fx keys still alive (destroyed on stop)
  const respawning = new Set();   // player ids whose body was dropped because they respawned; ignored until alive
  let warnedAutoRespawn = false;

  const nameOf = (p) => quiet(() => String(p.nickname || `#${p.id}`), "?");
  const posOf = (p) => { const v = quiet(() => p.position, null); return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) ? v : null; };
  const regionOf = (p) => { const l = quiet(() => p.location(), null); return l && typeof l.regionId === "string" ? l.regionId : ""; };
  const matchRegion = (region, list) => {
    const r = String(region || "").toLowerCase();
    return Array.isArray(list) && list.some((pat) => {
      const p = String(pat || "").toLowerCase();
      return p && (p.endsWith("*") ? r.startsWith(p.slice(0, -1)) : r === p);
    });
  };
  // unknown region (the game has not reported one yet) counts as outdoors
  const indoors = (region) => !!region && matchRegion(region, S.indoorRegions) && !matchRegion(region, S.outdoorRegions);
  const mapOf = (p) => { const l = quiet(() => p.location(), null); return l ? l.areaId || "" : null; };
  const isDeadNow = (p) => quiet(() => (typeof p.isDead === "function" ? p.isDead() : !!p.isDead), false) === true;
  const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const playerKey = (id) => `p:${id}`;

  // ------------------------------------------------------------------ bodies
  function markDead(p) {
    const id = quiet(() => p.id, null);
    if (id == null) return;
    const key = playerKey(id);
    const pos = posOf(p);
    if (!pos) return; // no position yet: the tick adds the body once there is one (never at world origin)
    const b = bodies.get(key);
    if (b) { b.since = Date.now(); b.aliveSince = 0; return; }
    bodies.set(key, { key, kind: "player", playerId: id, name: nameOf(p), x: pos.x, y: pos.y, z: pos.z, map: mapOf(p), region: regionOf(p), since: Date.now(), aliveSince: 0 });
  }

  function removeBody(key, reason) {
    if (!bodies.delete(key)) return;
    if (flares.has(key)) removeFlare(key, reason);
  }

  // ------------------------------------------------------------------ flares
  // The flare rises from the firer's wand to heightCm above the body (flightMs), bursts into red fireworks
  // and then hangs there with red fire, smoke and a red light until it burns out. The bright core, its trail
  // and the falling embers are drawn by every nearby player's own game (client.js), which is what keeps the
  // colour visible from far away; the server only places the native effects and tells clients what to draw.
  // put an effect or light in the firer's world and map, as the engine expects for streamed objects
  function inWorld(h, f) { if (h && typeof h.setVirtualWorld === "function") quiet(() => h.setVirtualWorld(f.world, f.map)); return h; }

  function spawnFlare(body, firer) {
    const now = Date.now();
    const fp = posOf(firer) || body;
    const origin = { x: fp.x, y: fp.y, z: fp.z + 100 };
    const peak = { x: body.x, y: body.y, z: body.z + S.heightCm };
    const f = {
      bodyKey: body.key, key: `${RES}:f${++flareSeq}`, firerId: firer.id, name: body.name, map: body.map,
      world: Number(quiet(() => firer.virtualWorld, 0)) || 0, origin, peak, started: now, expiresAt: now + S.flightMs + S.durationSec * 1000,
      fxKeys: [], lightKey: `${RES}:f${flareSeq}:light`, viewers: new Map(), timer: null,
    };
    flares.set(body.key, f);
    const holdSec = (f.expiresAt - now - S.flightMs) / 1000;
    try {
      const lamp = Light.create(f.lightKey, "point", { x: peak.x, y: peak.y, z: peak.z, color: S.light.color, intensity: S.light.intensity, radius: S.light.radius, volumetric: S.light.volumetric, shadows: false, specular: 0.1, priority: "always", drawDistance: 0, ttl: (f.expiresAt - now) / 1000, streamRange: 100000 });
      f.lamp = inWorld(lamp || quiet(() => Light.get(f.lightKey), null), f);
    } catch (e) { warn(`flare light failed: ${e.message}`); }
    f.timer = setTimeout(() => {
      f.timer = null;
      if (flares.get(body.key) !== f) return;
      const place = (name, conf, ttl, at = peak) => {
        if (!conf) return;
        const key = `${f.key}:${name}`;
        try { inWorld(Fx.create(key, conf.path, { x: at.x, y: at.y, z: at.z, scale: Number(conf.scale) || 1, ttl, streamRange: 200000, drawDistance: 0 }), f); f.fxKeys.push(key); }
        catch (e) { warn(`flare ${name} failed: ${e.message}`); }
      };
      place("burst", S.fx.burst, 5.5);
      place("core", S.fx.core, holdSec);
      place("smoke", S.fx.smoke, holdSec, { x: peak.x, y: peak.y, z: peak.z + 100 });
      sparks(f);
    }, S.flightMs);

    // the cast, played by the server so every player around sees it, plus a flash at the wand
    if (S.castClip) quiet(() => firer.playClip(S.castClip, { loop: false, hold: false }));
    if (S.flashFx) {
      const fk = `${RES}:flash:${firer.id}`;
      try { Fx.create(fk, S.flashFx, { x: origin.x, y: origin.y, z: origin.z + 80, ttl: 2, streamRange: 50000 }); transient.add(fk); }
      catch (e) { warn(`flash failed: ${e.message}`); }
    }
    quiet(() => firer.emit(`${RES}:cast`, "{}"));
    speak(firer, origin);
    showViewers(f);
    log(`flare up over ${body.name} by ${nameOf(firer)}${body.region ? ` (${body.region})` : ""}`);
  }

  // optional (off by default): a fresh burst of native fire sparks every few seconds. Off because every burst is
  // a new effect, and so a line in the engine's fx log; the embers drawn by the clients cost the server nothing.
  // Two keys take turns so a burst can finish without piling up.
  function sparks(f) {
    const conf = S.fx.sparks;
    if (!conf || flares.get(f.bodyKey) !== f) return;
    const every = Math.max(1, Number(conf.everySec) || 2.2) * 1000;
    const left = f.expiresAt - Date.now();
    if (left <= 0) return;
    const key = `${f.key}:sparks:${(f.sparkN = (f.sparkN || 0) + 1) % 2}`;
    quiet(() => inWorld(Fx.create(key, conf.path, { x: f.peak.x, y: f.peak.y, z: f.peak.z, scale: Number(conf.scale) || 1, ttl: Math.min(every / 1000 + 1, left / 1000), streamRange: 200000, drawDistance: 0 }), f));
    if (!f.fxKeys.includes(key)) f.fxKeys.push(key);
    if (left > every) f.timer = setTimeout(() => sparks(f), every);
  }

  // the caster "calls out" the spell: a short text above their head for the players around them
  function speak(firer, at) {
    if (!S.incantation) return;
    const id = quiet(() => firer.id, null);
    const old = labels.get(id);
    if (old) { clearTimeout(old.timer); quiet(() => old.label.destroy()); }
    let label = null;
    try {
      label = TextLabel.create(at.x, at.y, at.z + 40, String(S.incantation).slice(0, 64), {
        color: "#FFD9C2", fontSize: 26, sizeMode: "screen", outline: { color: "#5A0000", width: 2 }, anchor: "bottom",
        drawDistance: Math.max(100, Number(S.incantationCm) || 3000), virtualWorld: Number(quiet(() => firer.virtualWorld, 0)) || 0,
      });
    } catch (e) { warn(`incantation label failed: ${e.message}`); return; }
    if (!label) return;
    // ride the caster's head if this server supports it; otherwise it stays where they stood (they are casting)
    quiet(() => label.attachTo(firer, { x: 0, y: 0, z: 40 }, "head"));
    const timer = setTimeout(() => { labels.delete(id); quiet(() => label.destroy()); }, Math.max(0.5, Number(S.incantationSec) || 2.5) * 1000);
    labels.set(id, { label, timer });
  }

  // the light dims with the flare over its last sputterSec (one small update a second, only then)
  function dimLight(f, now) {
    const left = f.expiresAt - now, span = Number(S.sputterSec) * 1000;
    if (!f.lamp || !(span > 0) || left > span) return;
    const k = Math.max(0.25, left / span);
    if (f.dim !== undefined && Math.abs(f.dim - k) < 0.04) return;
    f.dim = k;
    quiet(() => { f.lamp.intensity = S.light.intensity * k; });
  }

  function showPayload(f) {
    return JSON.stringify({
      key: f.key, origin: f.origin, peak: f.peak, elapsedMs: Math.max(0, Date.now() - f.started),
      flightMs: S.flightMs, totalMs: f.expiresAt - f.started, fadeMs: S.fadeMs, embers: S.embers,
      coreRadiusCm: S.coreRadiusCm, swayCm: S.swayCm, dropCm: S.dropCm, smokeSec: S.smokeSec, sputterSec: S.sputterSec, sounds: S.sounds,
    });
  }

  // who draws this flare: players on the same map within viewCm of it
  function showViewers(f) {
    const players = quiet(() => PlayerManager.getAll(), []) || [];
    const here = new Set();
    for (const p of players) {
      const id = quiet(() => p.id, null);
      if (id == null) continue;
      const pos = posOf(p);
      const sees = pos && mapOf(p) === f.map && dist3(pos, f.peak) <= S.viewCm;
      if (!sees) continue;
      here.add(id);
      if (!f.viewers.has(id)) { f.viewers.set(id, p); quiet(() => p.emit(`${RES}:show`, showPayload(f))); }
    }
    for (const [id, p] of [...f.viewers]) if (!here.has(id)) { f.viewers.delete(id); quiet(() => p.emit(`${RES}:hide`, JSON.stringify({ key: f.key }))); }
  }

  function removeFlare(bodyKey, reason) {
    const f = flares.get(bodyKey);
    if (!f) return;
    flares.delete(bodyKey);
    if (f.timer) clearTimeout(f.timer);
    for (const k of f.fxKeys) quiet(() => Fx.destroy(k));
    quiet(() => Light.destroy(f.lightKey));
    const hide = JSON.stringify({ key: f.key });
    for (const p of f.viewers.values()) quiet(() => p.emit(`${RES}:hide`, hide));
    f.viewers.clear();
    log(`flare over ${f.name} removed (${reason})`);
  }

  function rejectFire(firer, why) {
    // quiet by design: a modified client cannot fill the log; the real client only asks next to a body
    if (why && firer) quiet(() => Chat.sendToPlayer(firer, why, { author: "Flare" }));
    return false;
  }

  function onFire(firer, raw) {
    if (!firer) return false;
    let d = null;
    try { d = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (_) { return false; }
    if (!d || typeof d !== "object" || typeof d.key !== "string") return false;
    const id = quiet(() => firer.id, null);
    if (id == null) return false;
    if (isDeadNow(firer) || bodies.has(playerKey(id))) return false;
    const body = bodies.get(d.key);
    if (!body || body.playerId === id) return false;
    if (S.areaId && body.map !== S.areaId) return rejectFire(firer, "A flare cannot be fired here.");
    if (indoors(body.region) || indoors(regionOf(firer))) return rejectFire(firer, "A flare cannot be fired indoors.");
    if (S.areaId && mapOf(firer) !== S.areaId) return false;
    const fp = posOf(firer);
    if (!fp || dist3(fp, body) > S.fireRangeCm + S.rangeToleranceCm) return false;
    if (flares.has(body.key)) return rejectFire(firer, "A flare is already burning above this person.");
    for (const f of flares.values()) if (f.firerId === id) return rejectFire(firer, "Your flare is still burning.");
    if (Date.now() - (lastFire.get(id) || -Infinity) < S.cooldownSec * 1000) return rejectFire(firer, "Your wand needs a moment before another flare.");
    if (flares.size >= S.maxFlares) {
      const free = Math.min(...[...flares.values()].map((f) => f.expiresAt)) - Date.now();
      const wait = Math.max(1, Math.ceil(free / 1000));
      const when = wait >= 90 ? `about ${Math.round(wait / 60)} minutes` : `${wait} seconds`;
      return rejectFire(firer, `Too many flares in the sky right now. Try again in ${when}.`);
    }
    lastFire.set(id, Date.now());
    spawnFlare(body, firer);
    syncAll(true);
    return true;
  }

  // ------------------------------------------------------------------ bodies to the clients
  function listFor(p) {
    const pos = posOf(p);
    const map = mapOf(p);
    const id = quiet(() => p.id, null);
    if (!pos) return [];
    const out = [];
    for (const b of bodies.values()) {
      if (b.playerId === id || b.map !== map || indoors(b.region)) continue; // indoors: no hint at all
      if (dist3(pos, b) > S.bodyStreamCm) continue;
      out.push({ key: b.key, x: Math.round(b.x), y: Math.round(b.y), z: Math.round(b.z), flared: flares.has(b.key) });
    }
    return out;
  }

  function sync(p, force) {
    const id = quiet(() => p.id, null);
    if (id == null) return;
    const payload = JSON.stringify(listFor(p));
    if (!force && sent.get(id) === payload) return;
    sent.set(id, payload);
    quiet(() => p.emit(`${RES}:bodies`, payload));
  }

  function syncAll(force) { for (const p of quiet(() => PlayerManager.getAll(), []) || []) sync(p, force); }

  function sendConfig(p) {
    quiet(() => p.emit(`${RES}:config`, JSON.stringify({ key: S.key, fireRangeCm: S.fireRangeCm, hintText: S.hintText, castAbility: S.castAbility })));
  }

  // ------------------------------------------------------------------ tick
  let tickN = 0;
  function tick() {
    const now = Date.now();
    tickN++;
    const online = new Set();
    for (const p of quiet(() => PlayerManager.getAll(), []) || []) {
      const id = quiet(() => p.id, null);
      if (id == null) continue;
      online.add(id);
      const key = playerKey(id);
      const dead = isDeadNow(p);
      const b = bodies.get(key);
      if (dead) {
        if (respawning.has(id)) continue;
        if (!b) { markDead(p); continue; }
        const pos = posOf(p);
        if (pos && dist3(pos, b) > RESPAWN_JUMP_CM) { respawning.add(id); removeBody(key, "respawned"); continue; }
        if (pos) { b.x = pos.x; b.y = pos.y; b.z = pos.z; }
        b.map = mapOf(p); b.region = regionOf(p) || b.region; b.aliveSince = 0;
      } else {
        respawning.delete(id); // alive again: a later death counts normally
        if (!b) continue;
        if (!b.aliveSince) b.aliveSince = now;
        if (now - b.since >= REVIVE_GRACE_MS && now - b.aliveSince >= ALIVE_CONFIRM_MS) removeBody(key, "back up");
      }
    }
    for (const b of [...bodies.values()]) if (b.kind === "player" && !online.has(b.playerId)) removeBody(b.key, "offline");
    for (const f of [...flares.values()]) {
      if (now >= f.expiresAt) removeFlare(f.bodyKey, "burnt out");
      else if (!online.has(f.firerId)) removeFlare(f.bodyKey, "firer offline");
      else if (tickN % 2 === 0) { showViewers(f); dimLight(f, now); } // once a second is plenty
    }
    for (const dm of [...dummies.values()]) if (now >= dm.expiresAt) removeDummy(dm.n);
    syncAll(false);
  }

  // ------------------------------------------------------------------ dummy
  function spawnDummy(player) {
    const pos = posOf(player);
    if (!pos) return "No position available.";
    const yawDeg = Number(quiet(() => player.location().yaw, 0)) || 0;
    const yaw = (yawDeg * Math.PI) / 180;
    const at = { x: pos.x + Math.cos(yaw) * 200, y: pos.y + Math.sin(yaw) * 200, z: pos.z };
    const n = ++dummySeq;
    const charKey = `${RES}:dummy:${n}`;
    let c;
    try {
      c = Character.create(charKey, S.dummyCharacterId, { x: at.x, y: at.y, z: at.z, yaw: yawDeg + 180, label: "Test dummy" });
    } catch (e) { return `Dummy failed: ${e.message}`; }
    c = c || quiet(() => Character.get(charKey), null);
    if (c && S.dummyPose) quiet(() => c.playClip(S.dummyPose, { loop: false, hold: true }));
    dummies.set(n, { n, charKey, expiresAt: Date.now() + S.dummyMinutes * 60000 });
    const key = `d:${n}`;
    bodies.set(key, { key, kind: "dummy", dummy: n, name: `test dummy ${n}`, x: at.x, y: at.y, z: at.z, map: mapOf(player), region: regionOf(player), since: Date.now(), aliveSince: 0 });
    syncAll(true);
    return `Test dummy ${n} placed (gone in ${S.dummyMinutes} min). Walk up to it and press ${S.key.toUpperCase()}.`;
  }

  function removeDummy(n) {
    const dm = dummies.get(n);
    if (!dm) return;
    dummies.delete(n);
    quiet(() => Character.destroy(dm.charKey));
    removeBody(`d:${n}`, "dummy removed");
  }

  // ------------------------------------------------------------------ commands
  function status() {
    const now = Date.now();
    const lines = [`flares: ${flares.size} burning, bodies: ${bodies.size}, dummies: ${dummies.size}`];
    for (const f of flares.values()) lines.push(`  flare over ${f.name}: ${Math.max(0, Math.ceil((f.expiresAt - now) / 60000))} min left`);
    for (const b of bodies.values()) lines.push(`  body ${b.name} (${b.key}) at x ${Math.round(b.x)} y ${Math.round(b.y)}`);
    return lines;
  }

  const HELP = "commands: status | where | dummy | dummy remove | clear";

  function command(args, player) {
    const sub = String(args[0] || "help").toLowerCase();
    switch (sub) {
      case "status": return status();
      case "where": {
        if (!player) return "In game only.";
        const region = regionOf(player), map = mapOf(player);
        const ok = (!S.areaId || map === S.areaId) && !indoors(region);
        return `map ${map || "?"}, region ${region || "(not reported yet)"}: ${ok ? "flares allowed here" : indoors(region) ? "indoors, no flares" : "no flares on this map"}`;
      }
      case "dummy": {
        if (S.testMode !== true) return "The test dummy is off. Set \"testMode\": true in data/p934-flare.json on a test server only.";
        if (String(args[1] || "").toLowerCase() === "remove") { const n = dummies.size; for (const k of [...dummies.keys()]) removeDummy(k); return `${n} dummies removed.`; }
        const target = player || quiet(() => PlayerManager.getById(Number(args[1])), null);
        return target ? spawnDummy(target) : "Usage: flare dummy <player id>";
      }
      case "clear": { const n = flares.size; for (const k of [...flares.keys()]) removeFlare(k, "cleared"); syncAll(true); return `${n} flares removed.`; }
      default: return [...status(), HELP, ...(player ? [] : ["console only: flare setup <player id> | flare players"])];
    }
  }

  const reply = (lines, player) => {
    for (const line of [].concat(lines)) {
      if (player) quiet(() => Chat.sendToPlayer(player, line, { author: "flare" }));
      else log(line);
    }
  };

  Events.on("consoleCommand", (cmd, args) => {
    if (String(cmd).toLowerCase() !== "flare") return;
    args = (args || []).map(String);
    const sub = String(args[0] || "").toLowerCase();
    if (sub === "setup") {
      const p = quiet(() => PlayerManager.getById(Number(args[1])), null);
      if (!p) return reply("Usage: flare setup <player id>  (ids: flare players)");
      setupPlayers.add(p.id);
      reply(`${nameOf(p)} may use /flare until they disconnect.`);
      return reply("You may now use /flare (test dummy). Type /flare for the commands.", p);
    }
    if (sub === "players") {
      const all = quiet(() => PlayerManager.getAll(), []) || [];
      return reply(all.length ? all.map((p) => `${p.id}: ${nameOf(p)}`) : "nobody online");
    }
    reply(command(args, null));
  });

  Events.on("chatCommand", (player, message, cmd, args) => {
    if (String(cmd).toLowerCase() !== "flare" || !player || !setupPlayers.has(player.id)) return;
    reply(command((args || []).map(String), player), player);
  });

  // ------------------------------------------------------------------ events
  Events.on("playerDied", (p) => {
    if (!p) return;
    respawning.delete(quiet(() => p.id, null));
    if (!warnedAutoRespawn && quiet(() => p.getAutoRespawn(), false) === true) {
      warnedAutoRespawn = true;
      warn("auto-respawn is on: dead players respawn after a few seconds, so their flare disappears with them. Turn mod.autoRespawn off (or hold deaths with another resource) for 5-minute flares.");
    }
    markDead(p);
    syncAll(false);
  });
  Events.on("playerDownedEnded", (p) => { const id = quiet(() => p.id, null); if (id != null) removeBody(playerKey(id), "back up"); syncAll(false); });
  Events.on("playerDisconnected", (p) => {
    const id = quiet(() => p.id, null);
    if (id == null) return;
    removeBody(playerKey(id), "offline");
    for (const f of [...flares.values()]) { if (f.firerId === id) removeFlare(f.bodyKey, "firer offline"); else f.viewers.delete(id); }
    setupPlayers.delete(id);
    versionSeen.delete(id);
    drawnSeen.delete(id);
    respawning.delete(id);
    sent.delete(id);
  });

  // ready comes at start and after every map load (which wipes what the client drew): draw again
  const versionSeen = new Map();
  Events.onClient(`${RES}:ready`, (p, raw) => {
    const d = readClient(raw);
    const v = d && Number.isInteger(d.v) ? d.v : 0, pid = quiet(() => p.id, null);
    // only a problem is logged, once per player: an outdated client or one without Shapes cannot draw the glow
    if ((v !== CLIENT_V || (d && d.shapes === false)) && !versionSeen.has(pid)) { versionSeen.set(pid, v); warn(`${nameOf(p)} runs client v${v}${d && d.shapes === false ? " without Shapes" : ""}: they will not see the flare glow`); }
    sendConfig(p);
    sync(p, true);
    const id = quiet(() => p.id, null);
    for (const f of flares.values()) { f.viewers.delete(id); showViewers(f); }
  });
  const readClient = (raw) => { if (raw && typeof raw === "object") return raw; try { return JSON.parse(String(raw)); } catch (_) { return null; } };
  const drawnSeen = new Set();
  Events.onClient(`${RES}:drawn`, (p, raw) => {
    const d = readClient(raw);
    const id = quiet(() => p.id, null), k = `${id}|${d && d.key}`;
    // the client only reports when it could not draw the flare; logged once per player
    if (!d || typeof d.key !== "string" || drawnSeen.has(id) || drawnSeen.size > 500) return;
    drawnSeen.add(id);
    warn(`${nameOf(p)} could not draw the flare glow (${Number(d.shapes) || 0} shapes${d.err ? ", " + String(d.err).slice(0, 120) : ""})`);
  });
  Events.onClient(`${RES}:fire`, (p, raw) => { try { onFire(p, raw); } catch (e) { warn(`fire request failed: ${e.message}`); } });

  // ------------------------------------------------------------------ start and stop
  const tickTimer = setInterval(tick, TICK_MS);
  tick();

  Events.on("resourceStop", (name) => {
    if (name && name !== RES) return;
    clearInterval(tickTimer);
    for (const k of [...flares.keys()]) removeFlare(k, "resource stopped");
    for (const k of [...dummies.keys()]) removeDummy(k);
    for (const k of transient) quiet(() => Fx.destroy(k));
    for (const l of labels.values()) { clearTimeout(l.timer); quiet(() => l.label.destroy()); }
    labels.clear();
    transient.clear();
  });

  log("flare ready");
})();
