"use strict";
// p934-flare (client): shows "[G] Fire flare" next to a dead body and asks the server to fire the flare
// when G is pressed. The server checks everything and places the flare. This file shows the hint, listens
// to the key, and draws the bright part of every flare the server shows to this player: a glowing core
// (HDR colour, so it blooms) that flickers and sways, its trail and streak while rising, and falling
// embers. Drawn locally with Shapes, which
// is what keeps the red visible from far away. Built-in API only (Key, Web, Shapes, Audio, LocalPlayer).
(() => {
  const RES = "p934-flare";
  const VIEW_URL = `fw://resources/${RES}/hint.html`;
  const CHECK_MS = 100;
  const PRESS_GAP_MS = 1000;

  const quiet = (fn, fallback) => { try { return fn(); } catch (_) { return fallback; } };
  const parse = (raw) => { if (typeof raw !== "string") return raw || null; try { return JSON.parse(raw); } catch (_) { return null; } };

  const cfg = { key: "g", fireRangeCm: 300, hintText: "Fire flare", castAbility: "" };
  let bodies = [];
  let timer = null;
  let view = -1, viewReady = false, pendingHint = null;
  let hintShown = false;
  let boundKey = null;
  let lastPress = 0;
  let stopped = false;
  const CLIENT_V = 3; // reported to the server log on ready, to confirm which client version a player runs

  // ------------------------------------------------------------------ hint view
  function ensureView() {
    if (view >= 0 || stopped) return;
    view = quiet(() => Web.createView(VIEW_URL, { visible: true, focus: false, zIndex: 120 }), -1);
    if (view < 0) return;
    viewReady = false;
    quiet(() => Web.on(view, "ready", () => {
      viewReady = true;
      if (pendingHint) { quiet(() => Web.emit(view, "hint", pendingHint)); pendingHint = null; }
    }));
  }

  function setHint(show) {
    if (show === hintShown) return;
    hintShown = show;
    const d = { show, key: cfg.key, text: cfg.hintText }; // hint.html shows the key in capitals
    if (show) ensureView();
    if (view < 0) return;
    if (viewReady) quiet(() => Web.emit(view, "hint", d));
    else pendingHint = d;
  }

  // ------------------------------------------------------------------ nearest body
  function target() {
    if (!bodies.length) return null;
    const pos = quiet(() => LocalPlayer.getPosition(), null);
    if (!pos || !Number.isFinite(pos.x)) return null;
    let best = null, bestD = Infinity;
    for (const b of bodies) {
      if (b.flared) continue;
      const d = Math.hypot(b.x - pos.x, b.y - pos.y, b.z - pos.z);
      if (d <= cfg.fireRangeCm && d < bestD) { best = b; bestD = d; }
    }
    return best;
  }

  function check() {
    timer = null;
    if (stopped) return;
    setHint(!!target());
    if (bodies.length) timer = setTimeout(check, CHECK_MS);
  }

  function schedule() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (bodies.length && !stopped) timer = setTimeout(check, CHECK_MS);
    else setHint(false);
  }

  // ------------------------------------------------------------------ key
  function onKey(_key, state) {
    if (state !== "down" || stopped) return;
    const now = Date.now();
    if (now - lastPress < PRESS_GAP_MS) return;
    const t = target();
    if (!t) return;
    lastPress = now;
    quiet(() => Events.emitServer(`${RES}:fire`, JSON.stringify({ key: t.key })));
  }

  function bind(key) {
    if (boundKey === key) return;
    if (boundKey) quiet(() => Key.unbind(boundKey, "both", onKey));
    boundKey = null;
    if (quiet(() => { Key.bind(key, "both", onKey); return true; }, false)) boundKey = key;
  }

  // ------------------------------------------------------------------ flare renderer
  const flares = new Map(); // key -> { key, origin, peak, started, flightMs, totalMs, fadeMs, embers, core, far, seed, shapes, timers, sounds }
  const MAX_FLARES = 16;

  const finite = (p) => p && [p.x, p.y, p.z].every((n) => Number.isFinite(n) && Math.abs(n) < 1e8);

  function dropFlare(key) {
    const r = flares.get(key);
    if (!r) return;
    flares.delete(key);
    for (const t of r.timers) clearTimeout(t);
    for (const k of r.shapes) quiet(() => Shapes.destroy(k));
    for (const id of r.sounds) quiet(() => Audio.stopSound(id));
  }

  function dropAll() { for (const k of [...flares.keys()]) dropFlare(k); }

  function later(r, fn, ms) {
    const t = setTimeout(() => { r.timers.delete(t); if (flares.get(r.key) === r) fn(); }, Math.max(0, ms));
    r.timers.add(t);
  }

  function draw(r, name, opts) {
    const key = `${r.key}:${name}`;
    if (r.shapes.has(key)) {
      const { type, ...changes } = opts;
      if (quiet(() => Shapes.update(key, changes), false)) return;
    }
    let made = false;
    try { made = Shapes.create(key, opts); } catch (e) { r.err = r.err || `${name}: ${e && e.message}`; }
    if (made) r.shapes.add(key);
    else r.err = r.err || `${name}: create returned ${made}`;
  }

  function erase(r, name) {
    const key = `${r.key}:${name}`;
    if (r.shapes.delete(key)) quiet(() => Shapes.destroy(key));
  }

  function at(r, ms) {
    const t = Math.max(0, Math.min(1, ms / r.flightMs)), u = t * (2 - t); // fast launch, easing into the spot
    return { x: r.origin.x + (r.peak.x - r.origin.x) * u, y: r.origin.y + (r.peak.y - r.origin.y) * u, z: r.origin.z + (r.peak.z - r.origin.z) * u };
  }

  function ember(r, base, i, cycle, age) {
    const angle = r.seed + i * 2.39996323 + cycle * 1.173;
    const speed = 240 + ((i * 53) % 220);
    const spread = speed * (Math.min(age, 0.8) + Math.max(0, age - 0.8) * 0.12);
    return { x: base.x + Math.cos(angle) * spread, y: base.y + Math.sin(angle) * spread, z: base.z + 90 * age - 90 * age * age };
  }

  // hanging: a slow sway and bob, as if under a small parachute, sinking a little over its life
  function hover(r, sec) {
    const s = r.seed, hold = Math.max(1, (r.totalMs - r.flightMs) / 1000);
    return {
      x: r.peak.x + (Math.sin(sec * 0.55 + s) * 0.75 + Math.sin(sec * 1.3 + s * 2) * 0.25) * r.sway,
      y: r.peak.y + (Math.cos(sec * 0.42 + s) * 0.75 + Math.sin(sec * 1.1 + s * 3) * 0.25) * r.sway,
      z: r.peak.z - Math.min(1, sec / hold) * r.drop + Math.sin(sec * 0.8 + s) * r.sway * 0.35,
    };
  }

  // a burning flare: a restless flicker; in its last seconds it dims and sputters
  function flame(r, sec, leftMs) {
    let f = 0.86 + 0.08 * Math.sin(sec * 13 + r.seed) + 0.06 * Math.sin(sec * 29.7) + 0.04 * Math.sin(sec * 47.3 + r.seed);
    const w = r.sputterMs > 0 ? Math.max(0, Math.min(1, 1 - leftMs / r.sputterMs)) : 0; // 0 = burning well, 1 = nearly out
    if (w > 0 && Math.sin(sec * 7.3 + r.seed) * Math.sin(sec * 3.1) > 0.8 - 0.35 * w) f *= 0.3; // a sputter
    return { bright: f * (1 - 0.55 * w), size: 0.85 + 0.3 * f, w };
  }

  // the launch trail: a soft streak that follows the flare up. Its bottom end chases the flare a moment
  // behind (smokeSec), so the streak pulls up from below and is gone just after the flare reaches the top.
  const TRAIL_SEGMENTS = 10;
  function trail(r, elapsed) {
    const lag = r.smokeSec * 1000;
    const head = Math.min(elapsed, r.flightMs), tail = Math.max(0, elapsed - lag);
    if (lag <= 0 || tail >= r.flightMs || head - tail < 15) { for (let k = 0; k < TRAIL_SEGMENTS; k++) erase(r, `s${k}`); return; }
    for (let k = 0; k < TRAIL_SEGMENTS; k++) {
      const u0 = k / TRAIL_SEGMENTS, u1 = (k + 1) / TRAIL_SEGMENTS; // 0 = bottom (oldest), 1 = at the flare
      const from = at(r, tail + (head - tail) * u0), to = at(r, tail + (head - tail) * u1);
      const u = u1 * u1; // fades out smoothly towards the bottom
      draw(r, `s${k}`, { type: "line", from, to, thickness: 4 + 10 * u, color: { r: 0.85, g: 0.8, b: 0.78, a: 0.32 * u } });
    }
  }

  function sound(r, event, p) {
    if (!event) return;
    const id = quiet(() => Audio.playSoundAt(event, p.x, p.y, p.z, { duration: 3 }), 0);
    if (id) r.sounds.add(id);
  }

  function render(r) {
    const elapsed = Date.now() - r.started;
    if (elapsed >= r.totalMs) { dropFlare(r.key); return; }
    const flying = elapsed < r.flightMs;
    const sec = Math.max(0, elapsed - r.flightMs) / 1000;
    const pos = flying ? at(r, elapsed) : hover(r, sec);
    const fade = Math.min(1, Math.max(0, (r.totalMs - elapsed) / r.fadeMs));
    const fl = flying ? { bright: 1, size: 1, w: 0 } : flame(r, elapsed / 1000, r.totalMs - elapsed);
    // a tiny, very bright core: the game's bloom turns it into the glow seen from afar (a big ball reads flat)
    draw(r, "core", { type: "sphere", center: pos, radius: r.core * fl.size, segments: 16, color: null,
      fill: { r: 6 * fl.bright, g: 0.6 * fl.bright, b: 0.13 * fl.bright, a: fade } });
    if (flying) {
      if (elapsed > 10) {
        const from = at(r, Math.max(0, elapsed - 180));
        draw(r, "tail", { type: "line", from, to: pos, thickness: 12, color: { r: 3.5, g: 0.025, b: 0.005, a: 0.7 } });
        draw(r, "tail-core", { type: "line", from, to: pos, thickness: 3, color: { r: 6, g: 0.4, b: 0.08, a: 0.9 } });
      }
    } else {
      erase(r, "tail"); erase(r, "tail-core");
      const active = Math.round(r.embers * (1 - 0.6 * fl.w)); // fewer sparks as it burns out
      for (let i = 0; i < r.embers; i++) {
        if (i >= active) { erase(r, `e${i}`); continue; }
        const life = 3.3 + (i % 6) * 0.08, cycle = Math.floor(sec / life), t = sec - cycle * life;
        const alpha = Math.min(1, (t + 0.05) / 0.12) * Math.min(1, (life - t) / 0.8) * fade, heat = 1 - t / life;
        draw(r, `e${i}`, { type: "line", from: ember(r, pos, i, cycle, Math.max(0, t - 0.2)), to: ember(r, pos, i, cycle, t + 0.05), thickness: 10,
          color: { r: 4 + heat * 3, g: 0.025 + heat * 0.55, b: 0.005 + heat * 0.035, a: alpha * 0.9 } });
      }
    }
    trail(r, elapsed);
    later(r, () => render(r), elapsed < r.flightMs + r.smokeSec * 1000 ? 50 : 100); // smooth while anything moves fast
  }

  const clampNum = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.max(lo, Math.min(hi, Number(v))) : dflt);

  function onShow(raw) {
    const d = parse(raw);
    if (!d || typeof d.key !== "string" || !/^p934-flare:f\d+$/.test(d.key) || !finite(d.origin) || !finite(d.peak)) return;
    const nums = ["elapsedMs", "flightMs", "totalMs", "fadeMs"];
    if (!nums.every((k) => Number.isFinite(d[k]) && d[k] >= 0) || d.elapsedMs >= d.totalMs || d.flightMs <= 0) return;
    if (flares.has(d.key)) return; // never restart a flare already drawn
    if (flares.size >= MAX_FLARES) return;
    const seed = ([...d.key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) / 4294967296) * Math.PI * 2;
    const r = {
      key: d.key, origin: d.origin, peak: d.peak, started: Date.now() - d.elapsedMs, flightMs: d.flightMs, totalMs: d.totalMs,
      fadeMs: Math.max(1, d.fadeMs), embers: Math.max(0, Math.min(64, Math.round(Number(d.embers) || 0))),
      core: Number(d.coreRadiusCm) > 0 ? Math.min(500, Number(d.coreRadiusCm)) : 9,
      sway: clampNum(d.swayCm, 0, 500, 70), drop: clampNum(d.dropCm, 0, 2000, 250),
      smokeSec: clampNum(d.smokeSec, 0, 5, 0.7), sputterMs: clampNum(d.sputterSec, 0, 300, 30) * 1000,
      seed, shapes: new Set(), timers: new Set(), sounds: new Set(),
    };
    flares.set(r.key, r);
    const snd = d.sounds && typeof d.sounds === "object" ? d.sounds : {};
    if (d.elapsedMs < 250) sound(r, typeof snd.launch === "string" ? snd.launch : "", r.origin);
    if (d.elapsedMs < r.flightMs) later(r, () => sound(r, typeof snd.burst === "string" ? snd.burst : "", r.peak), r.flightMs - d.elapsedMs);
    later(r, () => dropFlare(r.key), r.totalMs - d.elapsedMs); // own expiry, even if the hide never arrives
    render(r);
    // tell the server only when this game could not draw the flare (it logs that once per player)
    later(r, () => { if (!r.shapes.has(`${r.key}:core`)) quiet(() => Events.emitServer(`${RES}:drawn`, JSON.stringify({ key: r.key, shapes: r.shapes.size, err: r.err || "" }))); }, Math.max(0, r.flightMs - d.elapsedMs) + 1500);
  }

  Events.on(`${RES}:show`, (raw) => { if (!stopped) onShow(raw); });
  Events.on(`${RES}:hide`, (raw) => { const d = parse(raw); if (d && typeof d.key === "string") dropFlare(d.key); });
  // a map load wipes what this client drew: clear and ask the server to show current flares again
  Events.on("loadingFinished", () => { if (stopped) return; dropAll(); quiet(() => Events.emitServer(`${RES}:ready`, JSON.stringify({ v: CLIENT_V, shapes: typeof Shapes !== "undefined" }))); });

  // ------------------------------------------------------------------ server events
  Events.on(`${RES}:config`, (raw) => {
    const d = parse(raw);
    if (!d || typeof d !== "object") return;
    if (typeof d.key === "string" && d.key) cfg.key = d.key.toLowerCase();
    if (Number.isFinite(d.fireRangeCm)) cfg.fireRangeCm = d.fireRangeCm;
    if (typeof d.hintText === "string") cfg.hintText = d.hintText;
    if (typeof d.castAbility === "string") cfg.castAbility = d.castAbility;
    bind(cfg.key);
  });

  Events.on(`${RES}:bodies`, (raw) => {
    const d = parse(raw);
    bodies = Array.isArray(d) ? d.filter((b) => b && typeof b.key === "string" && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z)) : [];
    schedule();
  });

  Events.on(`${RES}:cast`, () => {
    setHint(false);
    if (cfg.castAbility) quiet(() => LocalPlayer.playAbility(cfg.castAbility));
  });

  Events.on("resourceStop", (name) => {
    if (name && name !== RES) return;
    stopped = true;
    if (timer) { clearTimeout(timer); timer = null; }
    if (boundKey) quiet(() => Key.unbind(boundKey, "both", onKey));
    boundKey = null;
    if (view >= 0) quiet(() => Web.destroyView(view));
    view = -1;
    dropAll();
  });

  bind(cfg.key);
  Events.emitServer(`${RES}:ready`, JSON.stringify({ v: CLIENT_V, shapes: typeof Shapes !== "undefined" }));
})();
