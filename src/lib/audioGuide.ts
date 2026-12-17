/**
 * "Metal-detector" audio guidance for aiming without looking at the screen: beeps speed up
 * and rise in pitch as the antenna nears the target bearing, and become a steady tone when
 * aligned. Must be started from a user gesture (browser autoplay rules).
 */
export class AudioGuide {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private errorDeg = 180;
  private aligned = false;
  private tone: OscillatorNode | null = null;
  private toneGain: GainNode | null = null;

  start(): void {
    if (this.ctx) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.loop();
  }

  stop(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.tone?.stop();
    this.tone = null;
    this.ctx?.close();
    this.ctx = null;
  }

  get running(): boolean {
    return this.ctx !== null;
  }

  update(errorDeg: number, aligned: boolean): void {
    this.errorDeg = Math.abs(errorDeg);
    this.aligned = aligned;
  }

  private loop = (): void => {
    if (!this.ctx) return;
    if (this.aligned) {
      this.setTone(true);
      this.timer = window.setTimeout(this.loop, 120);
      return;
    }
    this.setTone(false);
    const e = Math.min(180, this.errorDeg);
    this.beep(400 + (1 - e / 180) * 700, 0.06);
    this.timer = window.setTimeout(this.loop, Math.max(90, Math.min(1200, e * 12)));
  };

  private beep(freq: number, dur: number): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    osc.connect(g).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur + 0.02);
  }

  private setTone(on: boolean): void {
    const ctx = this.ctx!;
    if (on && !this.tone) {
      this.tone = ctx.createOscillator();
      this.toneGain = ctx.createGain();
      this.tone.frequency.value = 1320;
      this.toneGain.gain.value = 0.12;
      this.tone.connect(this.toneGain).connect(ctx.destination);
      this.tone.start();
    } else if (!on && this.tone) {
      this.tone.stop();
      this.tone = null;
      this.toneGain = null;
    }
  }
}
