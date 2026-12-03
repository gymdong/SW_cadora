import { describe, expect, it } from 'vitest';
import cases from '../fixtures/team-events.json';
import { teamEventSchema } from './index';

describe('서버와 공유하는 팀 이벤트 계약', () => {
  it.each(cases)('$name', ({ event, valid }) => {
    expect(teamEventSchema.safeParse(event).success).toBe(valid);
  });
});
