import { TeamPanel } from './TeamPanel';
import { useEffect, useState } from 'react';
import type { Me } from '@cadora/protocol';

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [code, setCode] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  useEffect(() => {
    const unsubscribeInvite = window.cadora.onInviteReceived(setInviteCode);
    const unsubscribe = window.cadora.onAuthChanged((next) => {
      setStatus(next);
      if (next === 'authenticated') {
        setCode(null);
        void window.cadora.team.me().then(setMe).catch(() => setStatus('error'));
      }
      if (next === 'logged_out') { setCode(null); setMe(null); }
    });
    void window.cadora.team.me().then(setMe).catch(() => setStatus('error'));
    return () => { unsubscribe(); unsubscribeInvite(); };
  }, []);
  async function login() {
    setBusy(true);
    try { setCode(await window.cadora.team.login()); }
    catch { setStatus('error'); }
    finally { setBusy(false); }
  }
  async function logout() {
    setBusy(true);
    try { await window.cadora.team.logout(); }
    catch { setStatus('logout_error'); }
    finally { setBusy(false); }
  }
  return <main className="skeleton">
    <h1>Cadora</h1>
    <h2>팀 로그인</h2>
    {me ? <><p>{me.displayName}님으로 로그인했습니다.</p><button disabled={busy} onClick={() => void logout()}>로그아웃</button></> : <button disabled={busy} onClick={() => void login()}>GitHub로 로그인</button>}
    {code && <p>브라우저에서 코드 <strong>{code.userCode}</strong>를 입력하세요. <a href={code.verificationUri}>인증 페이지 열기</a></p>}
    {status === 'pending' && <p>GitHub 승인을 기다리고 있습니다.</p>}
    {status === 'expired' && <p>로그인이 만료되었거나 연결할 수 없습니다. 다시 시도하세요.</p>}
    {status === 'denied' && <p>로그인이 거부되었습니다. 다시 시도할 수 있습니다.</p>}
    {status === 'storage_error' && <p>안전한 저장소에 인증 세션을 저장할 수 없습니다.</p>}
    {status === 'error' && <p>로그인을 처리할 수 없습니다. 서버 연결과 운영체제의 안전한 저장소를 확인하세요.</p>}
    {status === 'logout_error' && <p>서버 세션을 폐기하지 못했습니다. 연결을 확인하세요.</p>}
    {!me && inviteCode && <p>초대를 확인하려면 먼저 로그인하세요.</p>}
    {me && <TeamPanel incomingInviteCode={inviteCode} />}
  </main>;
}
