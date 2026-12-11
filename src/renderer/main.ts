// Breathe to Verify: renderer app.
//
// Flow: consent -> framing -> session (baseline, rhythm, hold or second
// rhythm) -> verdict. Every instruction is spoken and captioned. All data
// lives in memory and is cleared when a session ends.

import { HoldStep, PacedStep, SessionPlan, pacerAt, planDuration, planSession } from '../core/challenge';
import { freshSeed, seededRng } from '../core/random';
import {
  DEFAULT_THRESHOLDS,
  HoldResult,
  PacedResult,
  SessionResult,
  Timeline,
  ValidationEvent,
  scoreSession,
} from '../core/scorer';
import type { Scenario } from '../core/simulate';
import type { Sample } from '../core/signal';
import { drawSeries } from './chart';
import { SdkSource } from './sources/sdk';
import { SimSource } from './sources/sim';
import type { SignalSource, SourceHandlers } from './sources/types';
import { Voice } from './voice';

declare global {
  interface Window {
    btv: { getConfig(): Promise<{ apiKey: string; simulate: boolean; simulateScenario: string }> };
  }
}

// ---------- DOM ----------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const screens = ['consent', 'framing', 'session', 'verdict', 'error'] as const;
type ScreenName = (typeof screens)[number];

function show(name: ScreenName) {
  for (const s of screens) $(`screen-${s}`).hidden = s !== name;
  document.querySelector('main')!.scrollTop = 0;
  $('btn-stop').hidden = !(name === 'framing' || name === 'session');
  const heading = $(`screen-${name}`).querySelector('h1');
  if (heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus();
  }
}

const caption = $('caption');
const voice = new Voice((text) => (caption.textContent = text));

// ---------- state ----------
const now = () => Date.now() / 1000;
let source: SignalSource | null = null;
let samples: Sample[] = [];
let validation: ValidationEvent[] = [];
let pulse: number | null = null;
let breathingRate: number | null = null;
let lastValidation = { ok: false, message: '', since: now() };
let judge = false;
let runId = 0; // bumps on every stop so stale timers exit
let config = { apiKey: '', simulate: false, simulateScenario: 'live' };

function clearData() {
  samples = [];
  validation = [];
  pulse = null;
  breathingRate = null;
  lastValidation = { ok: false, message: '', since: now() };
}

// ---------- header toggles ----------
function setSound(on: boolean) {
  voice.soundOn = on;
  if (!on) voice.silence();
  const b = $('btn-sound');
  b.textContent = `Sound: ${on ? 'on' : 'off'}`;
  b.setAttribute('aria-pressed', String(on));
}
function setJudge(on: boolean) {
  judge = on;
  const b = $('btn-judge');
  b.textContent = `Judge mode: ${on ? 'on' : 'off'}`;
  b.setAttribute('aria-pressed', String(on));
  $('judge-live').hidden = !on;
  $('judge-verdict').hidden = !on;
}
$('btn-sound').addEventListener('click', () => setSound(!voice.soundOn));
$('btn-judge').addEventListener('click', () => setJudge(!judge));
document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === 'Escape') void stopAll('Stopped. Nothing was saved.');
  if (e.key === 'j' || e.key === 'J') setJudge(!judge);
  if (e.key === 'm' || e.key === 'M') setSound(!voice.soundOn);
});

// ---------- source wiring ----------
function handlers(): SourceHandlers {
  return {
    onSamples: (s) => {
      for (const x of s) samples.push(x);
    },
    onBreathingRate: (bpm) => (breathingRate = bpm),
    onPulse: (bpm) => (pulse = bpm),
    onValidation: (u) => {
      validation.push({ t: u.t, ok: u.ok });
      if (u.ok !== lastValidation.ok || u.message !== lastValidation.message) {
        lastValidation = { ok: u.ok, message: u.message, since: now() };
      }
    },
    onStream: (stream) => {
      const video = $<HTMLVideoElement>('preview');
      $('no-video').hidden = !!stream;
      video.srcObject = stream;
      if (stream) void video.play().catch(() => {});
    },
    onError: (message, fatal) => {
      if (fatal) void fail(message);
      else voice.say(message);
    },
  };
}

