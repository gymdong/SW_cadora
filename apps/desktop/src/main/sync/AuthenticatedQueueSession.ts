import { randomUUID } from 'node:crypto';
import { WebSocket, fetch } from 'undici';
import { helloOkSchema, helloSchema, serverWsMessageSchema } from '@cadora/protocol';
import { OfflineQueue } from './OfflineQueue';
import { QueuePublisher } from './QueuePublisher';

type WorkspaceCursor = { id: string; afterSeq: string };
type Options = {
  origin: string;
  accessToken: string;
  workspaces: readonly WorkspaceCursor[];
  queue: OfflineQueue;
  trustedTime: () => number | null;
  signal: AbortSignal;
  onMessage: (message: unknown) => void;
  onClosed: () => void;
};

/** Main-process boundary. Its owner must abort on logout or account change. */
export class AuthenticatedQueueSession {
  private socket: WebSocket | null = null;
  private publisher: QueuePublisher | null = null;
  private stopped = false;
  private notified = false;
  private rejectStart: (() => void) | null = null;
  private readonly abort: () => void;

  private constructor(private readonly options: Options) {
    this.abort = () => this.close();
    options.signal.addEventListener('abort', this.abort, { once: true });
    if (options.signal.aborted) this.close();
  }

  static async connect(options: Options): Promise<AuthenticatedQueueSession> {
    const session = new AuthenticatedQueueSession(options);
    try { await session.open(); return session; }
    catch { session.close(); throw new Error('sync_unavailable'); }
  }

  private async open(): Promise<void> {
    const origin = new URL(this.options.origin);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
    if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/' ||
        !(origin.protocol === 'https:' || (local && origin.protocol === 'http:')) || !this.options.accessToken || this.stopped) throw new Error('invalid');
    const response = await fetch(new URL('/v1/me', origin), {
      headers: { Authorization: `Bearer ${this.options.accessToken}` }, redirect: 'error', signal: this.options.signal,
    });
    if (!response.ok || this.stopped) throw new Error('unauthorized');
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object') throw new Error('invalid');
    const me = body as { id?: unknown; workspaces?: unknown };
    if (typeof me.id !== 'string' || !me.id || !Array.isArray(me.workspaces)) throw new Error('invalid');
    const allowed = new Set<string>();
    const seen = new Set<string>();
    for (const item of me.workspaces) {
      if (!item || typeof item !== 'object') throw new Error('invalid');
      const workspace = item as { id?: unknown; role?: unknown };
      if (typeof workspace.id !== 'string' || !workspace.id || seen.has(workspace.id) ||
          typeof workspace.role !== 'string' || !['LEADER', 'MEMBER', 'VIEWER'].includes(workspace.role)) throw new Error('invalid');
      seen.add(workspace.id);
      if (workspace.role !== 'VIEWER') allowed.add(workspace.id);
    }
    const requested = this.options.workspaces.filter(item => allowed.has(item.id));
    const rid = randomUUID();
    const hello = helloSchema.parse({ t: 'hello', rid, client: { app: 'desktop', version: '0.1.0', os: process.platform }, workspaces: requested });
    if (this.stopped) throw new Error('closed');
    const endpoint = new URL('/v1/ws', origin); endpoint.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(endpoint, { headers: { Authorization: `Bearer ${this.options.accessToken}` } });
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      let ready = false;
      const timeout = setTimeout(() => { if (!ready) { this.close(); reject(new Error('timeout')); } }, 10_000);
      this.rejectStart = () => { clearTimeout(timeout); reject(new Error('closed')); };
      socket.addEventListener('open', () => { if (!this.stopped) socket.send(JSON.stringify(hello)); });
      socket.addEventListener('message', event => {
        if (this.stopped || typeof event.data !== 'string') return;
        let raw: unknown;
        try { raw = JSON.parse(event.data); } catch { this.close(); if (!ready) reject(new Error('invalid')); return; }
        if (!ready) {
          const parsed = helloOkSchema.safeParse(raw);
          if (!parsed.success || parsed.data.rid !== rid || parsed.data.subscriptions.length !== requested.length ||
              new Set(parsed.data.subscriptions.map(item => item.workspaceId)).size !== requested.length ||
              parsed.data.subscriptions.some(item => !requested.some(workspace => workspace.id === item.workspaceId))) {
            this.close(); reject(new Error('invalid')); return;
          }
          const subscribed = parsed.data.subscriptions.filter(item => item.status === 'subscribed').map(item => item.workspaceId);
          this.publisher = new QueuePublisher(this.options.queue, me.id as string, subscribed, this.options.trustedTime, message => {
            if (this.stopped || socket.readyState !== WebSocket.OPEN) throw new Error('closed');
            socket.send(JSON.stringify(message));
          });
          try {
            for (const team of subscribed) this.publisher.pump(team);
            this.options.onMessage(parsed.data);
          } catch { this.close(); clearTimeout(timeout); reject(new Error('closed')); return; }
          ready = true; clearTimeout(timeout); this.rejectStart = null;
          resolve();
          return;
        }
        const parsed = serverWsMessageSchema.safeParse(raw);
        if (!parsed.success) { this.close(); return; }
        try { this.publisher?.receive(parsed.data); this.options.onMessage(parsed.data); }
        catch { this.close(); }
      });
      socket.addEventListener('close', () => { clearTimeout(timeout); this.close(); if (!ready) reject(new Error('closed')); });
      socket.addEventListener('error', () => { clearTimeout(timeout); this.close(); if (!ready) reject(new Error('closed')); });
    });
  }

  pump(workspaceId: string): void { if (!this.stopped) this.publisher?.pump(workspaceId); }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.rejectStart?.(); this.rejectStart = null;
    this.publisher?.close(); this.publisher = null;
    this.options.signal.removeEventListener('abort', this.abort);
    try { if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close(); } catch { /* Already closing. */ }
    if (!this.notified) { this.notified = true; try { this.options.onClosed(); } catch { /* The connection is already closed. */ } }
  }
}
