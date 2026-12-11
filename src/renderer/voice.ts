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

  /** Show the caption and, if sound is on, speak it. */
  say(text: string, interrupt = true): void {
    this.caption(text);
    if (!this.soundOn) return;
    if (interrupt) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.rate = 1.0;
    speechSynthesis.speak(u);
  }

  /** A short word spoken over the tone, e.g. "In" / "Out". No caption change. */
  cue(word: string): void {
    if (!this.soundOn) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(word);
    if (this.voice) u.voice = this.voice;
    u.rate = 1.1;
    u.volume = 0.8;
    speechSynthesis.speak(u);
  }

  /** Start the pacer tone. Call setTone() each frame while it runs. */
  toneOn(): void {
    if (!this.soundOn || this.osc) return;
    this.audio ??= new AudioContext();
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
