/**
 * ProjectWatcher(#19·#35, FR-12): 워크스페이스 폴더의 파일 변경을 감시해 상대경로·분류만 만든다.
 * - 스파이크 #19 결과대로 @parcel/watcher를 쓴다(제외 폴더를 네이티브에서 걸러 node_modules 폭주에도 CPU가 거의 안 든다).
 * - 민감 파일(.env·키 등)과 제외 경로는 이벤트를 만들지 않는다.
 * - 같은 파일을 hook과 감시기가 모두 잡으면 hook 쪽만 보낸다(API.md §4.3). 감시 이벤트는 700ms 기다렸다가 보낸다.
 * - 폴더 생성·변경은 이벤트로 만들지 않는다. 워크스페이스 다운로드 폴더(기본 자료/)도 감시하지 않는다
 *   (개인이 받은 파일 이름이 팀 이벤트로 나가지 않게, FR-18).
 * - 감시 방식(backend)은 운영체제별로 정해 준다. 정하지 않으면 @parcel/watcher가 먼저 `watchman` 명령을 셸로 찾아보는데,
 *   Windows에서는 cmd가 "'watchman'은(는) 내부 또는 외부 명령…이 아닙니다"를 앱 출력에 남기고, 현재 폴더에 있는
 *   watchman.cmd·.bat도 찾아 실행할 수 있다. watchman이 설치된 PC에서는 다른 감시 방식으로 바뀌기도 한다.
 */
import watcher, { type AsyncSubscription } from '@parcel/watcher';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FileChange } from '../shared/bridge';
import { emit } from './events';
import { EXCLUDED_DIRS, NESTED_EXCLUDED_RE, classify, toRelative } from './rules';

/** 운영체제별 감시 방식. 목록에 없는 운영체제는 @parcel/watcher 기본값을 쓴다. */
export function watcherBackend(platform: NodeJS.Platform = process.platform): 'windows' | 'fs-events' | 'inotify' | undefined {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'fs-events';
  if (platform === 'linux') return 'inotify';
  return undefined;
}

const HOOK_WINDOW_MS = 1000;
const WATCH_DELAY_MS = 700;

interface WsWatch {
  root: string;
  sub: AsyncSubscription | null;
  /** 구독을 기다리는 중(watch가 겹쳐 불려도 한 번만 구독) */
  starting: boolean;
  pending: Map<string, NodeJS.Timeout>;
  /** 묶는 동안 본 감시 이벤트(생김이 있었는지, 마지막 종류) */
  kinds: Map<string, { created: boolean; last: 'create' | 'update' | 'delete' }>;
  hookSeen: Map<string, number>;
  recent: FileChange[];
  branch: { value: string; at: number };
}

export function readBranch(root: string): string {
  try {
    const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8').trim();
    const m = head.match(/^ref: refs\/heads\/(.+)$/);
    return m ? m[1]! : head.slice(0, 7);
  } catch {
    return '-';
  }
}

/** 묶은 감시 이벤트 → 변경 종류. 생겼다가 지워졌으면 null(보내지 않는다). */
export function changeTypeOf(k: { created: boolean; last: 'create' | 'update' | 'delete' } | undefined): FileChange['changeType'] | null {
  if (!k) return 'modified';
  if (k.last === 'delete') return k.created ? null : 'deleted';
  return k.created ? 'added' : 'modified';
}

export class ProjectWatcher {
  private readonly ws = new Map<string, WsWatch>();
  private readonly listeners: Array<(c: FileChange) => void> = [];

  /** 변경이 생길 때마다(팀 실시간 동기화가 쓴다). */
  onChange(fn: (c: FileChange) => void): void {
    this.listeners.push(fn);
  }

  private entry(wsId: string, root: string): WsWatch {
    let w = this.ws.get(wsId);
    if (!w) {
      w = { root, sub: null, starting: false, pending: new Map(), kinds: new Map(), hookSeen: new Map(), recent: [], branch: { value: '-', at: 0 } };
      this.ws.set(wsId, w);
    }
    return w;
  }

  private branch(w: WsWatch): string {
    if (Date.now() - w.branch.at > 2000) w.branch = { value: readBranch(w.root), at: Date.now() };
    return w.branch.value;
  }

