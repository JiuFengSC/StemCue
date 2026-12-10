// StemCue project page players. Every track of a player is a sample-exact WAV of the same 9 s; all of them start
// together on one Web Audio clock and a gain per track decides what is heard, so solo / mute / model switches act at once
// and the tracks never drift apart. The silent video follows the audio clock.
(() => {
  "use strict";
  const DUR = 9;
  const players = [];
  let ctx = null;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const audioCtx = () => (ctx = ctx || new (window.AudioContext || window.webkitAudioContext)());
  const fmt = t => `0:${(Math.floor(t * 100) / 100).toFixed(2).padStart(5, "0")}`;

  // Audio arrives as media/<clip>/audio.js (base64 WAVs), loaded with a script tag: unlike fetch, this also works when
  // index.html is opened straight from disk.
  const clips = {};
  window.stemcueAudio = (base, data) => { if (clips[base]) clips[base].resolve(data); };
  function clipAudio(base) {
    if (!clips[base]) {
      const c = clips[base] = {};
      c.promise = new Promise((res, rej) => { c.resolve = res; c.reject = rej; });
      const s = document.createElement("script");
      s.src = `${base}/audio.js`;
      s.onerror = () => { delete clips[base]; c.reject(new Error(`${base}/audio.js did not load`)); };
      document.head.appendChild(s);
    }
    return clips[base].promise;
  }
  function bytes(b64) {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }

  function decode(c, buf) {
    return new Promise((res, rej) => {
      const p = c.decodeAudioData(buf, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  }

  class Player {
    constructor(el) {
      this.el = el;
      this.mode = el.dataset.mode;                 // "stems" (section 1) | "compare" (section 2)
      this.tracks = JSON.parse(el.dataset.tracks);
      this.base = el.dataset.base;
      this.video = el.querySelector("video");
      this.btn = el.querySelector(".play");
      this.label = this.btn.querySelector("span");
      this.time = el.querySelector(".time");
      this.lanes = el.querySelector(".lanes");
      this.head = el.querySelector(".ph");
      this.ref = el.querySelector(".lane .mel");
      this.offset = 0;
      this.playing = false;
      this.pending = false;
      this.playSeq = 0;
      this.solo = new Set();
      this.mute = new Set();
      this.sel = this.tracks[0].k;
      this.btn.addEventListener("click", () => this.toggle());
      this.video.addEventListener("click", () => this.toggle());
      this.bindSeek();
      if (this.mode === "stems") this.bindStems(); else this.bindCompare();
      this.render();
    }

    load() {
      if (!this.loading) {
        const c = audioCtx();
        this.loading = clipAudio(this.base)
          .then(data => Promise.all(this.tracks.map(t => decode(c, bytes(data[t.k])))))
          .then(b => { this.buffers = b; });
        this.loading.catch(() => { this.loading = null; });
      }
      return this.loading;
    }

    gain(k) {
      if (this.mode === "compare") return k === this.sel ? 1 : 0;
      if (this.solo.size) return this.solo.has(k) ? 1 : 0;
      return this.mute.has(k) ? 0 : 1;
    }

    async toggle() { return (this.playing || this.pending) ? this.pause() : this.play(); }

    async play() {
      players.forEach(p => p !== this && p.pause());
      const seq = ++this.playSeq;
      this.pending = true;
      const c = audioCtx();
      if (c.state === "suspended") {
        try { await c.resume(); } catch (e) { /* ignored */ }
      }
      if (seq !== this.playSeq) return;
      if (!this.buffers) {
        this.btn.setAttribute("aria-busy", "true");
        this.label.textContent = "Loading";
        try { await this.load(); } catch (e) {
          if (seq !== this.playSeq) return;
          this.pending = false;
          this.btn.removeAttribute("aria-busy");
          this.label.textContent = "Retry";
          this.time.textContent = "Audio failed to load";
          return;
        }
        if (seq !== this.playSeq) return;
        this.btn.removeAttribute("aria-busy");
      }
      this.pending = false;
      this.start(this.offset >= DUR - 0.02 ? 0 : this.offset);
    }

    start(off) {
      this.stopSources();
      const c = ctx, t0 = c.currentTime + 0.05;
      this.gains = {};
      this.srcs = this.buffers.map((b, i) => {
        const k = this.tracks[i].k, s = c.createBufferSource(), g = c.createGain();
        s.buffer = b;
        g.gain.value = this.gain(k);
        s.connect(g).connect(c.destination);
        s.start(t0, Math.min(off, b.duration - 0.001));
        this.gains[k] = g;
        return s;
      });
      this.startAt = t0;
      this.startOff = off;
      this.playing = true;
      this.video.currentTime = off;
      setTimeout(() => { if (this.playing) this.video.play().catch(() => {}); }, 50);
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(() => this.tick());
      this.render();
    }

    now() { return this.playing ? clamp(this.startOff + ctx.currentTime - this.startAt, 0, DUR) : this.offset; }

    tick() {
      if (!this.playing) return;
      const t = this.now();
      if (t >= DUR - 0.005) { this.pause(); this.seek(0); return; }
      const v = this.video;
      if (!v.seeking && ctx.currentTime > this.startAt + 0.2 && Math.abs(v.currentTime - t) > 0.12) v.currentTime = t;
      this.draw(t);
      this.raf = requestAnimationFrame(() => this.tick());
    }

    pause() {
      this.playSeq++;
      if (this.pending) {
        this.pending = false;
        this.btn.removeAttribute("aria-busy");
        this.render();
      }
      if (!this.playing) return;
      this.offset = this.now();
      this.stopSources();
      this.playing = false;
      this.video.pause();
      this.video.currentTime = this.offset;
      cancelAnimationFrame(this.raf);
      this.render();
    }

    stopSources() {
      (this.srcs || []).forEach(s => { try { s.stop(); } catch (e) { /* not started */ } s.disconnect(); });
      this.srcs = null;
      this.gains = null;
    }

    seek(t) {
      t = clamp(t, 0, DUR - 0.01);
      if (this.playing) this.start(t);
      else { this.offset = t; this.video.currentTime = t; this.draw(t); }
    }

    draw(t) {
      this.head.style.left = `${(t / DUR) * 100}%`;
      this.time.innerHTML = `<b>${fmt(t)}</b> / 0:09.00`;
      this.lanes.setAttribute("aria-valuenow", t.toFixed(1));
      this.lanes.setAttribute("aria-valuetext", `${t.toFixed(1)} seconds`);
    }

    applyGains() {
      if (this.gains) {
        const at = ctx.currentTime;
        for (const k in this.gains) this.gains[k].gain.setTargetAtTime(this.gain(k), at, 0.012);
      }
      this.render();
    }

    render() {
      this.el.classList.toggle("on", this.playing);
      this.btn.setAttribute("aria-label", this.playing ? "Pause" : "Play");
      if (!this.btn.hasAttribute("aria-busy")) this.label.textContent = this.playing ? "Pause" : "Play";
      this.draw(this.now());
      if (this.mode === "stems") {
        const heard = this.tracks.filter(t => this.gain(t.k) > 0).length, n = this.tracks.length;
        this.el.querySelectorAll(".lane[data-k]").forEach(l => {
          const k = l.dataset.k;
          l.classList.toggle("off", this.gain(k) === 0);
          l.querySelector(".s").setAttribute("aria-pressed", String(this.solo.has(k)));
          l.querySelector(".m").setAttribute("aria-pressed", String(this.mute.has(k)));
        });
        this.el.querySelector(".all").setAttribute("aria-pressed", String(heard === n));
        let status = heard === n ? `all ${n} stems` : heard === 0 ? "no stem" : `${heard} of ${n} stems`;
        if (heard === 1) {
          const l = this.el.querySelector(`.lane[data-k="${this.tracks.find(t => this.gain(t.k) > 0).k}"] .nm`);
          status = `${l.textContent} only`;
        }
        this.el.querySelector(".status").textContent = status;
      } else {
        this.el.querySelectorAll(".lane.pick").forEach(l => {
          const on = l.dataset.k === this.sel;
          l.classList.toggle("sel", on);
          l.querySelector(".pk").setAttribute("aria-checked", String(on));
          l.querySelector(".pk").tabIndex = on ? 0 : -1;
        });
      }
    }

    bindStems() {
      this.el.querySelectorAll(".lane[data-k]").forEach(l => {
        const k = l.dataset.k;
        l.querySelector(".s").addEventListener("click", e => {
          e.stopPropagation();
          this.solo.has(k) ? this.solo.delete(k) : this.solo.add(k);
          this.applyGains();
        });
        l.querySelector(".m").addEventListener("click", e => {
          e.stopPropagation();
          this.mute.has(k) ? this.mute.delete(k) : this.mute.add(k);
          this.applyGains();
        });
      });
      this.el.querySelector(".all").addEventListener("click", e => {
        e.stopPropagation();
        this.solo.clear();
        this.mute.clear();
        this.applyGains();
      });
    }

    bindCompare() {
      const pks = [...this.el.querySelectorAll(".lane.pick")];
      const choose = (k, focus) => {
        this.sel = k;
        this.applyGains();
        if (focus) this.el.querySelector(`.lane.pick[data-k="${k}"] .pk`).focus();
      };
      pks.forEach((l, i) => {
        const pk = l.querySelector(".pk");
        pk.addEventListener("click", e => { e.stopPropagation(); choose(l.dataset.k); });
        pk.addEventListener("keydown", e => {
          const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
          if (d) { e.preventDefault(); e.stopPropagation(); choose(pks[(i + d + pks.length) % pks.length].dataset.k, true); }
        });
        l.querySelector(".mel").addEventListener("pointerdown", () => { if (this.sel !== l.dataset.k) choose(l.dataset.k); });
      });
    }

    bindSeek() {
      const at = e => {
        const r = this.ref.getBoundingClientRect();
        return clamp((e.clientX - r.left) / r.width, 0, 1) * DUR;
      };
      let drag = false, resume = false;
      this.lanes.addEventListener("pointerdown", e => {
        if (!e.target.closest(".mel") || e.button !== 0) return;
        drag = true;
        resume = this.playing;
        if (this.playing) this.pause();
        this.lanes.setPointerCapture(e.pointerId);
        this.seek(at(e));
      });
      this.lanes.addEventListener("pointermove", e => { if (drag) this.seek(at(e)); });
      const end = e => {
        if (!drag) return;
        drag = false;
        this.seek(at(e));
        if (resume) this.play();
      };
      this.lanes.addEventListener("pointerup", end);
      this.lanes.addEventListener("pointercancel", () => { drag = false; if (resume) this.play(); });
      this.lanes.addEventListener("keydown", e => {
        if (e.target !== this.lanes) return;
        const step = { ArrowLeft: -0.5, ArrowRight: 0.5 }[e.key];
        if (step) { e.preventDefault(); this.seek(this.now() + step); }
        else if (e.key === "Home") { e.preventDefault(); this.seek(0); }
        else if (e.key === "End") { e.preventDefault(); this.seek(DUR - 0.5); }
        else if (e.key === " " || e.key === "Enter") { e.preventDefault(); this.toggle(); }
      });
    }
  }

  // Event labels that would overlap the previous label of their lane drop to a second row.
  function placeChips() {
    document.querySelectorAll(".lane .mel").forEach(mel => {
      const cs = [...mel.querySelectorAll(".chip")];
      cs.forEach(c => c.classList.remove("row2"));
      let prev = null;
      cs.forEach(c => {
        const r = c.getBoundingClientRect();
        if (prev && r.left < prev.right + 4 && !prev.row2) { c.classList.add("row2"); prev = {right: prev.right, row2: true}; }
        else prev = {right: r.right, row2: false};
      });
    });
  }
  // Timeline text of section 2: an event name that does not fit its run grows into the neighbouring silent part
  // (leftwards for the last run), and the "Should be silent" label it would overlap is hidden.
  const SVG = "http://www.w3.org/2000/svg";
  // Curly brace over a run of width w (px): arms down to the bar at both ends, the cusp up at x = c, under its label.
  function brace(g) {
    const w = g.getBoundingClientRect().width, h = 10, m = h / 2, x0 = 1.5, x1 = w - 1.5;
    const t = g.firstElementChild.getBoundingClientRect(), gl = g.getBoundingClientRect().left;
    const r = Math.max(0.5, Math.min(m, (x1 - x0) / 4));
    const c = Math.min(x1 - r, Math.max(x0 + r, t.left + t.width / 2 - gl));
    let s = g.querySelector(".brace");
    if (!s) {
      s = document.createElementNS(SVG, "svg");
      s.setAttribute("class", "brace");
      s.setAttribute("aria-hidden", "true");
      s.appendChild(document.createElementNS(SVG, "path"));
      g.appendChild(s);
    }
    s.setAttribute("width", w);
    s.setAttribute("viewBox", `0 0 ${w} ${h}`);
    s.firstChild.setAttribute("d", `M${x0},${h} Q${x0},${m} ${x0 + r},${m} L${c - r},${m} Q${c},${m} ${c},0 ` +
                                   `Q${c},${m} ${c + r},${m} L${x1 - r},${m} Q${x1},${m} ${x1},${h}`);
  }
  function placeSegs() {
    document.querySelectorAll(".req .mel").forEach(mel => {
      const segs = [...mel.querySelectorAll(".seg")];
      segs.forEach(g => g.classList.remove("wide", "end", "first", "covered", "left", "right"));
      // A label longer than its run grows into the free space: leftwards for the last run, rightwards for the first.
      segs.forEach((g, i) => {
        const t = g.firstElementChild;
        if (t.scrollWidth <= t.clientWidth + 1) return;
        g.classList.add("wide");
        if (i === segs.length - 1) g.classList.add("end");
        else if (i === 0) g.classList.add("first");
      });
      // Then clear overlaps: move the silent label away, else the event name, else hide the silent label.
      const box = g => g.firstElementChild.getBoundingClientRect();
      const hits = (x, y) => { const p = box(x), q = box(y); return p.right > q.left - 6 && p.left < q.right + 6; };
      segs.forEach((g, i) => {
        if (!g.classList.contains("on")) return;
        segs.forEach((o, j) => {
          if (!o.classList.contains("off") || !hits(o, g)) return;
          if (!o.classList.contains("wide")) o.classList.add(i > j ? "left" : "right");
          if (hits(o, g) && !g.classList.contains("wide")) g.classList.add(i > j ? "right" : "left");
          if (hits(o, g)) o.classList.add("covered");
        });
      });
      segs.forEach(brace);
    });
  }
  const layout = () => { placeChips(); placeSegs(); };
  layout();
  window.addEventListener("resize", layout);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(layout);

  document.querySelectorAll(".console").forEach(el => players.push(new Player(el)));
  // Load a player's audio shortly before it scrolls into view (decoded once the page has an audio context).
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      clipAudio(players.find(x => x.el === e.target).base).catch(() => {});
    }), { rootMargin: "400px 0px" });
    players.forEach(p => io.observe(p.el));
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) players.forEach(p => p.pause()); });

  // Section bar: shown once the page header has scrolled out of view.
  const hero = document.querySelector(".hero");
  if (hero && "IntersectionObserver" in window) {
    new IntersectionObserver(es => document.documentElement.classList.toggle("scrolled", !es[0].isIntersecting)).observe(hero);
  }
})();