let failing = false;
async function fail(message: string) {
  if (failing || $('screen-error').hidden === false) return;
  failing = true;
  await stopSource();
  failing = false;
  voice.say(message);
  $('error-text').textContent = message;
  show('error');
}

async function stopSource() {
  runId++;
  voice.silence();
  const s = source;
  source = null;
  if (s) await s.stop();
  $<HTMLVideoElement>('preview').srcObject = null;
}

async function stopAll(message: string) {
  if (!source) return;
  await stopSource();
  clearData();
  voice.say(message);
  show('consent');
}
$('btn-stop').addEventListener('click', () => void stopAll('Stopped. Nothing was saved.'));

// ---------- 1. consent ----------
$('btn-start').addEventListener('click', () => void beginFraming());
$('btn-again').addEventListener('click', () => void beginFraming());
$('btn-done').addEventListener('click', () => {
  clearData();
  voice.say('Done. Nothing was saved.');
  show('consent');
});
$('btn-error-back').addEventListener('click', () => show('consent'));
$('btn-error-retry').addEventListener('click', () => void beginFraming());

// ---------- 2. framing ----------
async function beginFraming() {
  await stopSource();
  clearData();
  show('framing');
  const myRun = runId;
  source = config.simulate ? new SimSource(config.simulateScenario as Scenario) : new SdkSource(config.apiKey);
  voice.say('Starting the camera. Sit about an arm\'s length away, with your head and shoulders in view.');
  try {
    await source.start(handlers());
  } catch (err) {
    await fail(`Could not start the camera: ${(err as Error).message}`);
    return;
  }

  let spokenMessage = '';
  let spokenAt = 0;
  const hint = $('framing-hint');
  const meter = $('framing-meter');
  const preview = document.querySelector('.preview')!;
  const startedAt = now();

  const tick = () => {
    if (myRun !== runId) return;
    const t = now();
    const recentData = samples.length > 0 && t - samples[samples.length - 1].t < 3;
    const okFor = lastValidation.ok ? t - lastValidation.since : 0;
    const ready = okFor >= 2 && recentData;

    hint.textContent = lastValidation.message || 'Looking for you...';
    preview.classList.toggle('ok', lastValidation.ok);
    meter.style.width = `${Math.min(100, (okFor / 2) * 100)}%`;

    // Speak guidance when it changes, and repeat it every 8 s if stuck.
    const msg = lastValidation.message;
    if (msg && !lastValidation.ok && (msg !== spokenMessage ? t - spokenAt > 3.5 : t - spokenAt > 8)) {
      voice.say(msg);
      spokenMessage = msg;
      spokenAt = t;
    }

    if (ready) {
      void runSession(myRun);
      return;
    }
    if (t - startedAt > 90) {
      void fail('I could not get a clear view in time. Check the lighting and your position, then try again.');
      return;
    }
    setTimeout(tick, 150);
  };
  tick();
}

// ---------- 3. session ----------
interface Announcement {
  at: number;
  text: string;
  done?: boolean;
}

function stepLabel(plan: SessionPlan, i: number): string {
  const step = plan.steps[i];
  if (step.kind === 'hold') return 'Breath hold';
  return plan.steps.slice(0, i).some((s) => s.kind === 'paced') ? 'Second rhythm' : 'Follow the rhythm';
}

