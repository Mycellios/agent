// 40 ms mono PCM16 frames. Keep a short pre-roll so the onset isn't clipped.
// Nothing leaves the local bridge during idle periods.
export class LensVoice {
  private lead: Buffer[] = [];
  private floor = 50;
  private onset = 0;
  private quiet = 0;
  private length = 0;
  private peak = 0;
  private lowFrames = 0;
  private tail: number[] = [];
  private steadyFrames = 0;
  get active() { return this.length > 0; }

  reset() {
    this.lead = [];
    this.peak = this.lowFrames = 0;
    this.tail = [];
    this.steadyFrames = 0;
    this.onset = this.quiet = this.length = 0;
  }

  push(pcm: Buffer) {
    let power = 0;
    for (let i=0;i<pcm.length;i+=2) power += pcm.readInt16LE(i)**2;
    const level = Math.sqrt(power / (pcm.length/2));
    const voiced = level > Math.max(this.active ? 105 : 185, this.floor * (this.active ? 1.8 : 3));
    if (!this.active) {
      this.lead.push(pcm);
      if (this.lead.length > 8) this.lead.shift();
      // A microphone can drop its gain abruptly after a loud room goes
      // quiet. Adapt down faster so a softer follow-up can start a new turn.
      if (!voiced) {
        const weight = level < this.floor * 0.35 ? 0.24 : 0.07;
        this.floor = Math.min(650, this.floor + (level-this.floor)*weight);
      }
      this.onset = voiced ? this.onset+1 : 0;
      if (this.onset < 3) return;
      const audio = Buffer.concat(this.lead);
      this.lead = [];
      this.length = 3;
      this.peak = level;
      return { kind:"start" as const, audio };
    }
    // A fan or microphone gain adjustment can raise the noise floor mid-turn.
    // Accept a stable, quieter tail even when it never reaches absolute silence.
    this.peak = Math.max(level, this.peak * 0.985);
    // A fluctuating background can keep resetting both silence and steady
    // noise detection. Require 800 ms below half the recent speech peak.
    this.lowFrames = level < Math.min(900, this.peak * 0.5) ? this.lowFrames + 1 : 0;
    this.tail.push(level);
    if (this.tail.length > 12) this.tail.shift();
    this.quiet = voiced ? 0 : this.quiet+1;
    if (this.tail.length === 12) {
      const mean = this.tail.reduce((sum, x) => sum + x, 0) / this.tail.length;
      const steady = this.tail.every(x => Math.abs(x - mean) <= mean * 0.32);
      this.steadyFrames = steady ? this.steadyFrames + 1 : 0;
      if (this.lowFrames >= 20 || (steady && mean < 900 &&
          (mean < this.peak * 0.36 || (this.steadyFrames >= 9 && mean < this.peak * 0.65)))) {
        this.floor = Math.min(650, mean);
        this.quiet = 10;
      } else if (this.steadyFrames >= 30 && mean < 900) {
        // Steady noise from the first frame: recalibrate without submitting it.
        this.floor = Math.min(650, mean);
        this.reset();
        return {kind:"timeout" as const};
      }
    }
    if (++this.length >= 750) { this.reset(); return {kind:"timeout" as const}; }
    if (this.quiet >= 10) { this.reset(); return {kind:"end" as const, audio:pcm}; }
    return { kind:"audio" as const, audio:pcm };
  }
}
