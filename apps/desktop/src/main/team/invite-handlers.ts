import type { LocalWorkspace, Workspace } from '@cadora/protocol';
import { acceptAndLinkInvite, type TeamWorkspaceStore } from './invite-link';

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