async function runSession(myRun: number) {
  show('session');
  const seed = freshSeed();
  const includeHold = !$<HTMLInputElement>('opt-no-hold').checked;
  const plan = planSession(seededRng(seed), seed, { includeHold });

  // Give the first announcement a moment before the baseline clock starts.
  const t0 = now() + 1;
  const stepStarts: number[] = [];
  let acc = t0 + plan.baseline;
  for (const s of plan.steps) {
    stepStarts.push(acc);
    acc += s.duration;
  }
  const timeline: Timeline = { baselineStart: t0, stepStarts };
  const end = acc;
  source?.setSession?.(plan, timeline);

  // Spoken instructions, timed so they finish before each part starts.
  const anns: Announcement[] = [{ at: t0 - 1, text: 'Good, I can see you. Breathe normally for a few seconds.' }];
  plan.steps.forEach((step, i) => {
    const start = stepStarts[i];
    if (step.kind === 'paced') {
      const second = i > 0 && plan.steps[i - 1].kind === 'paced';
      anns.push({
        at: start - 5,
        text: second
          ? 'One more rhythm. Follow the tone again.'
          : 'Now follow the tone. Breathe in as it rises, and out as it falls.',
      });
    } else {
      anns.push({ at: start, text: 'Breathe normally. When I say hold, hold your breath.' });
      anns.push({ at: start + step.leadIn, text: 'Hold your breath.' });
      anns.push({ at: start + step.leadIn + step.hold, text: 'Breathe again.' });
    }
  });

  const pacer = $('pacer');
  const title = $('phase-title');
  const sub = $('phase-sub');
  const progress = $('progress');
  const label = $('step-label');
  const canvas = $<HTMLCanvasElement>('live-trace');
  const judgeLive = $('judge-live');
  let lastPhase = '';
  let toneRunning = false;
  let lostSince: number | null = null;

  const frame = () => {
    if (myRun !== runId) return;
    const t = now();

    for (const a of anns) {
      if (!a.done && t >= a.at) {
        a.done = true;
        voice.say(a.text);
      }
    }

    // Which part are we in?
    let i = -1;
    for (let k = 0; k < plan.steps.length; k++) if (t >= stepStarts[k]) i = k;
    const step = i >= 0 ? plan.steps[i] : null;
    const local = step ? t - stepStarts[i] : t - t0;

    let scale = 0.55;
    let cls = 'rest';
    if (t < t0 + plan.baseline || !step) {
      title.textContent = 'Breathe normally';
      sub.textContent = t < t0 ? 'Getting ready' : `${Math.ceil(t0 + plan.baseline - t)} s`;
      label.textContent = 'Baseline';
    } else if (step.kind === 'paced') {
      const p = pacerAt(step as PacedStep, local);
      scale = 0.55 + 0.4 * ((p.value + 1) / 2);
      cls = '';
      if (!toneRunning) {
        voice.toneOn();
        toneRunning = true;
      }
      voice.setTone(p.value);
      title.textContent = p.phase === 'inhale' ? 'Breathe in' : 'Breathe out';
      sub.textContent = `Breath ${Math.min(p.breath + 1, (step as PacedStep).breaths.length)} of ${(step as PacedStep).breaths.length}`;
      label.textContent = stepLabel(plan, i);
      // Short spoken cue at each phase change, unless an instruction is still playing.
      // Spoken cue at each phase change; the voice skips it (but still clicks)
      // if an instruction is still playing.
      const phaseKey = `${i}-${p.breath}-${p.phase}`;
      if (phaseKey !== lastPhase && p.phase !== 'done') voice.cue(p.phase === 'inhale' ? 'In' : 'Out');
      lastPhase = phaseKey;
    } else {
      const h = step as HoldStep;
      if (toneRunning) {
        voice.toneOff();
        toneRunning = false;
      }
      label.textContent = 'Breath hold';
      if (local < h.leadIn) {
        title.textContent = 'Breathe normally';
        sub.textContent = 'Wait for the word "hold"';
      } else if (local < h.leadIn + h.hold) {
        cls = 'hold';
        scale = 0.85;
        title.textContent = 'Hold your breath';
        sub.textContent = `${Math.ceil(h.leadIn + h.hold - local)} s`;
      } else {
        title.textContent = 'Breathe normally';
        sub.textContent = 'Almost done';
      }
    }
    // A paced step that has finished but is followed by a hold.
    if (step && step.kind === 'paced' && local >= step.duration && toneRunning) {
      voice.toneOff();
      toneRunning = false;
    }

    pacer.className = `pacer ${cls}`;
    pacer.style.transform = `scale(${scale.toFixed(3)})`;
    progress.style.width = `${Math.min(100, ((t - t0) / planDuration(plan)) * 100)}%`;

    // Live trace: last 20 seconds, lightly smoothed for display only.
    const recent = samples.filter((s) => s.t > t - 20).map((s) => s.v);
    const smooth = recent.map((_, k) => {
      const a = Math.max(0, k - 4);
      let sum = 0;
      for (let q = a; q <= k; q++) sum += recent[q];
      return sum / (k - a + 1);
    });
    drawSeries(canvas, [{ values: smooth, color: '#5ec8b8' }]);

    if (judge) {
      const rate = samples.length > 1 ? samples.filter((s) => s.t > t - 5).length / 5 : 0;
      judgeLive.textContent = [
        `source        ${source?.kind ?? '-'}`,
        `framing       ${lastValidation.ok ? 'OK' : lastValidation.message}`,
        `trace samples ${samples.length} (${rate.toFixed(0)}/s)`,
        `breathing     ${breathingRate ? breathingRate.toFixed(1) + ' /min' : '-'}`,
        `pulse         ${pulse ? pulse.toFixed(0) + ' bpm' : '-'}`,
        `seed          ${seed}`,
        `voice         ${voice.status}`,
      ].join('\n');
    }

    // Lost the person for too long: stop early and ask for a retry.
    if (!lastValidation.ok) lostSince ??= t;
    else lostSince = null;
    if (lostSince !== null && t - lostSince > 6 && t > t0) {
      voice.toneOff();
      void finish(plan, timeline, seed, myRun, 'I lost sight of you for a few seconds.');
      return;
    }

    if (t >= end) {
      voice.toneOff();
      void finish(plan, timeline, seed, myRun);
      return;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

async function finish(plan: SessionPlan, timeline: Timeline, seed: number, myRun: number, abortReason?: string) {
  const pacer = $('pacer');
  pacer.className = 'pacer rest';
  pacer.style.transform = 'scale(0.55)';
  $('phase-title').textContent = 'Checking...';
  $('phase-sub').textContent = '';
  voice.say(abortReason ?? 'Thank you. Checking your result.');

  // The SDK reports samples with a short processing delay: wait until the
  // trace covers the whole session (plus the allowed lag), up to 10 s.
  const needed = timeline.stepStarts[plan.steps.length - 1] + plan.steps[plan.steps.length - 1].duration + DEFAULT_THRESHOLDS.maxLagSec + 0.3;
  const waitUntil = now() + 10;
  while (!abortReason && now() < waitUntil && (samples.length === 0 || samples[samples.length - 1].t < needed)) {
    await new Promise((r) => setTimeout(r, 200));
    if (myRun !== runId) return;
  }
  if (myRun !== runId) return;

  const result = scoreSession(plan, timeline, samples, validation);
  if (abortReason) {
    result.verdict = 'retry';
    result.confidence = 0;
  }
  const sampleCount = samples.length;
  const wasSimulated = source?.kind === 'simulated';
  await stopSource();
  renderVerdict(result, plan, seed, sampleCount, wasSimulated, abortReason);
  clearData();
}

// ---------- 4. verdict ----------
function renderVerdict(
  r: SessionResult,
  plan: SessionPlan,
  seed: number,
  sampleCount: number,
  simulated: boolean,
  abortReason?: string,
) {
  show('verdict');
  const head = $('verdict-head');
  head.className = `verdict-head ${r.verdict}`;
  const title = {
    verified: 'Live person verified',
    not_verified: 'Could not verify',
    retry: "Let's try that again",
  }[r.verdict];
  const subText = {
    verified: `Your breathing followed this session's random prompts. Confidence ${Math.round(r.confidence * 100)}%.`,
    not_verified: "The breathing I saw did not follow this session's prompts.",
    retry: abortReason ?? 'I did not get a clear enough signal to decide. Check the lighting and stay in view.',
  }[r.verdict];
  $('verdict-title').textContent = simulated ? `${title} (simulated)` : title;
  $('verdict-sub').textContent = subText;
  voice.say(`${title}. ${subText}`);

  const list = $('verdict-steps');
  list.innerHTML = '';
  const addItem = (name: string, status: string, reason: string) => {
    const li = document.createElement('li');
    const s = document.createElement('span');
    s.className = status;
    s.textContent = { pass: 'Passed', fail: 'Failed', retry: 'Unclear' }[status] ?? status;
    li.append(`${name}: `, s, ` - ${reason}`);
    list.append(li);
  };
  addItem('Baseline', r.baseline.status, r.baseline.reason);
  r.steps.forEach((s, i) => addItem(stepLabel(plan, i), s.status, s.reason));

  // Charts: expected rhythm vs your trace; hold window shaded.
  const charts = $('verdict-charts');
  charts.innerHTML = '';
  r.steps.forEach((s, i) => {
    const box = document.createElement('div');
    box.className = 'chart';
    const lab = document.createElement('div');
    lab.className = 'panel-label';
    lab.textContent = stepLabel(plan, i);
    const canvas = document.createElement('canvas');
    const legend = document.createElement('div');
    legend.className = 'legend';
    box.append(lab, canvas, legend);
    charts.append(box);
    requestAnimationFrame(() => {
      if (s.kind === 'paced') {
        const p = s as PacedResult;
        drawSeries(canvas, [
          { values: p.expected, color: '#f0b45a', dashed: true },
          { values: p.observed, color: '#5ec8b8' },
        ]);
        legend.innerHTML = '<span><i style="background:#f0b45a"></i>Prompt</span><span><i style="background:#5ec8b8"></i>Your breathing</span>';
      } else {
        const h = s as HoldResult;
        drawSeries(canvas, [{ values: h.observed, color: '#5ec8b8' }], [
          { from: h.holdFrom, to: h.holdTo, color: 'rgba(240,180,90,0.18)', label: 'Hold' },
        ]);
        legend.innerHTML = '<span><i style="background:#5ec8b8"></i>Your breathing</span><span><i style="background:rgba(240,180,90,0.6)"></i>Hold window</span>';
      }
    });
  });

  const lines = [
    `verdict        ${r.verdict}${simulated ? ' (SIMULATED SOURCE)' : ''}`,
    `confidence     ${r.confidence.toFixed(2)}`,
    `seed           ${seed}`,
    `trace samples  ${sampleCount}`,
    `baseline       coverage ${r.baseline.coverage.toFixed(2)}, framing OK ${r.baseline.validOk.toFixed(2)}, rest std ${r.baseline.restStd.toFixed(4)}`,
  ];
  r.steps.forEach((s, i) => {
    if (s.kind === 'paced') {
      const p = s as PacedResult;
      lines.push(
        `step ${i + 1} paced   r ${p.r.toFixed(2)} (min ${r.thresholds.minCorr}), weakest half ${p.halfR.toFixed(2)} (min ${r.thresholds.minHalfCorr}), delay ${p.lagSec.toFixed(1)} s, coverage ${p.coverage.toFixed(2)}`,
      );
    } else {
      const h = s as HoldResult;
      lines.push(
        `step ${i + 1} hold    reaction ${h.delaySec.toFixed(1)} s, pre ${h.preRatio.toFixed(2)} (min ${r.thresholds.preMinRatio}), hold ${h.holdRatio.toFixed(2)} (max ${r.thresholds.holdMaxRatio}), recovery ${h.recoveryRatio.toFixed(2)} (min ${r.thresholds.recoveryMinRatio}), coverage ${h.coverage.toFixed(2)}`,
      );
    }
  });
  $('judge-verdict').textContent = lines.join('\n');
}

// ---------- boot ----------
(async () => {
  config = await window.btv.getConfig();
  $('sim-badge').hidden = !config.simulate;
  $('no-video').textContent = config.simulate ? 'Simulator: no camera in use' : 'Waiting for the camera...';
  if (!config.simulate && !config.apiKey) {
    $('screen-consent')
      .querySelector('.lead')!
      .insertAdjacentHTML(
        'afterend',
        '<p class="badge badge-warn" style="display:inline-block">No API key found. Add SMARTSPECTRA_API_KEY to .env, or run <code>npm run simulate</code>.</p>',
      );
  }
  setJudge(false);
  show('consent');
})();
