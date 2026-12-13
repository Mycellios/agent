/**
 * Pure state machine behind live transcription: the provider's interim and settled
 * segments become one growing partial per turn and, once the person stops, exactly one
 * final. The clock is injected so tests need no timers.
 */

export const LIVE_QUIET_MS = 400;
export const LIVE_MAX_WAIT_MS = 3_000;

export type LiveTranscriptResult = { text: string; languageCode?: string };

export class LiveTranscriptAssembler {
  private finals: string[] = [];
  private interimText = "";
  private language: string | undefined;
  private endedAt: number | undefined;
  private interimAtEnd = false;
  private lastActivityAt = 0;
  private turnNumber = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly quietMs = LIVE_QUIET_MS,
    private readonly maxWaitMs = LIVE_MAX_WAIT_MS,
  ) {}

  /** The turn being built. It advances each time a final is produced. */
  get turn(): number {
    return this.turnNumber;
  }

  /** True once the person ended the turn and the final is still pending. */
  get waiting(): boolean {
    return this.endedAt !== undefined;
  }

  /** Settled segments plus the current hypothesis, as one trimmed line. */
  partial(): string {
    return [...this.finals, this.interimText].map((part) => part.trim()).filter(Boolean).join(" ");
  }

  /** A new hypothesis replaces the previous one; it is never promoted to a final. */
  interim(text: string): void {
    this.interimText = text;
    this.lastActivityAt = this.now();
  }

  /**
   * A settled segment joins the turn. It never closes the turn, even after end(): the
   * provider may send several chunks (or an empty one) before it completes the turn, so
   * only turnComplete() or tick() resolves it.
   */
  final(text: string, languageCode?: string): void {
    const segment = text.trim();
    if (segment) {
      this.finals.push(segment);
      if (languageCode) this.language = languageCode;
    }
    this.interimText = "";
    this.lastActivityAt = this.now();
  }

  /** The provider considers its turn complete. Only meaningful once the person ended theirs. */
  turnComplete(): LiveTranscriptResult | undefined {
    return this.endedAt === undefined ? undefined : this.resolve();
  }

  /** The person stopped talking. */
  end(): void {
    if (this.endedAt !== undefined) return;
    this.endedAt = this.now();
    this.interimAtEnd = this.interimText.trim() !== "";
  }

  /** When tick() will resolve a pending end, or undefined when nothing is pending. */
  deadline(): number | undefined {
    if (this.endedAt === undefined) return undefined;
    const hard = this.endedAt + this.maxWaitMs;
    if (this.interimAtEnd || this.interimText.trim() !== "") return hard;
    return Math.min(hard, Math.max(this.endedAt, this.lastActivityAt) + this.quietMs);
  }

  /** Resolves a pending end whose quiet period or maximum wait has passed. */
  tick(): LiveTranscriptResult | undefined {
    const due = this.deadline();
    if (due === undefined || this.now() < due) return undefined;
    return this.resolve();
  }

  private resolve(): LiveTranscriptResult {
    const text = this.finals.join(" ").trim();
    const languageCode = this.language;
    this.finals = [];
    this.interimText = "";
    this.language = undefined;
    this.endedAt = undefined;
    this.interimAtEnd = false;
    this.turnNumber += 1;
    return languageCode ? { text, languageCode } : { text };
  }
}
