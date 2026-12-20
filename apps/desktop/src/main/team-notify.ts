/**
 * 충돌 알림 → 내 에이전트 입력창에 넣을 안내 문장. 정해진 틀에 팀원 이름 · 브랜치 · 파일 경로만 정리해서 넣는다.
 * 팀원이 정한 값이 들어가므로 Enter는 넣지 않는다(사용자가 읽고 직접 보낸다). 제어 · 방향 · 폭 없는 문자는 지운다.
 */
import type { LiveAlert } from '../shared/bridge';
import { stripHidden } from '../shared/text';

export function plain(s: string | null | undefined, max: number): string {
  const t = stripHidden(String(s ?? '')).replace(/\s+/g, ' ').trim();
  return Array.from(t).slice(0, max).join('');
}

export function agentNotice(a: LiveAlert, from: string): string {
  const who = plain(from, 30) || '팀원';
  const branch = plain(a.branch, 80);
  const file = plain(a.file, 120);
  const on = branch ? ` ${branch} 브랜치에서` : '';
  switch (a.type) {
    case 'db':
      return `[Cadora 팀 알림] ${who} 님이${on} DB 스키마(${file || '스키마 파일'})를 바꿨어요. 지금 작업이 이 스키마를 쓰는지 확인하고, 겹치면 고치기 전에 알려 주세요.`;
    case 'dep':
      return `[Cadora 팀 알림] ${who} 님이${on} 의존성 파일(${file || '패키지 설정'})을 바꿨어요. 패키지를 다시 설치해야 하는지 확인해 주세요.`;
    case 'env':
      return `[Cadora 팀 알림] ${who} 님이${on} 환경 설정 파일(${file || '설정 파일'})을 바꿨어요. 실행 중인 서버를 다시 시작해야 하는지 확인해 주세요.`;
    default:
      return `[Cadora 팀 알림] ${who} 님이 비슷한 작업을 하고 있어요. 같은 파일을 고치지 않도록 작업 범위를 확인해 주세요.`;
  }
}
