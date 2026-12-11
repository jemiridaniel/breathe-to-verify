import { describe, expect, it } from 'vitest';
import { bestLag, detrend, pearson, resample, std } from '../src/core/signal';
import { makePacedStep, pacerAt } from '../src/core/challenge';
import { seededRng } from '../src/core/random';

describe('signal helpers', () => {
  it('resample puts an irregular series on a grid and reports coverage', () => {
    const samples = Array.from({ length: 31 }, (_, i) => ({ t: i * 0.1, v: i * 0.1 }));
    const rs = resample(samples, 0, 3, 10, 1.0, 0);
    expect(rs.values.length).toBe(31);
    expect(rs.values[15]).toBeCloseTo(1.5, 5);
    expect(rs.coverage).toBe(1);
  });

  it('resample reports low coverage across a gap', () => {
    const samples = [
      { t: 0, v: 0 },
      { t: 0.1, v: 0 },
      { t: 5, v: 1 },
    ];
    const rs = resample(samples, 0, 5, 10);
    expect(rs.coverage).toBeLessThan(0.5);
  });

  it('detrend removes a straight line', () => {
    const line = Array.from({ length: 50 }, (_, i) => 3 + 0.2 * i);
    expect(std(detrend(line))).toBeLessThan(1e-9);
  });

  it('pearson is 1 for identical series and -1 for mirrored ones', () => {
    const a = [1, 2, 3, 2, 1, 0];
    expect(pearson(a, a)).toBeCloseTo(1, 9);
    expect(pearson(a, a.map((x) => -x))).toBeCloseTo(-1, 9);
  });

  it('bestLag finds the delay of a shifted copy', () => {
    const expected = Array.from({ length: 100 }, (_, i) => Math.sin(i / 6));
    const observed = [...new Array(12).fill(0), ...expected, ...new Array(20).fill(0)];
    const { r, lag } = bestLag(observed, expected, 25);
    expect(lag).toBe(12);
    expect(r).toBeGreaterThan(0.99);
  });
});

describe('pacer', () => {
  it('rises over each inhale and falls over each exhale', () => {
    const step = makePacedStep(seededRng(1), 3);
    const b = step.breaths[0];
    expect(pacerAt(step, 0).value).toBeCloseTo(-1, 6);
    expect(pacerAt(step, b.inhale - 1e-6).value).toBeCloseTo(1, 3);
    expect(pacerAt(step, b.inhale / 2).phase).toBe('inhale');
    expect(pacerAt(step, b.inhale + b.exhale / 2).phase).toBe('exhale');
    expect(pacerAt(step, step.duration + 1).phase).toBe('done');
  });

  it('gives every session a different rhythm', () => {
    const a = makePacedStep(seededRng(1), 6);
    const b = makePacedStep(seededRng(2), 6);
    expect(a.breaths).not.toEqual(b.breaths);
  });
});
