import { createServer, type Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { classify, privacyCheck } from '@cadora/core';
import { resolveProjectFile } from '../watcher/project-path';

export type HookEvent =
  | { type: 'agent_status'; runId: string; status: 'idle' | 'working' | 'waiting' | 'done'; source: 'hook' }
  | { type: 'agent_activity'; runId: string; activity: 'user_input' }
  | { type: 'file_change'; runId: string; relativePath: string; category: string; changeType: 'modified'; source: 'hook:PostToolUse' };

type HookInput = { name: string; source?: string; filePath?: string; toolName?: string };

// Only these fields may survive JSON parsing; prompt, content and tool output are discarded.
function extractInput(value: unknown): HookInput | null {
  if (!value || typeof value !== 'object') return null;
  const payload = value as Record<string, unknown>;
  if (typeof payload.hook_event_name !== 'string') return null;
  if (payload.hook_event_name === 'SessionStart') return { name: payload.hook_event_name, source: typeof payload.source === 'string' ? payload.source : undefined };
  if (payload.hook_event_name !== 'PostToolUse') return { name: payload.hook_event_name };
  const input = payload.tool_input;
  if (!input || typeof input !== 'object') return null;
  const filePath = (input as Record<string, unknown>).file_path;
  if (typeof filePath !== 'string' || typeof payload.tool_name !== 'string') return null;
  return { name: payload.hook_event_name, filePath, toolName: payload.tool_name };
}

/** Local-only receiver. The caller owns run lifecycle and event publication. */
export class HookReceiver {
  private readonly runs = new Map<string, { token: string; root: string }>();
  private server: Server | undefined;
  constructor(private readonly emit: (event: HookEvent) => void) {}

  register(runId: string, root: string): string {
    if (!runId || !isAbsolute(root) || this.runs.has(runId)) throw new Error('Invalid or duplicate run');
    const token = randomBytes(32).toString('hex');
    this.runs.set(runId, { token, root });
    return token;
  }
  unregister(runId: string): void { this.runs.delete(runId); }

  async start(): Promise<string> {
    if (this.server) throw new Error('Receiver already started');
    const server = createServer((req, res) => {
      const runId = req.headers['x-cadora-run'];
      const token = req.headers['x-cadora-token'];
      const run = typeof runId === 'string' ? this.runs.get(runId) : undefined;
      const supplied = typeof token === 'string' ? Buffer.from(token) : Buffer.alloc(0);
      const expected = Buffer.from(run?.token ?? '');
      if (!run || !expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        res.writeHead(401).end(); req.resume(); return;
      }
      if (req.method !== 'POST' || req.url !== '/hooks') { res.writeHead(404).end(); req.resume(); return; }
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1024 * 1024) { chunks.length = 0; res.writeHead(413).end(); req.destroy(); }
        else chunks.push(chunk);
      });
      req.on('error', () => {});
      req.on('end', () => {
        if (res.writableEnded) return;
        let input: HookInput | null;
        try { input = extractInput(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { res.writeHead(400).end(); return; }
        chunks.length = 0;
        res.writeHead(204).end();
        if (input) void this.process(runId as string, run, input).catch(() => {});
      });
    });
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Unable to start receiver');
      return `http://127.0.0.1:${address.port}/hooks`;
    } catch { this.server = undefined; server.close(); throw new Error('Unable to start receiver'); }
  }

  private async process(runId: string, run: { token: string; root: string }, input: HookInput): Promise<void> {
    if (this.runs.get(runId) !== run) return;
    let event: HookEvent | undefined;
    switch (input.name) {
      case 'SessionStart': if (input.source !== 'compact') event = { type: 'agent_status', runId, status: 'idle', source: 'hook' }; break;
      case 'UserPromptSubmit': {
        if (this.runs.get(runId) !== run) return;
        const activity: HookEvent = { type: 'agent_activity', runId, activity: 'user_input' };
        if (privacyCheck(activity).every(result => result.ok)) this.emit(activity);
        event = { type: 'agent_status', runId, status: 'working', source: 'hook' }; break;
      }
      case 'Notification': event = { type: 'agent_status', runId, status: 'waiting', source: 'hook' }; break;
      case 'Stop': event = { type: 'agent_status', runId, status: 'done', source: 'hook' }; break;
      case 'PostToolUse': {
        if (!input.toolName || !['Edit', 'Write', 'MultiEdit'].includes(input.toolName) || !input.filePath) break;
        const relativePath = await resolveProjectFile(run.root, input.filePath);
        if (!relativePath) break;
        const classification = classify(relativePath);
        if ('excluded' in classification) break;
        event = { type: 'file_change', runId, relativePath, category: classification.cat, changeType: 'modified', source: 'hook:PostToolUse' };
        break;
      }
    }
    if (event && this.runs.get(runId) === run && privacyCheck(event).every((result) => result.ok)) this.emit(event);
  }
  async close(): Promise<void> {
    this.runs.clear();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}
