import type { Category } from './classify';
import { dirKey } from './paths';
import { titleSimilarity } from './text';

export interface RuleRun { id: string; userId: string; active: boolean; title: string | null; startEventId?: string | null }
export interface RuleFile { id: string; userId: string; runId: string | null; relativePath: string; category: Category; branch: string }
export interface AlertInput { viewerId: string; baseBranch: string; runs: RuleRun[]; files: RuleFile[] }
export interface RuleAlert {
  key: string;
  type: 'db' | 'dep' | 'env' | 'sim';
  severity: 'high' | 'medium' | 'info';
  title: string;
  rule: string;
  fromUserId: string;
  file?: string;
  branch?: string;
  myRunId?: string;
  otherRunId?: string;
  evidence: string[];
  actions: ('notify' | 'evidence' | 'restart' | 'peek' | 'dismiss')[];
}

/** 수신자 기준 규칙만 계산한다. 인증·영속성·권한 검증은 서버 호출자가 담당한다. */
export function computeAlerts(input: AlertInput): RuleAlert[] {
  const result = new Map<string, RuleAlert>();
  const mine = input.runs.filter((run) => run.userId === input.viewerId && run.active);
  const add = (alert: RuleAlert) => {
    const existing = result.get(alert.key);
    if (existing) {
      for (const id of alert.evidence) if (!existing.evidence.includes(id)) existing.evidence.push(id);
    } else result.set(alert.key, alert);
  };
  for (const file of input.files.filter((item) => item.userId !== input.viewerId)) {
    if (file.category === 'db-schema' && file.branch !== input.baseBranch && mine.length) {
      add({ key: `db|${file.userId}|${file.relativePath}`, type: 'db', severity: 'high', title: 'DB 스키마 충돌 가능', rule: '공유 자원(DB 스키마) 파일이 다른 팀원 브랜치에서 변경됨 + 내 에이전트 실행 중', fromUserId: file.userId, file: file.relativePath, branch: file.branch, evidence: [file.id], actions: ['notify', 'evidence', 'dismiss'] });
    }
    if (file.category === 'dependency' && file.branch !== input.baseBranch && mine.length) {
      add({ key: `dep|${file.userId}|${file.relativePath}`, type: 'dep', severity: 'medium', title: '의존성 변경', rule: '의존성 설정 파일이 다른 팀원 브랜치에서 변경됨', fromUserId: file.userId, file: file.relativePath, branch: file.branch, evidence: [file.id], actions: ['notify', 'evidence', 'dismiss'] });
    }
    if (file.category === 'infra') {
      add({ key: `env|${file.relativePath}|${file.branch}`, type: 'env', severity: 'info', title: '환경 변경', rule: file.branch === input.baseBranch ? '인프라 파일이 기준 브랜치에 반영됨 → 로컬 서버 재시작 확인' : '인프라 파일이 다른 브랜치에서 변경 중', fromUserId: file.userId, file: file.relativePath, branch: file.branch, evidence: [file.id], actions: file.branch === input.baseBranch ? ['restart', 'evidence', 'dismiss'] : ['evidence', 'dismiss'] });
    }
  }
  const shared = new Set<Category>(['db-schema', 'dependency', 'infra']);
  for (const myRun of mine) {
    const myFiles = input.files.filter((file) => file.runId === myRun.id && file.userId === myRun.userId && !shared.has(file.category));
    const myDirs = new Set(myFiles.map((file) => dirKey(file.relativePath)));
    for (const other of input.runs.filter((run) => run.userId !== input.viewerId && run.active)) {
      const otherFiles = input.files.filter((file) => file.runId === other.id && file.userId === other.userId && !shared.has(file.category));
      const overlap = new Set(otherFiles.map((file) => dirKey(file.relativePath)).filter((dir) => myDirs.has(dir)));
      const similarity = myRun.title !== null && other.title !== null ? titleSimilarity(myRun.title, other.title) : 0;
      const similar = similarity >= 0.25;
      if (!similar && !overlap.size) continue;
      const evidence = [myRun.startEventId, other.startEventId, ...[...myFiles, ...otherFiles].filter((file) => overlap.has(dirKey(file.relativePath))).map((file) => file.id)].filter((id): id is string => !!id);
      if (!evidence.length) continue;
      const reasons = [similar ? `작업 제목 유사도 ${Math.round(similarity * 100)}%` : '', overlap.size ? `같은 폴더 수정: ${[...overlap].join(', ')}` : ''].filter(Boolean);
      add({ key: `sim|${myRun.id}|${other.id}`, type: 'sim', severity: 'medium', title: '비슷한 작업', rule: reasons.join(' · '), fromUserId: other.userId, myRunId: myRun.id, otherRunId: other.id, evidence: [...new Set(evidence)], actions: ['peek', 'dismiss'] });
    }
  }
  const order = { high: 0, medium: 1, info: 2 } as const;
  return [...result.values()].sort((a, b) => order[a.severity] - order[b.severity]);
}
