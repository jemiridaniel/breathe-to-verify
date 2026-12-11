// Spoken prompts, captions and the pacer tone.
//
// Every instruction is spoken (Web Speech API) and shown as a caption, so
// the flow works without looking at the screen. The pacer tone rises in
// pitch while you should breathe in and falls while you breathe out.

export class Voice {
  soundOn = true;
  private audio: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private voice: SpeechSynthesisVoice | null = null;

  constructor(private caption: (text: string) => void) {
    const pick = () => {
      const voices = speechSynthesis.getVoices();
      this.voice =
        voices.find((v) => /en[-_](GB|US|NG)/i.test(v.lang) && v.localService) ??
        voices.find((v) => /^en/i.test(v.lang)) ??
        null;
    };
    pick();
    speechSynthesis.addEventListener('voiceschanged', pick);
  }

  /**
   * Chromium's speech engine can go silent if an utterance object is
   * garbage-collected mid-speech, or if speak() follows cancel() in the same
   * tick. Keep every live utterance referenced, speak on the next tick after
   * a cancel, and reset the engine if it reports "speaking" for too long.
   */
  private live = new Set<SpeechSynthesisUtterance>();
  private speakingSince = 0;
  /** Last speech event, for judge mode. */
  status = 'idle';

  private utter(text: string, opts: { rate?: number; volume?: number }, afterCancel: boolean): void {
    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.rate = opts.rate ?? 1.0;
    u.volume = opts.volume ?? 1.0;
    const done = () => {
      this.live.delete(u);
      this.speakingSince = 0;
    };
    u.onstart = () => {
      this.speakingSince = performance.now();
      this.status = `speaking "${text.slice(0, 24)}"`;
    };
    u.onend = done;
    u.onerror = (e) => {
      done();
      this.status = `error: ${e.error}`;
    };
    this.live.add(u);
    const go = () => {
      if (speechSynthesis.paused) speechSynthesis.resume();
      speechSynthesis.speak(u);
    };
    if (afterCancel) setTimeout(go, 60);
    else go();
  }

  /** Reset the engine if it has been "speaking" one short phrase for over 8 s. */
  private unstick(): void {
    if (this.speakingSince && performance.now() - this.speakingSince > 8000) {
      speechSynthesis.cancel();
      this.live.clear();
      this.speakingSince = 0;
      this.status = 'reset after stall';
    }
  }

  /** Show the caption and, if sound is on, speak it. */
  say(text: string, interrupt = true): void {
    this.caption(text);
    if (!this.soundOn) return;
    this.unstick();
    if (interrupt) speechSynthesis.cancel();
    this.utter(text, {}, interrupt);
  }

  /**
   * A short word over the tone, e.g. "In" / "Out". Never cuts off an
   * instruction: if one is still playing, the cue is skipped (the tone and
   * the click still mark the change). Always plays a soft click, so the
   * breath change is audible even if the speech engine fails.
   */
  cue(word: string): void {
    if (!this.soundOn) return;
    this.click(word === 'In' ? 880 : 660);
    this.unstick();
    if (speechSynthesis.speaking || speechSynthesis.pending) return;
    this.utter(word, { rate: 1.1, volume: 0.85 }, false);
  }

  /** A 60 ms soft click at `freq` Hz. */
  private click(freq: number): void {
    this.audio ??= new AudioContext();
    if (this.audio.state === 'suspended') void this.audio.resume();
    const t = this.audio.currentTime;
    const osc = this.audio.createOscillator();
    const gain = this.audio.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.08, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    osc.connect(gain).connect(this.audio.destination);
    osc.start(t);
    osc.stop(t + 0.08);
  }

  /** Start the pacer tone. Call setTone() each frame while it runs. */
  toneOn(): void {
    if (!this.soundOn || this.osc) return;
    this.audio ??= new AudioContext();
    if (this.audio.state === 'suspended') void this.audio.resume();
    const osc = this.audio.createOscillator();
    const gain = this.audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = 220;
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.06, this.audio.currentTime, 0.2);
    osc.connect(gain).connect(this.audio.destination);
    osc.start();
    this.osc = osc;
    this.gain = gain;
  }

  /** value in [-1, 1]: -1 = fully out (low pitch), 1 = fully in (high pitch). */
  setTone(value: number): void {
    if (!this.osc || !this.audio) return;
    const f = 196 * Math.pow(2, (value + 1) / 2); // one octave, G3 to G4
    this.osc.frequency.setTargetAtTime(f, this.audio.currentTime, 0.05);
  }

  toneOff(): void {
    if (!this.osc || !this.audio || !this.gain) return;
    const osc = this.osc;
    this.gain.gain.setTargetAtTime(0, this.audio.currentTime, 0.1);
    setTimeout(() => {
      try {
        osc.stop();
      } catch {
        // Already stopped.
      }
    }, 400);
    this.osc = null;
    this.gain = null;
  }

  silence(): void {
    speechSynthesis.cancel();
    this.toneOff();
  }
}
