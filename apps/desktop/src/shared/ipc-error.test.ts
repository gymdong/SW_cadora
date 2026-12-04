import { describe, expect, it } from 'vitest';
import { ipcErrorMessage } from './ipc-error';

describe('IPC 오류 메시지', () => {
  it('Electron이 붙인 앞부분과 오류 종류(Error·AuthError 등)를 뗀다', () => {
    expect(ipcErrorMessage("Error invoking remote method 'cadora:team:login': AuthError: 팀 서버에 GitHub 로그인이 아직 설정되지 않았어요.")).toBe('팀 서버에 GitHub 로그인이 아직 설정되지 않았어요.');
    expect(ipcErrorMessage("Error invoking remote method 'cadora:workspace:create': Error: 이름이 비어 있어요.")).toBe('이름이 비어 있어요.');
    expect(ipcErrorMessage("Error invoking remote method 'cadora:x': 그냥 메시지")).toBe('그냥 메시지');
    // 본문 안의 'Error: '는 건드리지 않는다
    expect(ipcErrorMessage('설정 Error: 그대로')).toBe('설정 Error: 그대로');
  });
});
