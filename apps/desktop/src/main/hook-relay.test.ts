import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sanitizeHook } from './hooks';

const RELAY = join(__dirname, '..', '..', 'resources', 'hook-relay.cjs');

/** relay를 실제로 돌려 수신기가 받은 본문을 돌려준다(받지 못하면 null). */
function relay(stdin: string): Promise<string | null> {
  return new Promise((resolve) => {
    let got: string | null = null;
    const srv = createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (d: string) => (body += d));
      req.on('end', () => {
        got = body;
        res.writeHead(204).end();
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      const child = spawn(process.execPath, [RELAY], {
        env: { ...process.env, CADORA_HOOK_URL: `http://127.0.0.1:${port}/hooks`, CADORA_HOOK_TOKEN: 't', CADORA_RUN_ID: 'run_000000000001' },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.on('exit', (code) => {
        expect(code).toBe(0);
        srv.close();
        resolve(got);
      });
      child.stdin.end(stdin);
    });
  });
}

describe('hook relay', () => {
  it('수신기가 쓰는 필드만 보낸다: 프롬프트·파일 내용·세션 ID·cwd·대화 기록 경로는 빠진다', async () => {
    const write = {
      hook_event_name: 'PostToolUse',
      session_id: 'sess-secret',
      transcript_path: 'C:/Users/u/.claude/projects/x.jsonl',
      cwd: 'C:/Users/u/ws',
      tool_name: 'Write',
      tool_input: { file_path: 'C:/Users/u/ws/src/a.ts', content: 'const KEY = "sk-live-secret";' },
      tool_response: { success: true, content: 'sk-live-secret' },
    };
    const body = await relay(JSON.stringify(write));
    expect(body).not.toBeNull();
    expect(JSON.parse(body!)).toEqual({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: 'C:/Users/u/ws/src/a.ts' } });
    // 수신기는 줄인 본문으로도 같은 신호를 만든다
    expect(sanitizeHook(JSON.parse(body!), 'C:/Users/u/ws')).toEqual(sanitizeHook(write, 'C:/Users/u/ws'));

    const prompt = await relay(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '비밀 프롬프트', session_id: 's' }));
    expect(JSON.parse(prompt!)).toEqual({ hook_event_name: 'UserPromptSubmit' });
    const start = await relay(JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 's' }));
    expect(JSON.parse(start!)).toEqual({ hook_event_name: 'SessionStart', source: 'compact' });
  });

  it('JSON이 아니거나 hook 이름이 없으면 보내지 않고 0으로 끝난다', async () => {
    expect(await relay('not json')).toBeNull();
    expect(await relay(JSON.stringify({ prompt: 'x' }))).toBeNull();
  });
});
