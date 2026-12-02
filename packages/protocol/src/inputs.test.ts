import { describe, expect, it } from 'vitest';
import { configHistoryLimitSchema, eventLimitSchema, taskTitleSchema, workspaceNameSchema } from './index';

describe('입력과 목록 제한', () => {
  it('이름은 공백을 제거하고 코드 포인트 기준으로 센다', () => {
    expect(workspaceNameSchema.parse('  프로젝트  ')).toBe('프로젝트');
    expect(workspaceNameSchema.safeParse(' ').success).toBe(false);
    expect(workspaceNameSchema.safeParse('😀'.repeat(100)).success).toBe(true);
    expect(workspaceNameSchema.safeParse('😀'.repeat(101)).success).toBe(false);
    expect(taskTitleSchema.safeParse('가'.repeat(201)).success).toBe(false);
  });
  it('기본값과 상한을 적용하며 빈 값과 부동 소수를 거부한다', () => {
    expect(eventLimitSchema.parse(undefined)).toBe(100);
    expect(configHistoryLimitSchema.parse(undefined)).toBe(20);
    expect(eventLimitSchema.parse('500')).toBe(500);
    for (const value of ['', '0', '501', '1.0', '-1', ' 1']) expect(eventLimitSchema.safeParse(value).success).toBe(false);
    expect(configHistoryLimitSchema.safeParse('101').success).toBe(false);
  });
});