  private push(wsId: string, w: WsWatch, change: FileChange): void {
    w.recent.push(change);
    if (w.recent.length > 50) w.recent.splice(0, w.recent.length - 50);
    emit('file:changed', change);
    for (const fn of this.listeners) {
      try {
        fn(change);
      } catch {
        /* 듣는 쪽 오류는 감시에 영향을 주지 않는다 */
      }
    }
  }

  async watch(wsId: string, root: string, downloadDir?: string): Promise<void> {
    const w = this.entry(wsId, root);
    if (w.sub || w.starting) return; // 이미 감시 중이거나 구독하는 중(두 번 구독하면 앞의 것이 풀리지 않고 남는다)
    w.starting = true;
    const dl = downloadDir ? toRelative(downloadDir, root) : null;
    let sub: AsyncSubscription;
    try {
      sub = await watcher.subscribe(
        root,
        (err, events) => {
          if (err || this.ws.get(wsId) !== w) return; // 지운 워크스페이스(풀기 직전 구독)의 이벤트는 버린다
          for (const e of events) {
            const rel = toRelative(e.path, root);
            const c = classify(rel);
            if (c.excluded || !rel) continue;
            if (dl && (rel === dl || rel.startsWith(dl + '/'))) continue;
            if (rel === '.claude/settings.local.json') continue; // Cadora가 넣는 개인 hook 설정(git에서도 빠져 있다)
            if (e.type !== 'delete') {
              try {
                if (statSync(e.path).isDirectory()) continue;
              } catch {
                continue; // 이미 사라진 경로
              }
            }
            const prev = w.pending.get(rel);
            if (prev) clearTimeout(prev);
            const kind = w.kinds.get(rel);
            w.kinds.set(rel, { created: (kind?.created ?? false) || e.type === 'create', last: e.type });
            w.pending.set(
              rel,
              setTimeout(() => {
                w.pending.delete(rel);
                const changeType = changeTypeOf(w.kinds.get(rel));
                w.kinds.delete(rel);
                const seen = w.hookSeen.get(rel);
                if (seen && Date.now() - seen < HOOK_WINDOW_MS + WATCH_DELAY_MS) return;
                if (!changeType) return; // 잠깐 생겼다 사라진 파일
                this.push(wsId, w, {
                  wsId,
                  relativePath: rel,
                  category: c.cat,
                  label: c.label,
                  shared: c.shared,
                  branch: this.branch(w),
                  source: 'watcher',
                  changeType,
                  at: new Date().toISOString(),
                });
              }, WATCH_DELAY_MS),
            );
          }
        },
        { ignore: [...EXCLUDED_DIRS, NESTED_EXCLUDED_RE, ...(dl ? [dl] : [])], backend: watcherBackend() },
      );
    } finally {
      w.starting = false;
    }
    // 구독하는 사이에 워크스페이스가 지워졌으면(unwatch) 바로 푼다. 안 그러면 지운 워크스페이스의 변경 알림이 계속 온다.
    if (this.ws.get(wsId) !== w) {
      await sub.unsubscribe();
      return;
    }
    w.sub = sub;
  }

  /** hook(PostToolUse)이 알려 준 변경: 바로 보내고, 같은 경로의 감시 이벤트는 버린다. */
  fromHook(wsId: string, root: string, runId: string, f: { relativePath: string; category: FileChange['category']; label: string; shared: boolean }): void {
    const w = this.entry(wsId, root);
    w.hookSeen.set(f.relativePath, Date.now());
    const pending = w.pending.get(f.relativePath);
    if (pending) {
      clearTimeout(pending);
      w.pending.delete(f.relativePath);
    }
    // 감시기가 먼저 본 것이 있으면 그 종류를 따른다(새로 만든 파일이면 '생김').
    const changeType = changeTypeOf(w.kinds.get(f.relativePath)) ?? 'modified';
    w.kinds.delete(f.relativePath);
    this.push(wsId, w, { wsId, ...f, branch: this.branch(w), source: 'hook:PostToolUse', changeType, runId, at: new Date().toISOString() });
  }

  recent(wsId: string): FileChange[] {
    return [...(this.ws.get(wsId)?.recent ?? [])].reverse();
  }

  async unwatch(wsId: string): Promise<void> {
    const w = this.ws.get(wsId);
    if (!w) return;
    for (const t of w.pending.values()) clearTimeout(t);
    this.ws.delete(wsId);
    await w.sub?.unsubscribe();
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.ws.keys()].map((id) => this.unwatch(id)));
  }
}
