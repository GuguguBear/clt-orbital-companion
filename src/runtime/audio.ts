/**
 * Audio spectrum analyzer for Wallpaper Engine's 128-band array.
 * L/R are averaged into 64 bands, auto-gained against a slowly fading peak,
 * lifted with sqrt and smoothed with asymmetric attack/release coefficients.
 * Called only from drawn frames, so pausing the HUD freezes all audio math.
 */
export class AudioAnalyzer {
  readonly bands = new Float32Array(64);
  energy = 0;
  bass = 0;
  mid = 0;
  high = 0;
  active = false;
  private peak = 0.001;
  private raw = new Float32Array(64);

  update(audio: Float32Array, stampMs: number, nowMs: number, elapsed: number, reactivity: number): void {
    const receiving = stampMs > 0 && nowMs - stampMs <= 520;
    const eff = Math.max(0, Math.min(2, reactivity));
    let maxRaw = 0;
    for (let i = 0; i < 64; i++) {
      const l = audio[i] > 0 ? audio[i] : 0;
      const r = audio[i + 64] > 0 ? audio[i + 64] : 0;
      const v = (l + r) * 0.5;
      this.raw[i] = v;
      if (v > maxRaw) maxRaw = v;
    }
    this.peak = Math.max(maxRaw, this.peak * Math.exp(-0.5 * elapsed), 0.001);
    const rise = 1 - Math.exp(-30 * elapsed);
    const fall = 1 - Math.exp(-8 * elapsed);
    let movingMax = 0;
    for (let i = 0; i < 64; i++) {
      const target = receiving
        ? Math.min(Math.sqrt(Math.max(0, this.raw[i]) / this.peak) * eff, 1)
        : 0;
      const cur = this.bands[i];
      const diff = target - cur;
      let next: number;
      if (Math.abs(diff) < 0.0007) next = target;
      else next = cur + diff * (diff > 0 ? rise : fall);
      this.bands[i] = next;
      if (next > movingMax) movingMax = next;
    }
    let bass = 0;
    let mid = 0;
    let high = 0;
    for (let i = 0; i < 64; i++) {
      const v = this.bands[i];
      if (i < 8) bass += v;
      else if (i < 36) mid += v;
      else high += v;
    }
    bass /= 8;
    mid /= 28;
    high /= 28;
    this.bass = bass;
    this.mid = mid;
    this.high = high;
    const targetEnergy = receiving && eff > 0.001 ? Math.min(1.5, bass * 0.58 + mid * 0.42 + high * 0.24) : 0;
    this.energy += (targetEnergy - this.energy) * (1 - Math.exp(-6 * elapsed));
    if (this.energy < 0.0005) this.energy = 0;
    this.active = receiving && eff > 0.001 && movingMax > 0.012;
    if (!this.active && !receiving) {
      this.peak = Math.max(this.peak * Math.exp(-2 * elapsed), 0.001);
    }
  }

  reset(): void {
    this.bands.fill(0);
    this.energy = 0;
    this.bass = 0;
    this.mid = 0;
    this.high = 0;
    this.active = false;
    this.peak = 0.001;
  }
}
