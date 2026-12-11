// Live signal source: the SmartSpectra renderer SDK.
//
// Requests chest/abdomen breathing traces, breathing rate and pulse rate.
// The SDK emits windowed metric slices; we append the new upper (chest)
// trace samples and forward them to the session.

import {
  MetricType,
  ProcessingStatus,
  SmartSpectraSDK,
  SmartSpectraErrorCode,
  ValidationCode,
  breathingMetrics,
} from '@smartspectra/node-sdk/renderer';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import type { Sample } from '../../core/signal';
import type { SignalSource, SourceHandlers } from './types';

/** Spoken framing guidance for each SDK validation code. */
const GUIDANCE: Record<number, string> = {
  [ValidationCode.kOk]: 'I can see you clearly.',
  [ValidationCode.kNoFaceFound]: 'I cannot find your face. Face the screen.',
  [ValidationCode.kMultipleFacesFound]: 'I can see more than one person. Only one person, please.',
  [ValidationCode.kFaceNotCentered]: 'Move to the middle of the camera view.',
  [ValidationCode.kFaceSizeOutOfRange]: 'Adjust your distance from the camera.',
  [ValidationCode.kTooDark]: 'It is too dark. Add some light in front of you.',
  [ValidationCode.kTooBright]: 'It is too bright. Move away from direct light.',
  [ValidationCode.kChestNotVisible]: 'Move back a little so I can see your shoulders and chest.',
  [ValidationCode.kCameraTuning]: 'Adjusting the camera. Hold still.',
  [ValidationCode.kFrameRateTooLow]: 'The camera is running slowly. Close other apps if you can.',
  [ValidationCode.kExcessiveMotion]: 'Please hold still.',
  [ValidationCode.kFaceTooClose]: 'Move back a little.',
  [ValidationCode.kFaceTooFar]: 'Move a little closer.',
  [ValidationCode.kFaceTooHigh]: 'Lower the camera, or sit up a little less.',
  [ValidationCode.kFaceTooLow]: 'Raise the camera, or sit up a little.',
  [ValidationCode.kFaceNotForward]: 'Face the screen directly.',
};

/**
 * Errors that leave the SDK unable to measure this session. They end the
 * session with an error screen (with Try again), whether or not the SDK
 * marks them retryable. Anything else is a transient warning.
 */
const SESSION_ENDING = new Set<number>([
  SmartSpectraErrorCode.kAuthenticationFailed,
  SmartSpectraErrorCode.kCreditExhausted,
  SmartSpectraErrorCode.kNetworkError,
  SmartSpectraErrorCode.kServerError,
  SmartSpectraErrorCode.kInputUnavailable,
  SmartSpectraErrorCode.kProcessingFailed,
  SmartSpectraErrorCode.kConfigurationFailed,
  SmartSpectraErrorCode.kSustainedLowFrameRate,
]);

const ERROR_TEXT: Record<number, string> = {
  [SmartSpectraErrorCode.kAuthenticationFailed]: 'The API key was rejected. Check SMARTSPECTRA_API_KEY in your .env file.',
  [SmartSpectraErrorCode.kCreditExhausted]: 'This API key has run out of credit.',
  [SmartSpectraErrorCode.kNetworkError]: 'Could not reach the SmartSpectra service to check the API key. Check your internet connection.',
  [SmartSpectraErrorCode.kServerError]: 'The SmartSpectra service returned an error. Try again in a moment.',
  [SmartSpectraErrorCode.kInputUnavailable]: 'The camera is unavailable. Close other apps using it and try again.',
  [SmartSpectraErrorCode.kSustainedLowFrameRate]: 'The camera frame rate stayed too low.',
};

type TsLike = number | { toNumber(): number } | null | undefined;
const tsToSeconds = (ts: TsLike): number =>
  ts == null ? 0 : (typeof ts === 'number' ? ts : ts.toNumber()) / 1_000_000;

export class SdkSource implements SignalSource {
  readonly kind = 'live' as const;
  private sdk: SmartSpectraSDK | null = null;
  private lastT = -Infinity;
  private withPulse = true;

  constructor(private apiKey: string) {}

  async start(h: SourceHandlers): Promise<void> {
    if (!this.apiKey) {
      h.onError('No API key found. Add SMARTSPECTRA_API_KEY to the .env file, then restart.', true);
      return;
    }
    this.lastT = -Infinity;
    this.sdk = this.build(h);
    await this.sdk.start();
  }

  private build(h: SourceHandlers): SmartSpectraSDK {
    const requestedMetrics = [...breathingMetrics];
    if (this.withPulse) requestedMetrics.push(MetricType.PULSE_RATE);

    const sdk = new SmartSpectraSDK({
      apiKey: this.apiKey,
      requestedMetrics,
      // Session summaries are telemetry; this app opts out. The SDK still
      // contacts Presage to authenticate the API key.
      enableTelemetry: false,
    });

    sdk.on('streamAvailable', (stream) => h.onStream(stream));

    sdk.on('validationStatus', (code, timestampUs) => {
      h.onValidation({
        t: timestampUs / 1_000_000,
        ok: code === ValidationCode.kOk,
        code,
        message: GUIDANCE[code] ?? 'Adjusting.',
      });
    });

    sdk.on('metrics', (buf) => {
      let m;
      try {
        m = decodeMetrics(buf);
      } catch {
        return;
      }
      const trace = m.breathing?.upperTrace ?? [];
      const fresh: Sample[] = [];
      for (const s of trace) {
        const t = tsToSeconds(s.timestamp as TsLike);
        if (t > this.lastT && typeof s.value === 'number') {
          fresh.push({ t, v: s.value });
          this.lastT = t;
        }
      }
      if (fresh.length) h.onSamples(fresh);

      const br = m.breathing?.rate;
      if (br && br.length) {
        const v = br[br.length - 1].value;
        if (typeof v === 'number' && v > 0) h.onBreathingRate(v);
      }
      const pr = m.cardio?.pulseRate;
      if (pr && pr.length) {
        const v = pr[pr.length - 1].value;
        if (typeof v === 'number' && v > 0) h.onPulse(v);
      }
    });

    sdk.on('error', async (code, message, retryable) => {
      if (code === SmartSpectraErrorCode.kMetricNotAuthorized && this.withPulse) {
        // This key cannot read pulse. Restart with breathing only.
        this.withPulse = false;
        await this.stop();
        this.sdk = this.build(h);
        await this.sdk.start();
        return;
      }
      const fatal = SESSION_ENDING.has(code) || !retryable;
      if (fatal || ERROR_TEXT[code]) h.onError(ERROR_TEXT[code] ?? `SmartSpectra error ${code}: ${message}`, fatal);
      else console.warn(`[btv] SmartSpectra warning ${code}: ${message}`);
    });

    sdk.on('processingStatus', (status) => {
      if (status === ProcessingStatus.kError) {
        h.onError('The measurement stopped unexpectedly. Try again.', true);
      }
    });

    return sdk;
  }

  async stop(): Promise<void> {
    const sdk = this.sdk;
    this.sdk = null;
    if (!sdk) return;
    try {
      await sdk.stop();
    } catch {
      // Already stopped.
    }
    try {
      sdk.destroy();
    } catch {
      // Already destroyed.
    }
  }
}
