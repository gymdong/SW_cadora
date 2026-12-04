/**
 * ipcRenderer.invoke가 돌려준 오류 메시지에서 Electron이 붙인 앞부분을 뗀다. 화면에는 main이 정한 문장만 보인다.
 * "Error invoking remote method 'auth:login': AuthError: 메시지" → "메시지"
 */
export function ipcErrorMessage(raw: string): string {
  return raw.replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '');
}
