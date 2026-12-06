import type { IpcEnvelope, LocalWorkspace, Workspace } from '@cadora/protocol';
import { acceptAndLinkInvite, type TeamWorkspaceStore } from './invite-link';
import { TeamRequestError } from './client';

/** Inject the trusted-sender check, native folder dialog, and PR #62 store at registration. */
export function createInviteHandlers<Event>(dependencies: {
  trusted: (event: Event) => void;
  chooseFolder: () => Promise<string | null>;
  accept: (code: string) => Promise<Workspace>;
  store: TeamWorkspaceStore;
}) {
  return {
    async chooseFolder(event: Event): Promise<string | null> {
      dependencies.trusted(event);
      return dependencies.chooseFolder();
    },
    async acceptInvite(event: Event, code: string, localPath: string): Promise<LocalWorkspace> {
      dependencies.trusted(event);
      return acceptAndLinkInvite(code, localPath, dependencies.accept, dependencies.store);
    },
  };
}

/** Register only after the real workspace store and sidebar refresh are available. */
export function registerInviteAcceptance<Event>(
  handle: (channel: string, listener: (event: Event, code: string, path: string) => Promise<IpcEnvelope<LocalWorkspace>>) => void,
  trusted: (event: Event) => void,
  dependencies: { accept: (code: string) => Promise<Workspace>; store: TeamWorkspaceStore } | null,
  onLinked: (workspace: LocalWorkspace) => Promise<void>,
): void {
  handle('team:acceptInvite', async (event, code, path) => {
    try { trusted(event); } catch { return { ok: false, error: { code: 'forbidden', message: '허용되지 않은 요청입니다.' } }; }
    if (!dependencies) return { ok: false, error: { code: 'unavailable', message: '팀 작업공간 연결을 사용할 수 없습니다.' } };
    if (typeof code !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(code)) return { ok: false, error: { code: 'invalid_input', message: '초대 코드를 확인하세요.' } };
    try {
      const workspace = await acceptAndLinkInvite(code, path, dependencies.accept, dependencies.store);
      await onLinked(workspace);
      return { ok: true, value: workspace };
    } catch (error) {
      if (error instanceof Error && error.message === 'invalid_path') return { ok: false, error: { code: 'invalid_input', message: '로컬 폴더를 확인하세요.' } };
      if (error instanceof TeamRequestError) {
        const codes: Record<number, string> = { 400: 'invalid_input', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 410: 'invite_expired' };
        const code = codes[error.status];
        if (code) return { ok: false, error: { code, message: error.message } };
      }
      return { ok: false, error: { code: 'internal_error', message: '초대를 연결하지 못했습니다. 다시 시도하세요.' } };
    }
  });
}
