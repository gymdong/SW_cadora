import { HookReceiver, type HookEvent } from '../hooks/hook-receiver';
import { FileChangeCoalescer } from './file-change-coalescer';
import { ProjectWatcher, type ObservedFileChange } from './project-watcher';

type Observation = HookEvent | ObservedFileChange;

/** Main-process boundary; the workspace owner controls its lifecycle and publication. */
export class WorkspaceObservation {
  private readonly receiver: HookReceiver;
  private readonly coalescer: FileChangeCoalescer;
  private readonly watcher: ProjectWatcher;
  private state: 'new' | 'starting' | 'ready' | 'closed' = 'new';
  private url: string | undefined;
  private startup: Promise<void> | undefined;
  private shutdown: Promise<void> | undefined;

  constructor(private readonly root: string, emit: (event: Observation) => void) {
    this.coalescer = new FileChangeCoalescer(emit);
    this.receiver = new HookReceiver((event) => {
      if (event.type === 'file_change') this.coalescer.accept(event);
      else if (this.state === 'ready') emit(event);
    });
    this.watcher = new ProjectWatcher(root, (event) => this.coalescer.accept(event));
  }

  async start(): Promise<void> {
    if (this.state !== 'new') throw new Error('Observation already started or closed');
    this.state = 'starting';
    this.startup = this.startResources();
    try {
      await this.startup;
      if (this.state !== 'starting') throw new Error('Observation closed');
      this.state = 'ready';
    } catch {
      await this.close();
      throw new Error('Unable to start observation');
    }
  }

  private async startResources(): Promise<void> {
    this.url = await this.receiver.start();
    if (this.state !== 'starting') return;
    await this.watcher.start();
    if (this.state === 'starting') await this.watcher.pollGit();
  }

  registerRun(runId: string): Record<string, string> {
    if (this.state !== 'ready' || !this.url) throw new Error('Observation unavailable');
    return { CADORA_HOOK_URL: this.url, CADORA_HOOK_TOKEN: this.receiver.register(runId, this.root), CADORA_RUN_ID: runId };
  }

  unregisterRun(runId: string): void { this.receiver.unregister(runId); }

  async pollGit(): Promise<void> {
    if (this.state !== 'ready') throw new Error('Observation unavailable');
    await this.watcher.pollGit();
  }

  async close(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.state = 'closed';
    this.url = undefined;
    this.coalescer.close();
    this.shutdown = (async () => {
      await this.startup?.catch(() => {});
      this.url = undefined;
      await Promise.all([this.watcher.close(), this.receiver.close()]);
    })();
    return this.shutdown;
  }
}
