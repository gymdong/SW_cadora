import { describe, expect, it } from 'vitest';
import { computeAlerts } from './index';
import type { AlertInput } from './index';

const base: AlertInput = {
  viewerId: 'b', baseBranch: 'main',
  runs: [{ id: 'run-b', userId: 'b', active: true, title: '회원가입 API' }],
  files: [{ id: 'e1', userId: 'a', runId: null, relativePath: 'prisma/schema.prisma', category: 'db-schema', branch: 'feature/a' }],
};

describe('수신자별 충돌 경고', () => {
  it('다른 팀원의 스키마 변경을 작업 중인 수신자에게만 경고하고 중복 근거를 합친다', () => {
    const alerts = computeAlerts({ ...base, files: [...base.files, { ...base.files[0]!, id: 'e2' }] });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ key: 'db|a|prisma/schema.prisma', type: 'db', evidence: ['e1', 'e2'] });
    expect(computeAlerts({ ...base, viewerId: 'a' })).toEqual([]);
    expect(computeAlerts({ ...base, runs: [] })).toEqual([]);
  });
  it('환경 변경이 기준 브랜치에 있으면 재시작 조치를 제공한다', () => {
    const alerts = computeAlerts({ ...base, files: [{ ...base.files[0]!, category: 'infra', branch: 'main' }] });
    expect(alerts[0]?.actions).toContain('restart');
  });
  it('공유하지 않은 제목은 비교하지 않되 같은 폴더 변경은 감지한다', () => {
    const runs = [...base.runs, { id: 'run-a', userId: 'a', active: true, title: null }];
    expect(computeAlerts({ ...base, runs, files: [] })).toEqual([]);
    const files: AlertInput['files'] = [
      { id: 'e1', userId: 'a', runId: 'run-a', relativePath: 'src/api/a.ts', category: 'api', branch: 'a' },
      { id: 'e2', userId: 'b', runId: 'run-b', relativePath: 'src/api/b.ts', category: 'api', branch: 'b' },
    ];
    expect(computeAlerts({ ...base, runs, files })).toMatchObject([{ type: 'sim', evidence: ['e2', 'e1'] }]);
  });
});
