import { useEffect, useState } from 'react';
import type { SharedConfig } from '@cadora/protocol';

const empty: SharedConfig = { repo: null, scripts: [], pinnedTabs: [], materials: [], services: [], aiRules: null, secrets: [], watch: { extraIgnore: [] } };

export function TeamConfig({ id, role, version }: { id: string; role: string; version: number }) {
  const [base, setBase] = useState(version);
  const [draft, setDraft] = useState(version === 0 ? JSON.stringify(empty, null, 2) : '');
  const [latest, setLatest] = useState<{ version: number; text: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [summary, setSummary] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (version === 0) return;
    let active = true;
    void window.cadora.team.getConfig(id).then((result) => {
      if (active) { setBase(result.version); setDraft(JSON.stringify(result.config, null, 2)); }
    }).catch(() => { if (active) setMessage('공유 설정을 가져오지 못했습니다.'); });
    return () => { active = false; };
  }, [id, version]);
  async function refresh() {
    setBusy(true);
    try {
      const result = await window.cadora.team.getConfig(id);
      setLatest({ version: result.version, text: JSON.stringify(result.config, null, 2) });
      setMessage(`최신 버전 ${result.version}입니다. 아래 내용을 확인하고 다시 불러온 뒤 수정하세요.`);
    } catch { setMessage('최신 설정을 가져오지 못했습니다.'); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setMessage('');
    try {
      const result = await window.cadora.team.putConfig(id, base, JSON.parse(draft) as SharedConfig, summary);
      setBase(result.version); setLatest(null); setConflict(false); setMessage(`버전 ${result.version}을 저장했습니다. 로컬 적용은 아직 지원하지 않습니다.`);
    } catch (error) {
      if (String(error).includes('현재 상태와 충돌')) { setConflict(true); setMessage('다른 변경이 저장되었습니다. 최신 설정을 확인하세요.'); await refresh(); }
      else setMessage('저장하지 못했습니다. JSON과 입력값, 권한을 확인하세요.');
    } finally { setBusy(false); }
  }
  return <section>
    <h3>공유 설정</h3>
    <p>서버 버전 {base} · 이 화면에서 로컬 설정이나 실행 작업은 적용되지 않습니다.</p>
    <label>설정 JSON <textarea rows={16} value={draft} readOnly={role !== 'LEADER'} onChange={(event) => setDraft(event.target.value)} /></label>
    {role === 'LEADER' && <><label>변경 요약 <input maxLength={1000} value={summary} onChange={(event) => setSummary(event.target.value)} /></label><button disabled={busy || !draft || conflict} onClick={() => void save()}>서버에 저장</button></>}
    <button disabled={busy} onClick={() => void refresh()}>최신 설정 확인</button>
    {latest && <><h4>서버의 최신 설정 · 버전 {latest.version}</h4><pre>{latest.text}</pre>{role === 'LEADER' && <><p>최신 설정을 편집기에 불러오면 현재 편집 내용이 바뀝니다.</p><button disabled={busy} onClick={() => { setBase(latest.version); setDraft(latest.text); setLatest(null); setConflict(false); setMessage('최신 설정을 불러왔습니다.'); }}>최신 설정을 편집기에 불러오기</button></>}</>}
    {message && <p role="status">{message}</p>}
  </section>;
}
