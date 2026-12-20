import type { CadoraAPI, Workspace, WorkspaceType, Role } from '@cadora/protocol';

/**
 * preload가 renderer에 여는 `window.cadora`의 골격 단계 타입.
 * renderer는 Node·파일 시스템에 직접 접근하지 않고 이 객체만 쓴다(API.md §3).
 *
 * 실제 계약(API.md §3 CadoraAPI: workspace · browser · agents · terminal · team · alerts …)은
 * packages/protocol의 IPC 계약(#23)을 공유하고, #24부터 구현하는 기능만 순서대로 노출한다.
 * 아직 구현되지 않은 메서드를 존재하는 것처럼 선언하지 않도록 각 기능은 선택 속성이다.
 */
export interface CadoraBridge extends Omit<Partial<CadoraAPI>, 'team' | 'on'> {
  readonly team: Pick<CadoraAPI['team'], 'login' | 'me' | 'logout' | 'listMembers' | 'updateMemberRole' | 'removeMember' | 'listInvites' | 'revokeInvite' | 'invite' | 'previewInvite' | 'acceptInvite' | 'getPrivacy' | 'setShareTaskTitle' | 'getConfig' | 'putConfig'> & {
    createRemoteWorkspace(input: { name: string; type: WorkspaceType }): Promise<Workspace>;
    listRemoteWorkspaces(): Promise<(Workspace & { myRole: Role })[]>;
    chooseInviteFolder(): Promise<string | null>;
  };
  onAuthChanged(callback: (status: import('@cadora/protocol').CadoraEvents['team:authChanged']['status'] | 'storage_error') => void): () => void;
  onInviteReceived(callback: (code: string) => void): () => void;
  /** 'win32' | 'darwin' | 'linux' — 운영체제별 화면 처리에 쓴다. */
  readonly platform: string;
  /** @cadora/protocol의 PROTOCOL_VERSION. */
  readonly protocolVersion: number;
  readonly versions: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
}
