import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { LocalWorkspace, Workspace } from '@cadora/protocol';

/** Main-only integration boundary implemented by the workspace store in PR #62. */
export interface TeamWorkspaceStore {
  findTeam(remoteId: string): Promise<LocalWorkspace | undefined>;
  linkTeam(input: { remoteId: string; name: string; type: Workspace['type']; localPath: string }): Promise<LocalWorkspace>;
}

export async function acceptAndLinkInvite(
  code: string,
  localPath: string,
  accept: (code: string) => Promise<Workspace>,
  store: TeamWorkspaceStore,
): Promise<LocalWorkspace> {
  if (typeof localPath !== 'string' || !isAbsolute(localPath)) throw new Error('invalid_path');
  const directory = await stat(localPath).catch(() => null);
  if (!directory?.isDirectory()) throw new Error('invalid_path');
  const workspace = await accept(code);
  const existing = await store.findTeam(workspace.id);
  if (existing) return existing;
  // Server acceptance is idempotent, so a failed local write can be retried.
  return store.linkTeam({ remoteId: workspace.id, name: workspace.name, type: workspace.type, localPath });
}
