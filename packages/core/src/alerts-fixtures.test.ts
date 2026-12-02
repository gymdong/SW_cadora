import { describe, expect, it } from 'vitest';
import cases from '../fixtures/alerts.json';
import { computeAlerts } from './index';
import type { AlertInput } from './index';

describe('서버와 공유하는 경고 사례', () => {
  it.each(cases)('$name', ({ input, expected }) => {
    expect(computeAlerts(input as AlertInput)).toEqual(expected);
  });
});
