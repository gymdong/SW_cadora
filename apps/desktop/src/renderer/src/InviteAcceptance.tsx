import { useState } from 'react';
import type { LocalWorkspace } from '@cadora/protocol';

/** Mount only after a successful preview and after the workspace integration is available. */
type Props = {
  code: string;
  chooseFolder: () => Promise<string | null>;
  accept: (code: string, localPath: string) => Promise<LocalWorkspace>;
  onLinked: (workspace: LocalWorkspace) => void;
};
export function InviteAcceptance(props: Props) {
  return <InviteAcceptanceForm key={props.code} {...props} />;
}
function InviteAcceptanceForm({ code, chooseFolder, accept, onLinked }: Props) {
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function choose() {
    setBusy(true); setMessage('');
    try { const selected = await chooseFolder(); if (selected) setFolder(selected); }
    catch { setMessage('폴더를 선택하지 못했습니다. 다시 시도하세요.'); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!folder) return;
    setBusy(true); setMessage('');
    try { const workspace = await accept(code, folder); onLinked(workspace); }
    catch (error) {
      setMessage((typeof error === 'object' && error !== null && 'code' in error && error.code === 'invite_expired') || String(error).includes('초대가 만료') ? '초대가 만료되었거나 회수되었습니다.' : '연결하지 못했습니다. 폴더와 로그인 상태를 확인한 뒤 다시 시도하세요.');
    } finally { setBusy(false); }
  }
  return <section aria-label="초대 수락">
    <button type="button" disabled={busy} onClick={() => void choose()}>로컬 폴더 선택</button>
    {folder && <p>선택한 폴더: {folder}</p>}
    <button type="button" disabled={busy || !folder} onClick={() => void submit()}>초대 수락 및 연결</button>
    {message && <p role="alert">{message}</p>}
  </section>;
}
