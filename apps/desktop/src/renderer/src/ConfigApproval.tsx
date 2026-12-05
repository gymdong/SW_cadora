import { useState } from 'react';
import type { SharedConfig } from '@cadora/protocol';

type Change = { id: string; path: keyof SharedConfig; requiresApproval: boolean };
type Result = { path: keyof SharedConfig; status: 'done' | 'skipped' | 'failed' };

/** This component is mounted only after a local team workspace and an apply adapter are available. */
type Props = { workspaceName: string; version: number; changes: Change[]; target: SharedConfig; apply: (approved: string[]) => Promise<Result[]> };
export function ConfigApproval(props: Props) {
  return <ApprovalForm key={JSON.stringify([props.workspaceName, props.version, props.changes.map(change => change.id)])} {...props} />;
}
function ApprovalForm({ workspaceName, version, changes, target, apply }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result[]>([]);
  const [error, setError] = useState('');
  async function submit() {
    setBusy(true); setError('');
    try { setResult(await apply(selected)); }
    catch { setError('적용 상태를 확인하지 못했습니다. 다시 실행하기 전에 작업공간과 서버 상태를 확인하세요.'); }
    finally { setBusy(false); }
  }
  return <section aria-label="공유 설정 적용 승인">
    <h3>{workspaceName} · 공유 설정 버전 {version}</h3>
    <p>선택하지 않은 승인 항목은 건너뜁니다. 명령과 저장소를 확인한 뒤 적용하세요.</p>
    <ul>{changes.map(change => <li key={change.id}>
      {change.requiresApproval ? <label><input type="checkbox" checked={selected.includes(change.id)} disabled={busy} onChange={event => setSelected(old => event.target.checked ? [...old, change.id] : old.filter(id => id !== change.id))} />{change.path}</label> : <span>{change.path} · 승인 불필요</span>}
      {change.path === 'repo' && <pre>{target.repo ? `${target.repo.url}\n${target.repo.baseBranch}` : '저장소 없음'}</pre>}
      {change.path === 'scripts' && <ul>{target.scripts.map(script => <li key={script.id}>{script.name}<pre>{script.command}</pre></li>)}</ul>}
    </li>)}</ul>
    <button type="button" disabled={busy} onClick={() => void submit()}>선택한 변경 적용</button>
    {result.length > 0 && <ul aria-label="적용 결과">{result.map(item => <li key={item.path}>{item.path}: {item.status}</li>)}</ul>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
