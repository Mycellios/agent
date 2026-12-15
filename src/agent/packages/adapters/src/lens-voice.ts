// 40 ms mono PCM16 frames. Keep a short pre-roll so the onset isn't clipped.
// Nothing leaves the local bridge during idle periods.
export class LensVoice {
  private lead: Buffer[] = [];
  private floor = 50;
  private onset = 0;
  private quiet = 0;
  private length = 0;
  get active() { return this.length > 0; }

  reset() {
    this.lead = [];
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
      if (!voiced) this.floor = Math.min(450, this.floor*0.93 + level*0.07);
      this.onset = voiced ? this.onset+1 : 0;
      if (this.onset < 3) return;
      const audio = Buffer.concat(this.lead);
      this.lead = [];
      this.length = 3;
      return { kind:"start" as const, audio };
    }
    this.quiet = voiced ? 0 : this.quiet+1;
    if (++this.length >= 750) { this.reset(); return {kind:"timeout" as const}; }
    if (this.quiet >= 10) { this.reset(); return {kind:"end" as const, audio:pcm}; }
    return { kind:"audio" as const, audio:pcm };
  }
}
