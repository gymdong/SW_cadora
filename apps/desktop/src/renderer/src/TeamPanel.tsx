import { useEffect, useRef, useState } from 'react';
import type { Member, Role, Workspace, WorkspaceType } from '@cadora/protocol';
import { TeamConfig } from './TeamConfig';

type Team = Workspace & { myRole: Role };
export function TeamPanel({ incomingInviteCode = '' }: { incomingInviteCode?: string }) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [selected, setSelected] = useState('');
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<{ id: string; role: Role; expiresAt: string }[]>([]);
  const [name, setName] = useState('');
  const [type, setType] = useState<WorkspaceType>('DEV_TEAM');
  const [role, setRole] = useState<'MEMBER' | 'VIEWER'>('MEMBER');
  const [inviteUrl, setInviteUrl] = useState('');
  const [code, setCode] = useState('');
  const [preview, setPreview] = useState('');
  const [message, setMessage] = useState('');
  const previewRequest = useRef(0);
  const current = teams.find((team) => team.id === selected);
  useEffect(() => {
    if (!incomingInviteCode) return;
    const request = ++previewRequest.current;
    let active = true;
    void window.cadora.team.previewInvite(incomingInviteCode).then((item) => {
      if (active && request === previewRequest.current) { setCode(incomingInviteCode); setPreview(`${item.workspaceName} · ${item.inviterName} · ${item.role} · ${item.expiresAt}`); }
    }).catch((error: unknown) => {
      if (active && request === previewRequest.current) { setCode(incomingInviteCode); setPreview(''); setMessage(String(error).includes('초대가 만료') ? '초대가 만료되었거나 회수되었습니다.' : '초대를 확인하지 못했습니다.'); }
    });
    return () => { active = false; };
  }, [incomingInviteCode]);
  async function reload() {
    const list = await window.cadora.team.listRemoteWorkspaces();
    setTeams(list);
    setSelected((old) => list.some((team) => team.id === old) ? old : (list[0]?.id ?? ''));
  }
  useEffect(() => { void window.cadora.team.listRemoteWorkspaces().then((list) => { setTeams(list); setSelected(list[0]?.id ?? ''); }).catch(() => setMessage('팀 목록을 가져오지 못했습니다.')); }, []);
  useEffect(() => {
    if (!selected || !current?.myRole || current.myRole === 'VIEWER') return;
    const id = selected;
    const isLeader = current.myRole === 'LEADER';
    let active = true;
    void window.cadora.team.listMembers(id).then((items) => { if (active) setMembers(items); }).catch(() => { if (active) setMessage('멤버 목록을 가져오지 못했습니다.'); });
    if (isLeader) void window.cadora.team.listInvites(id).then((items) => { if (active) setInvites(items); }).catch(() => { if (active) setMessage('초대 목록을 가져오지 못했습니다.'); });
    return () => { active = false; };
  }, [selected, current?.myRole]);
  async function act(work: () => Promise<void>) {
    setMessage('');
    try { await work(); } catch (error) {
      const detail = String(error);
      if (detail.includes('초대가 만료')) setMessage('초대가 만료되었거나 회수되었습니다.');
      else if (detail.includes('권한이 없습니다')) setMessage('이 작업을 수행할 권한이 없습니다.');
      else if (detail.includes('현재 상태와 충돌')) setMessage('요청이 현재 상태와 충돌합니다.');
      else setMessage('요청에 실패했습니다. 입력값과 서버 연결을 확인하세요.');
    }
  }
  return <section>
    <h2>서버 팀 관리</h2>
    <p>서버 팀을 만들 수 있습니다. 로컬 폴더 연결과 초대 수락은 아직 사용할 수 없습니다.</p>
    <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await window.cadora.team.createRemoteWorkspace({ name, type }); setName(''); await reload(); }); }}>
      <label>팀 이름 <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required /></label>{' '}
      <label>종류 <select value={type} onChange={(e) => setType(e.target.value as WorkspaceType)}><option value="DEV_TEAM">개발 팀</option><option value="ASSIGNMENT">과제</option><option value="CONTEST">공모전</option><option value="CUSTOM">기타</option></select></label>{' '}
      <button>서버에 팀 만들기</button>
    </form>
    <label>팀 <select value={selected} onChange={(e) => { setMembers([]); setInvites([]); setInviteUrl(''); setSelected(e.target.value); }}><option value="">팀 선택</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name} ({team.myRole})</option>)}</select></label>
    {current && current.myRole !== 'VIEWER' && <><h3>멤버</h3><ul>{members.map((member) => <li key={member.userId}>{member.displayName} ({member.role}) {current.myRole === 'LEADER' && <><select aria-label={`${member.displayName} 역할`} value={member.role} onChange={(e) => void act(async () => { await window.cadora.team.updateMemberRole(current.id, member.userId, e.target.value as Role); setMembers(await window.cadora.team.listMembers(current.id)); await reload(); })}><option value="LEADER">LEADER</option><option value="MEMBER">MEMBER</option><option value="VIEWER">VIEWER</option></select> <button onClick={() => void act(async () => { await window.cadora.team.removeMember(current.id, member.userId); await reload(); setMembers(await window.cadora.team.listMembers(current.id)); })}>제거</button></>}</li>)}</ul></>}
    {current && <TeamConfig key={current.id} id={current.id} role={current.myRole} version={current.configVersion} />}
    {current && current.myRole !== 'VIEWER' && <section><h3>팀원 온보딩 및 적용 상태</h3><ul>{members.map((member) => <li key={member.userId}>{member.displayName} · 적용 버전 {member.appliedVersion}{member.onboarding ? <ul>{member.onboarding.steps.map((step) => <li key={step.id}>{step.id}: {step.status}{step.detail ? ` (${step.detail})` : ''}</li>)}{member.onboarding.services.map((service) => <li key={service.id}>서비스 {service.id}: {service.done ? '완료' : '대기'}</li>)}</ul> : ' · 진행 상태 없음'}</li>)}</ul><p>진행 상태는 서버에 보고된 값입니다.</p></section>}
    {current?.myRole === 'LEADER' && <><h3>초대</h3><label>역할 <select value={role} onChange={(e) => setRole(e.target.value as 'MEMBER' | 'VIEWER')}><option value="MEMBER">MEMBER</option><option value="VIEWER">VIEWER</option></select></label>{' '}<button onClick={() => void act(async () => { const invite = await window.cadora.team.invite(current.id, role); setInviteUrl(invite.url); setInvites(await window.cadora.team.listInvites(current.id)); })}>24시간 초대 만들기</button>{inviteUrl && <p>초대 링크: <code>{inviteUrl}</code></p>}<ul>{invites.map((invite) => <li key={invite.id}>{invite.role} · {invite.expiresAt} <button onClick={() => void act(async () => { await window.cadora.team.revokeInvite(invite.id); setInvites(await window.cadora.team.listInvites(current.id)); })}>회수</button></li>)}</ul></>}
    <h3>초대 미리보기</h3><label>초대 코드 <input value={code} onChange={(e) => { previewRequest.current++; setCode(e.target.value); setPreview(''); setMessage(''); }} /></label>{' '}<button onClick={() => {
      const request = ++previewRequest.current;
      setPreview(''); setMessage('');
      void window.cadora.team.previewInvite(code).then((item) => {
        if (request === previewRequest.current) setPreview(`${item.workspaceName} · ${item.inviterName} · ${item.role} · ${item.expiresAt}`);
      }).catch((error: unknown) => {
        if (request === previewRequest.current) setMessage(String(error).includes('초대가 만료') ? '초대가 만료되었거나 회수되었습니다.' : '초대를 확인하지 못했습니다.');
      });
    }}>확인</button>{preview && <p>{preview}</p>}
    {message && <p role="alert">{message}</p>}
  </section>;
}
