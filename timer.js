/**
 * timer.js
 * start()               — start/resume from current elapsed
 * startWithOffset(ms)   — start but skip ahead by ms (compensates for delivery delay)
 * stop()                — pause, return elapsed
 * stopAtMs(ms)          — force display to exact value (wall-clock accurate finish)
 * reset()               — back to 00:00.00
 */
class RaceTimer {
  constructor(el) {
    this.el = el; this._s = null; this._ms = 0; this._raf = null; this._on = false;
  }
  start() {
    if (this._on) return; this._on = true;
    this._s = performance.now() - this._ms; this._tick();
    if (this.el) { this.el.classList.add('running'); this.el.classList.remove('stopped'); }
  }
  startWithOffset(ms) { this._ms = Math.max(0, ms); this.start(); }
  stop() {
    if (!this._on) return this._ms; this._on = false;
    this._ms = performance.now() - this._s;
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = null; }
    this._r(this._ms);
    if (this.el) { this.el.classList.remove('running'); this.el.classList.add('stopped'); }
    return this._ms;
  }
  stopAtMs(ms) {
    this._on = false; this._ms = ms;
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = null; }
    this._r(ms);
    if (this.el) { this.el.classList.remove('running'); this.el.classList.add('stopped'); }
    return ms;
  }
  reset() {
    this.stop(); this._ms = 0; this._s = null; this._r(0);
    if (this.el) this.el.classList.remove('running','stopped');
  }
  _tick() {
    if (!this._on) return;
    this._r(performance.now() - this._s);
    this._raf = requestAnimationFrame(() => this._tick());
  }
  _r(ms) { if (this.el) this.el.innerHTML = RaceTimer.format(ms, true); }
  static format(ms, html) {
    var mm = String(Math.floor(Math.floor(ms/1000)/60)).padStart(2,'0');
    var ss = String(Math.floor(ms/1000)%60).padStart(2,'0');
    var cc = String(Math.floor((ms%1000)/10)).padStart(2,'0');
    return html ? (mm+':'+ss+'<span class="ms">.'+cc+'</span>') : (mm+':'+ss+'.'+cc);
  }
}
window.RaceTimer = RaceTimer;
