# Breathe to Verify

**A heartbeat can be replayed. A breath on command cannot.**

Breathe to Verify is a liveness check built on the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com/). It proves a real, present person is in front of the camera by giving them a random breathing rhythm, spoken aloud, and checking that their chest movement follows it in real time. A printed photo, a replayed video or a pre-recorded deepfake cannot follow a rhythm that did not exist when it was recorded.

It is designed for people that blink-smile-turn liveness checks leave out: every instruction is spoken and captioned, framing is guided by voice, and nothing needs to be seen or done with the face.

> Prototype. This is one liveness layer, not a full KYC system, and not deepfake-proof. See [Limits](#limits).

## How it works

1. **Framing.** The SDK's validation status drives spoken guidance ("move back a little so I can see your shoulders"). The session starts once the person has been in view for two seconds.
2. **Baseline (10 s).** Normal breathing. Records how much the chest trace moves at rest.
3. **Random rhythm (6 breaths).** A tone rises and falls, with the spoken cues "In" and "Out". Every inhale and exhale has its own random length (1.5 to 4.5 s in, 2 to 6 s out), chosen fresh each session.
4. **Breath hold, or a second rhythm.** After a random lead-in (3 to 9 s) the voice says "Hold your breath" for 6 s, then "Breathe again". People who cannot or would rather not hold their breath tick a box on the first screen and get a second random rhythm instead.
5. **Verdict.** Spoken and shown, with the prompt drawn over the person's breathing trace.

### Scoring

All logic is in [`src/core/scorer.ts`](src/core/scorer.ts); every threshold is in `DEFAULT_THRESHOLDS`.

| Check | Rule (default) |
| --- | --- |
| Rhythm match | Correlation between the chest trace and the prompt ≥ 0.70, in the direction the SDK's trace moves (down on an inhale), at the best delay between 0 and 5 s (real sessions show about 2.5 s or more: reaction time plus the SDK's smoothing) |
| Rhythm, both halves | Each half of the rhythm must also match (≥ 0.60) at that same delay, so a rhythm that lines up by chance for part of the window fails |
| Not frozen before the cue | Movement in the 3.5 s before "hold" ≥ 0.10 × baseline (a low floor: people breathe shallowly after the paced rhythm, so this only catches a frozen trace) |
| Hold | Movement from 1.5 s after the cue to 1 s before release ≤ 0.30 × baseline. People react to the spoken cues faster than to the tone, so the hold step searches its own reaction delay (0.5 to 2 s) |
| Recovery | Movement after release ≥ 0.50 × baseline |
| Signal quality | ≥ 80% trace coverage and ≥ 70% "framing OK" reports in each window, otherwise the verdict is **retry**, never a false pass or fail |

The trace is the SDK's chest breathing trace (`breathing.upperTrace`). In every real session it moved down on an inhale, so the match requires that direction (`traceSign: -1`). Allowing either direction let a mismatched rhythm line up upside down at the wrong delay.

### Simulated results

`npm test` runs the scorer against modelled traces (100 seeded sessions per case):

| Case | Verified |
| --- | --- |
| Person following the prompts | ≥ 95% (about 99% in the model) |
| Replay of natural breathing | ≤ 2% (0 to 0.3% in the model) |
| Replay of someone doing a *different* session | ≤ 8% (about 1 to 3% in the model) |
| Still photo | 0% |

These are models, not measurements. Real thresholds must be tuned on real SmartSpectra recordings: record genuine and attack sessions, read the numbers in judge mode, and adjust `DEFAULT_THRESHOLDS`.

## Requirements

- macOS on Apple Silicon, Windows x64, or Linux x64/arm64 (glibc 2.35+). These are the SDK's supported platforms.
- Node.js 20 or newer (22 or 24 recommended).
- A webcam and a SmartSpectra API key from [physiology.presagetech.com](https://physiology.presagetech.com/).

## Setup

```bash
git clone https://github.com/jemiridaniel/breathe-to-verify
cd breathe-to-verify
npm install
cp .env.example .env        # then paste your key after SMARTSPECTRA_API_KEY=
npm start
```

`npm install` downloads the SDK's native runtime for every platform (a few hundred MB). On macOS, allow camera access when asked.

### Try it without a camera

```bash
npm run simulate                         # a cooperative simulated person
BTV_SCENARIO=replay npm run simulate     # a simulated replay attack
```

The simulator is labelled on screen and never used for a real check.

### Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Activate the focused button |
| Escape | Stop and discard everything |
| J | Judge mode: show the numbers behind the verdict |
| M | Sound on or off |

### Tests and checks

```bash
npm test          # unit + simulation tests (vitest)
npm run typecheck
```

### Packaging

```bash
npm run dist:mac   # Apple Silicon .dmg
npm run dist:win   # Windows installer
```

## Consent and data handling

- **Consent:** the camera starts only after the person reads or hears what is measured and presses "Start the camera". Escape or Stop ends the session at any point.
- **Storage:** no video frames are stored or sent by this app. The breathing trace, validation reports and verdict live in memory and are cleared when the session ends or the app closes.
- **SDK telemetry:** the app sets `enableTelemetry: false`, which turns off the SDK's session summaries and readiness reports. The SDK still contacts Presage to authenticate the API key. Per the SDK documentation, telemetry never includes raw frames or measured vitals.
- **API key:** read from `.env` in the main process and passed to the renderer only when a session starts; it is not compiled into the app's code.
- **Permissions:** the window grants camera-only access to its own bundled page; microphone and all other permissions are denied, and navigation away from the app is blocked.
- **Not medical:** no health claims, no diagnosis. Pulse and breathing rate are shown in judge mode for transparency only.

## Limits

- A real-time deepfake driven by an attacker who hears the prompts and breathes along could pass. This raises the cost of an attack; it does not end it.
- Uneven lighting, flicker and movement reduce signal quality. The app asks for a retry instead of guessing.
- The shoulders and upper chest must be in view; a laptop camera works best about an arm's length away.
- Thresholds are tuned on simulated data until real recordings replace them.

## Project structure

```text
main.js                    Electron main: window, permissions, SDK IPC, config
src/preload.ts             SmartSpectra preload bridge + config call (bundled)
src/core/                  Pure TypeScript, no DOM: tested with vitest
  challenge.ts             Random session plans and the pacer waveform
  signal.ts                Resampling, detrending, correlation
  scorer.ts                Baseline, rhythm and hold checks, verdict
  simulate.ts              Modelled traces for tests and the simulator
src/renderer/
  main.ts                  Screens and session flow
  sources/sdk.ts           Live SmartSpectra source (breathing trace, rate, pulse, validation)
  sources/sim.ts           Offline simulator source
  voice.ts                 Speech, captions and the pacer tone
  chart.ts                 Canvas charts
test/                      Unit and simulation tests
```

## License

Code in this repository: MIT. The SmartSpectra SDK is licensed separately by Presage Technologies; see `node_modules/@smartspectra/node-sdk/LICENSE`.
