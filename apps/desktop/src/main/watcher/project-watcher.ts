import { execFile } from 'node:child_process';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { classify, privacyCheck } from '@cadora/core';
import { watch, type FSWatcher } from 'chokidar';
import { resolveProjectFile } from './project-path';

const git = promisify(execFile);
type ChangeType = 'added' | 'modified' | 'deleted';
export interface ObservedFileChange {
  relativePath: string;
  category: 'db-schema' | 'dependency' | 'infra' | 'test' | 'api' | 'ui' | 'docs' | 'code';
  changeType: ChangeType;
  branch: string;
  source: 'watcher' | 'git';
}

/** Emits only approved metadata; workspace ownership and publishing belong to the caller. */
export class ProjectWatcher {
  private watcher: FSWatcher | undefined;
  private previous = new Map<string, ChangeType>();
  private closed = false;
  private generation = 0;
  private recent = new Map<string, { source: ObservedFileChange['source']; at: number }>();
  constructor(private readonly root: string, private readonly emit: (event: ObservedFileChange) => void) {
    if (!isAbsolute(root)) throw new Error('Project root must be absolute');
  }

  private async branch(): Promise<string | null> {
    try {
      const { stdout } = await git('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: this.root, windowsHide: true, maxBuffer: 1024 * 1024 });
      const branch = stdout.trim();
      return branch && privacyCheck({ branch }).every((item) => item.ok) ? branch : null;
    } catch { return null; }
  }

  private async event(path: string, changeType: ChangeType, source: 'watcher' | 'git', branch: string): Promise<ObservedFileChange | null> {
    const relativePath = await resolveProjectFile(this.root, path);
    if (!relativePath) return null;
    const result = classify(relativePath);
    if ('excluded' in result) return null;
    const event: ObservedFileChange = { relativePath, category: result.cat, changeType, branch, source };
    return privacyCheck(event).every((item) => item.ok) ? event : null;
  }

  async start(): Promise<void> {
    if (this.watcher || this.closed) throw new Error('Watcher already started or closed');
    const root = resolve(this.root);
    this.watcher = watch(root, {
      ignoreInitial: true, followSymlinks: false,
      ignored: (path) => {
        const part = relative(root, path).replace(/\\/g, '/');
        return !!part && ('excluded' in classify(part) || 'excluded' in classify(`${part}/_`));
      },
    });
    const handle = (changeType: ChangeType) => (path: string) => { void this.observe(path, changeType); };
    this.watcher.on('add', handle('added')).on('change', handle('modified')).on('unlink', handle('deleted'));
    // Do not log filesystem errors: error messages may contain local absolute paths.
    this.watcher.on('error', () => {});
    await new Promise<void>((resolve, reject) => {
      this.watcher!.once('ready', resolve).once('error', () => reject(new Error('Unable to start file watcher')));
    });
  }

  private async observe(path: string, changeType: ChangeType): Promise<void> {
    const branch = await this.branch();
    if (!branch || this.closed) return;
    const event = await this.event(path, changeType, 'watcher', branch);
    if (event && !this.closed) this.deliver(event);
  }

  /** Poll on the caller's schedule; first poll establishes a baseline. */
  async pollGit(): Promise<void> {
    const generation = ++this.generation;
    try {
      const branch = await this.branch();
      if (!branch) return;
      // Porcelain paths are repository-relative even when cwd is a nested workspace.
      const prefixResult = await git('git', ['rev-parse', '--show-prefix'], { cwd: this.root, windowsHide: true });
      const prefix = prefixResult.stdout.replace(/\r?\n$/, '');
      const { stdout } = await git('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--', '.'], { cwd: this.root, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
      const next = new Map<string, ChangeType>();
      const events: ObservedFileChange[] = [];
      for (const entry of stdout.split('\0')) {
        if (entry.length < 4 || entry[2] !== ' ') continue;
        const status = entry.slice(0, 2);
        const changeType: ChangeType = status.includes('D') ? 'deleted' : status.includes('A') || status === '??' ? 'added' : 'modified';
        const repositoryPath = entry.slice(3);
        if (!repositoryPath.startsWith(prefix)) continue;
        const name = repositoryPath.slice(prefix.length);
        if (isAbsolute(name)) continue;
        const event = await this.event(join(this.root, name), changeType, 'git', branch);
        if (!event) continue;
        next.set(event.relativePath, changeType);
        if (this.previous.has(event.relativePath) && this.previous.get(event.relativePath) !== changeType || !this.previous.has(event.relativePath)) events.push(event);
      }
      if (this.closed || generation !== this.generation) return;
      const initialized = this.gitInitialized;
      this.gitInitialized = true;
      this.previous = next;
      if (initialized) for (const event of events) this.deliver(event);
    } catch { /* Git failures do not emit raw stderr or replace the baseline. */ }
  }
  private gitInitialized = false;

  private deliver(event: ObservedFileChange): void {
    const now = Date.now();
    for (const [key, value] of this.recent) if (now - value.at > 1000) this.recent.delete(key);
    const key = `${event.branch}\0${event.relativePath}\0${event.changeType}`;
    const last = this.recent.get(key);
    if (last && last.source !== event.source && now - last.at <= 1000) return;
    this.recent.set(key, { source: event.source, at: now });
    this.emit(event);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.generation++;
    await this.watcher?.close();
    this.previous.clear();
    this.recent.clear();
  }
}
