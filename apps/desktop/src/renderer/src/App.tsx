import { useCallback, useEffect, useState } from 'react';
import type { LocalWorkspace, WorkspaceType } from '@cadora/protocol';
import { BrowserPanel } from './BrowserPanel';

export function App() {
  const [items, setItems] = useState<LocalWorkspace[]>([]);
  const [name, setName] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [type, setType] = useState<WorkspaceType>('CUSTOM');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloads, setDownloads] = useState<Record<string, string>>({});
  const api = window.cadora.workspace;
  const browserError = useCallback((message: string) => setError(message), []);
  async function refresh() { if (!api) throw new Error('워크스페이스 기능을 사용할 수 없습니다.'); setItems(await api.list()); }
  useEffect(() => {
    if (api) void api.list().then(setItems).catch(() => setError('워크스페이스 목록을 불러오지 못했습니다.'));
  }, [api]);
  useEffect(() => window.cadora.on?.('browser:error', ({ wsId, operation }) => {
    const workspace = items.find(item => item.id === wsId);
    const label = workspace ? `워크스페이스 ${workspace.name}의 ` : '워크스페이스의 ';
    setError(label + (operation === 'save_tabs' ? '탭 변경을 저장하지 못했습니다. 재시작 후 이전 탭이 복원될 수 있습니다.' : '다운로드를 완료하지 못했습니다. 다운로드 폴더와 연결을 확인해 주세요.'));
  }), [items]);
  useEffect(() => window.cadora.on?.('download:done', ({ wsId, fileName, savedTo }) => {
    setDownloads(previous => ({ ...previous, [wsId]: `${fileName}: ${savedTo}` }));
  }), []);
  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await action(); await refresh(); } catch (e) { setError(typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message : '요청을 처리하지 못했습니다.'); }
    finally { setBusy(false); }
  }
  return <main className="skeleton">
    <h1>워크스페이스</h1>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={(event) => { event.preventDefault(); if (!name.trim() || !localPath.trim()) { setError('이름과 로컬 폴더를 입력해 주세요.'); return; }
      void run(async () => { await api!.create({ name, type, settings: { localPath: localPath.trim(), downloadDir: `${localPath.trim().replace(/[\\/]+$/, '')}/자료`, partition: '', privateTabs: [], env: [], aiScope: { tabs: false, files: false, terminal: false } } }); setName(''); setLocalPath(''); }); }}>
      <label>이름 <input value={name} onChange={e => setName(e.target.value)} /></label>{' '}
      <label>로컬 폴더 <input value={localPath} onChange={e => setLocalPath(e.target.value)} /></label>{' '}
      <label>유형 <select value={type} onChange={e => setType(e.target.value as WorkspaceType)}><option value="CUSTOM">사용자 지정</option><option value="DEV_TEAM">개발팀</option><option value="ASSIGNMENT">과제</option><option value="CONTEST">대회</option></select></label>{' '}
      <button disabled={busy || !api}>생성</button>
    </form>
    {items.length === 0 ? <p>워크스페이스가 없습니다.</p> : <ul>{items.map(ws => <li key={ws.id}>
      <strong>{ws.name}</strong> ({ws.state === 'active' ? '활성' : ws.state === 'background' ? '백그라운드' : '잠자기'}){' '}
      <button disabled={busy || ws.state === 'active'} onClick={() => void run(() => api!.activate(ws.id))}>전환</button>{' '}
      <button disabled={busy} onClick={() => { const next = window.prompt('새 이름', ws.name); if (next !== null) void run(() => api!.update(ws.id, { name: next })); }}>이름 수정</button>{' '}
      <button disabled={busy} onClick={() => { if (window.confirm(`${ws.name}을 삭제할까요?`)) void run(() => api!.remove(ws.id)); }}>삭제</button>
    </li>)}</ul>}
    {items.find(ws => ws.state === 'active') && <BrowserPanel key={items.find(ws => ws.state === 'active')!.id} wsId={items.find(ws => ws.state === 'active')!.id} notice={downloads[items.find(ws => ws.state === 'active')!.id]} onError={browserError} />}
  </main>;
}
