/** Map Electron's dialog result to the single directory selected by the user. */
export async function chooseInviteFolder(open: () => Promise<{ canceled: boolean; filePaths: string[] }>): Promise<string | null> {
  const result = await open();
  if (result.canceled) return null;
  if (result.filePaths.length !== 1 || typeof result.filePaths[0] !== 'string' || !result.filePaths[0]) throw new Error('폴더를 선택하지 못했습니다.');
  return result.filePaths[0];
}
