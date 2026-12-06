import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import * as pty from 'node-pty';
import { terminalData, terminalSize } from './terminal-input';

const execFileAsync = promisify(execFile);
const BASE_ENV = new Set(['systemroot', 'windir', 'comspec', 'path', 'pathext', 'temp', 'tmp', 'userprofile', 'username', 'homedrive', 'homepath', 'appdata', 'localappdata', 'programdata', 'programfiles', 'programfiles(x86)', 'psmodulepath', 'systemdrive', 'number_of_processors', 'processor_architecture', 'os', 'home', 'user', 'shell', 'lang', 'tmpdir']);
const NETWORK_ENV = new Set(['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'ssl_cert_file', 'ssl_cert_dir', 'node_extra_ca_certs']);
const reservedWorkspaceEnv = (key: string): boolean => BASE_ENV.has(key.toLowerCase()) || key.toLowerCase().startsWith('cadora_') || key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath';
const reservedAgentEnv = (key: string): boolean => BASE_ENV.has(key.toLowerCase()) || key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath';

type Disposable = { dispose(): void };
type ProcessEntry = { workspaceId: string; process: pty.IPty; stopping?: Promise<void> };
type Workspace = { root: string; env: Record<string, string> };

/** Main-only optional PTY adapter; ownership, approvals and publication remain with its caller. */
export class PtyRuntime {
  readonly kind = 'pty' as const;
  private readonly workspaces = new Map<string, Workspace>();
  private readonly processes = new Map<string, ProcessEntry>();
  private disposed = false;

  async ensureWorkspace(ws: { id: string; cwd: string; env: Record<string, string> }): Promise<void> {
    if (this.disposed || !ws.id || !isAbsolute(ws.cwd) || this.workspaces.has(ws.id) || Object.keys(ws.env).some(reservedWorkspaceEnv)) throw new Error('Invalid workspace');
    const root = await realpath(ws.cwd);
    if (this.disposed || this.workspaces.has(ws.id)) throw new Error('Invalid workspace');
    this.workspaces.set(ws.id, { root, env: { ...ws.env } });
  }

  async startAgent(opts: { wsId: string; runId: string; tool: 'claude-code' | 'codex'; cwd: string; env: Record<string, string>; args?: string[] }): Promise<{ handle: string }> {
    if (!opts.runId || (opts.tool !== 'claude-code' && opts.tool !== 'codex') || Object.keys(opts.env).some(reservedAgentEnv)) throw new Error('Invalid agent');
    return this.start(opts.wsId, opts.cwd, opts.tool === 'claude-code' ? 'claude' : 'codex', opts.args ?? [], opts.env);
  }

  async openTerminal(wsId: string, shell?: 'powershell' | 'cmd'): Promise<{ handle: string }> {
    const ws = this.workspace(wsId);
    if (shell !== undefined && shell !== 'powershell' && shell !== 'cmd') throw new Error('Invalid shell');
    if (process.platform !== 'win32' && shell) throw new Error('Shell unavailable');
    const file = process.platform === 'win32' ? (shell === 'cmd' ? 'cmd.exe' : 'powershell.exe') : '/bin/sh';
    return this.start(wsId, ws.root, file, shell === 'cmd' || process.platform !== 'win32' ? [] : ['-NoLogo', '-NoProfile'], {});
  }

  private workspace(id: string): Workspace {
    const ws = this.workspaces.get(id);
    if (this.disposed || !ws) throw new Error('Workspace not found');
    return ws;
  }

  private async start(wsId: string, cwd: string, file: string, args: string[], extra: Record<string, string>): Promise<{ handle: string }> {
    const ws = this.workspace(wsId);
    if (!isAbsolute(cwd)) throw new Error('Invalid working directory');
    const actual = await realpath(cwd);
    const inside = relative(ws.root, actual);
    if (inside === '..' || inside.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(inside)) throw new Error('Working directory outside workspace');
    if (this.workspace(wsId) !== ws) throw new Error('Workspace not found');
    const env: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [key, value] of Object.entries(process.env)) if ((BASE_ENV.has(key.toLowerCase()) || NETWORK_ENV.has(key.toLowerCase())) && value !== undefined) env[key] = value;
    Object.assign(env, ws.env, extra);
    if (process.platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1';
    const child = pty.spawn(file, args, { cwd: resolve(actual), env, cols: 80, rows: 24, name: 'xterm-256color' });
    const handle = randomUUID();
    const entry: ProcessEntry = { workspaceId: wsId, process: child };
    this.processes.set(handle, entry);
    child.onExit(() => { if (this.processes.get(handle) === entry) this.processes.delete(handle); });
    return { handle };
  }

  private entry(wsId: string, handle: string): ProcessEntry {
    const entry = this.processes.get(handle);
    if (!entry || entry.workspaceId !== wsId || entry.stopping) throw new Error('Process not found');
    return entry;
  }
  write(wsId: string, handle: string, data: string): void {
    this.entry(wsId, handle).process.write(terminalData(data));
  }
  resize(wsId: string, handle: string, cols: number, rows: number): void {
    terminalSize(cols, rows);
    this.entry(wsId, handle).process.resize(cols, rows);
  }
  onData(wsId: string, handle: string, listener: (data: string) => void): Disposable { return this.entry(wsId, handle).process.onData(listener); }
  onExit(wsId: string, handle: string, listener: (exit: { exitCode: number; signal?: number }) => void): Disposable { return this.entry(wsId, handle).process.onExit(listener); }

  async stop(wsId: string, handle: string): Promise<void> {
    const entry = this.processes.get(handle);
    if (!entry || entry.workspaceId !== wsId) throw new Error('Process not found');
    if (entry.stopping) return entry.stopping;
    entry.stopping = this.terminate(entry).catch(() => {
      entry.stopping = undefined;
      throw new Error('Unable to stop process tree');
    });
    return entry.stopping;
  }
  private async terminate(entry: ProcessEntry): Promise<void> {
    let failed = false;
    if (process.platform === 'win32') {
      try { await execFileAsync('taskkill', ['/PID', String(entry.process.pid), '/T', '/F'], { windowsHide: true }); } catch { failed = true; }
    }
    try { entry.process.kill(); } catch { failed = true; }
    if (failed) throw new Error('Unable to stop process tree');
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    const stops = [...this.processes.entries()].map(([handle, entry]) => this.stop(entry.workspaceId, handle));
    const results = await Promise.allSettled(stops);
    this.workspaces.clear();
    if (results.some((result) => result.status === 'rejected')) throw new Error('Unable to stop all processes');
  }
}
