import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  agentRunEvent,
  agentRunUuid,
  agentStatusEvent,
  classifyTeamPath,
  fileChangeEvent,
  helloMessage,
  pingMessage,
  presenceMessage,
  privacyRejected,
  publishMessage,
  seqGreater,
  validClientMessage,
  validTeamEvent,
} from './team-protocol';

// 서버 시험과 같은 fixture(packages/core·protocol/fixtures를 옮겨 둠): 서버가 받는 것과 거절하는 것이 같아야 한다.
const fx = (name: string) => JSON.parse(readFileSync(join(__dirname, 'team-fixtures', name), 'utf8'));

describe('팀 이벤트 규칙은 서버와 같다(같은 fixture)', () => {
  it('파일 분류(FileClassifier)', () => {
    for (const c of fx('classify.json') as Array<{ path: string; category?: string; excluded?: string }>) {
      const r = classifyTeamPath(c.path);
      if (c.category) expect(r.category, c.path).toBe(c.category);
      else expect(r.excluded, c.path).toBe(c.excluded);
    }
  });
  it('금지 항목 검사(PrivacyCheck)', () => {
    for (const c of fx('privacy.json') as Array<{ name: string; payload: unknown; rejected: string[] }>) expect(privacyRejected(c.payload), c.name).toEqual(c.rejected);
  });
  it('이벤트 모양(TeamEventValidator)', () => {
    for (const c of fx('team-events.json') as Array<{ name: string; valid: boolean; event: unknown }>) expect(validTeamEvent(c.event), c.name).toBe(c.valid);
  });
  it('클라이언트 메시지 모양(ClientWsValidator)', () => {
    for (const c of fx('ws.json') as Array<{ name: string; valid: boolean; message: unknown }>) expect(validClientMessage(c.message), c.name).toBe(c.valid);
  });
});

describe('이벤트 만들기', () => {
  const b = { teamId: 'ws_team1', userId: 'u_me', at: new Date('2026-12-07T10:00:00.000Z') };
  it('실행 id는 팀·실행마다 늘 같은 UUID v4', () => {
    const a = agentRunUuid('ws_team1', 'run_1');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(agentRunUuid('ws_team1', 'run_1')).toBe(a);
    expect(agentRunUuid('ws_team2', 'run_1')).not.toBe(a);
  });
  it('agent_run · agent_status · file_change는 서버 규칙을 통과하고 메시지로 감싸도 통과한다', () => {
    const run = { runId: 'run_1', taskTitle: '회원가입 API', observe: 'herdr' as const };
    const e1 = agentRunEvent(b, run, 'running', 'feature/signup');
    const e2 = agentStatusEvent(b, 'run_1', 'working', 'hooks');
    const e3 = fileChangeEvent(b, { relativePath: 'prisma/schema.prisma', changeType: 'modified', source: 'watcher' }, run, 'feature/signup');
    for (const e of [e1, e2, e3]) {
      expect(e).not.toBeNull();
      expect(validClientMessage(publishMessage(e!))).toBe(true);
    }
    expect(e3).toMatchObject({ category: 'db-schema', taskTitle: '회원가입 API', agentRunId: agentRunUuid('ws_team1', 'run_1') });
    expect(e2).toMatchObject({ source: 'hook' });
  });
  it('제외·민감 파일은 만들지 않는다', () => {
    for (const p of ['.env', 'node_modules/x/index.js', 'keys/server.pem', '../x.ts', 'C:/x.ts']) expect(fileChangeEvent(b, { relativePath: p, changeType: 'added', source: 'watcher' }, null, 'main'), p).toBeNull();
  });
  it('제목·브랜치가 금지 항목에 걸리면 제목을 빼고, 그래도 걸리면 브랜치를 숨긴다. 경로가 걸리면 보내지 않는다', () => {
    const e = agentRunEvent(b, { runId: 'r', taskTitle: 'mail me at a@b.co', observe: 'process' }, 'running', 'main');
    expect(e && e.taskTitle).toBeNull();
    const f = agentRunEvent(b, { runId: 'r', taskTitle: null, observe: 'process' }, 'running', 'feat/home/page');
    expect(f && f.branch).toBe('-');
    expect(fileChangeEvent(b, { relativePath: 'src/pages/home/index.ts', changeType: 'modified', source: 'watcher' }, null, 'main')).toBeNull();
  });
  it('제목의 제어·방향 문자는 공백으로 바꾸고 200자까지만', () => {
    const e = agentRunEvent(b, { runId: 'r', taskTitle: `a\u202eb\nc${'가'.repeat(300)}`, observe: 'process' }, 'running', 'main');
    expect(e!.taskTitle!.startsWith('a b c')).toBe(true);
    expect(Array.from(e!.taskTitle!).length).toBe(200);
  });
  it('메시지: hello·ping·presence는 서버 모양 그대로, seq 비교는 길이 먼저', () => {
    expect(validClientMessage(helloMessage('0.7.0', 'win32', [{ id: 'ws_a', afterSeq: '0' }]))).toBe(true);
    expect(validClientMessage(pingMessage())).toBe(true);
    expect(validClientMessage(presenceMessage('ws_a', 'active'))).toBe(true);
    expect(seqGreater('10', '9')).toBe(true);
    expect(seqGreater('9', '10')).toBe(false);
  });
});
