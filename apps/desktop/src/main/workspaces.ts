/**
 * WorkspaceManager(#24, FR-01·04): 개인 워크스페이스 모델과 로컬 저장.
 * - 워크스페이스마다 폴더·브라우저 세션(persist:ws_<id>)·다운로드 폴더·환경변수가 따로다.
 * - 폴더 경로·탭·환경변수는 이 PC에만 저장한다(PRD §7.4 LocalWorkspaceConfig, 서버 전송 금지).
 */
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { CreateWorkspaceInput, LocalTeamLink, LocalWorkspaceView, WorkspaceState, WorkspaceType } from '../shared/bridge';
import { isReservedEnvName } from './env';
import { emit } from './events';
import { isValidEnvName, maskValue } from './rules';
import { decryptSecret, encryptSecret } from './secrets';
import { readJsonFile, writeJsonAtomic } from './store';

export const WORKSPACE_TYPES: WorkspaceType[] = ['과제', '팀 프로젝트', '개인 프로젝트', '기타'];

export interface StoredTab {
  id: string;
  url: string;
  title: string;
}

interface StoredWorkspace {
  id: string;
  name: string;
  type: WorkspaceType;
  state: WorkspaceState;
  localPath: string;
  partition: string;
  downloadDir: string;
  tabs: StoredTab[];
  activeTabId: string | null;
  /** enc: safeStorage로 암호화한 값, masked: 저장할 때 만든 가린 값(목록을 보여 줄 때 복호화하지 않는다). */
  env: Array<{ name: string; enc: string; masked: string }>;
  /** 연결한 팀(팀 서버의 팀 워크스페이스). 0.5.x에서 만든 목록에는 없다. */
  team?: LocalTeamLink;
  createdAt: string;
}

/** 팀 서버 id(소문자·숫자)와 서비스 id. 저장 파일을 손으로 고쳐도 이상한 값은 버린다. */
const TEAM_ID = /^[a-z0-9]{1,64}$/;
function cleanTeamLink(raw: unknown): LocalTeamLink | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const t = raw as Partial<LocalTeamLink>;
  if (typeof t.id !== 'string' || !TEAM_ID.test(t.id)) return undefined;
  const services: Record<string, boolean> = {};
  if (t.services && typeof t.services === 'object') {
    for (const [k, v] of Object.entries(t.services).slice(0, 500)) if (k.length <= 200 && v === true) services[k] = true;
  }
  const v = Number(t.appliedVersion);
  return { id: t.id, appliedVersion: Number.isInteger(v) && v >= 0 ? v : 0, services, cloned: t.cloned === true };
}

interface StoreFile {
  version: 1;
  workspaces: StoredWorkspace[];
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`;

/**
 * Windows 장치 이름. 점 앞부분이 이 이름이면(NUL.txt, aux.tar.gz) 대소문자와 관계없이 폴더로 쓸 수 없다:
 * 폴더는 만들어져도 그 안에서 터미널·에이전트를 띄우면 다른 폴더(PowerShell 설치 폴더)에서 열렸다.
 */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)$/i;

export function safeFolderName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  const out = s.slice(0, 60).replace(/[. ]+$/, '') || 'workspace';
  // 장치 이름이면 앞에 _를 붙인다(뒤에 붙이면 NUL.txt_처럼 점 앞부분은 그대로라 여전히 장치 이름이다).
  return WINDOWS_DEVICE_NAME.test(out.split('.')[0]!.trim()) ? `_${out}`.slice(0, 60) : out;
}

export function validateName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const n = String(name).replace(/[\u0000-\u001f]/g, '').trim();
  if (!n) throw new Error('이름을 입력해 주세요.');
  if (n.length > 40) throw new Error('이름은 40자 이하로 입력해 주세요.');
  return n;
}

/** 새 워크스페이스·받은 저장소의 기본 위치: 문서\Cadora. 테스트·시연용으로 CADORA_WORKSPACES_ROOT(절대경로)를 주면 그 아래. */
export function defaultWorkspaceRoot(): string {
  const override = process.env['CADORA_WORKSPACES_ROOT'];
  return override && isAbsolute(override) ? override : join(app.getPath('documents'), 'Cadora');
}

export class WorkspaceManager {
  private readonly file = join(app.getPath('userData'), 'workspaces.json');
  private data: StoreFile;
  /**
   * workspaces.json이 있는데 읽지 못했다(깨짐·잠김). 빈 목록으로 시작하지만, 이 목록에 없다는 이유로 다른 데이터
   * (Herdr 세션 등)를 정리하면 안 된다. 원래 파일은 처음 저장하기 전에 옆에 남긴다(<이름>.broken-<시각>).
   */
  readonly loadFailed: boolean;
  private preserved = false;

  constructor() {
    const { value: loaded, ok } = readJsonFile<StoreFile | null>(this.file, { version: 1, workspaces: [] });
    this.loadFailed = !ok;
    if (!ok) console.warn('[cadora] 워크스페이스 목록 파일을 읽지 못했어요. 빈 목록으로 시작하고, 원래 파일은 저장하기 전에 옆에 남겨요.');
    this.data = { version: 1, workspaces: Array.isArray(loaded?.workspaces) ? loaded.workspaces : [] };
    for (const w of this.data.workspaces) {
      const team = cleanTeamLink(w.team);
      if (team && !this.data.workspaces.some((x) => x !== w && x.team?.id === team.id && x.createdAt < w.createdAt)) w.team = team;
      else delete w.team;
    }
    // 앱을 새로 켜면 실행 중이던 화면은 없으므로 active였던 워크스페이스는 background로 돌린다.
    for (const w of this.data.workspaces) if (w.state === 'active') w.state = 'background';
  }

  private save(): void {
    if (this.loadFailed && !this.preserved) {
      this.preserved = true;
      try {
        if (existsSync(this.file)) copyFileSync(this.file, `${this.file}.broken-${Date.now()}`);
      } catch {
        /* 남기지 못해도 저장은 한다 */
      }
    }
    writeJsonAtomic(this.file, this.data);
    emit('workspace:changed', this.list());
  }

  private view(w: StoredWorkspace): LocalWorkspaceView {
    return {
      id: w.id,
      kind: w.team ? 'team' : 'personal',
      name: w.name,
      type: w.type,
      state: w.state,
      localPath: w.localPath,
      partition: w.partition,
      downloadDir: w.downloadDir,
      env: w.env.map((e) => ({ name: e.name, masked: e.masked || '••••' })),
      team: w.team ? { ...w.team, services: { ...w.team.services } } : null,
      createdAt: w.createdAt,
    };
  }

  list(): LocalWorkspaceView[] {
    return this.data.workspaces.map((w) => this.view(w));
  }

  get(id: string): StoredWorkspace {
    const w = this.data.workspaces.find((x) => x.id === id);
    if (!w) throw new Error('워크스페이스를 찾을 수 없어요.');
    return w;
  }

  has(id: string): boolean {
    return this.data.workspaces.some((x) => x.id === id);
  }

  all(): readonly StoredWorkspace[] {
    return this.data.workspaces;
  }

  create(input: CreateWorkspaceInput): LocalWorkspaceView {
    const name = validateName(input.name);
    if (!WORKSPACE_TYPES.includes(input.type)) throw new Error('워크스페이스 종류가 올바르지 않아요.');
    let localPath: string;
    if (input.localPath) {
      if (!isAbsolute(input.localPath)) throw new Error('폴더는 절대경로여야 해요.');
      localPath = resolve(input.localPath);
      if (existsSync(localPath) && !statSync(localPath).isDirectory()) throw new Error('선택한 경로가 폴더가 아니에요.');
    } else {
      localPath = join(defaultWorkspaceRoot(), safeFolderName(name));
    }
    if (this.data.workspaces.some((w) => w.localPath.toLowerCase() === localPath.toLowerCase())) {
      throw new Error('이미 다른 워크스페이스가 쓰는 폴더예요.');
    }
    const team = input.team ? cleanTeamLink({ ...input.team, services: {} }) : undefined;
    if (input.team && !team) throw new Error('팀 정보가 올바르지 않아요.');
    if (team) this.assertTeamFree(team.id, null);
    mkdirSync(localPath, { recursive: true });
    const id = newId('ws');
    const w: StoredWorkspace = {
      id,
      name,
      type: input.type,
      state: 'background',
      localPath,
      partition: `persist:${id}`, // id가 ws_<hex>라 persist:ws_<hex> (API.md §3)
      downloadDir: join(localPath, '자료'),
      tabs: [],
      activeTabId: null,
      env: [],
      ...(team ? { team } : {}),
      createdAt: new Date().toISOString(),
    };
    this.data.workspaces.push(w);
    this.save();
    return this.view(w);
  }

  /** 한 팀은 이 PC의 워크스페이스 하나에만 연결한다. */
  private assertTeamFree(teamId: string, exceptId: string | null): void {
    const other = this.data.workspaces.find((w) => w.id !== exceptId && w.team?.id === teamId);
    if (other) throw new Error(`이 팀은 이미 "${other.name}" 워크스페이스에 연결돼 있어요.`);
  }

  /** 팀에 연결하거나(link) 끊는다(null). 끊어도 폴더·탭·터미널은 그대로다. */
  linkTeam(id: string, link: { teamId: string; appliedVersion: number } | null): LocalWorkspaceView {
    const w = this.get(id);
    if (link === null) delete w.team;
    else {
      const team = cleanTeamLink({ id: link.teamId, appliedVersion: link.appliedVersion, services: {} });
      if (!team) throw new Error('팀 정보가 올바르지 않아요.');
      this.assertTeamFree(team.id, id);
      w.team = w.team?.id === team.id ? { ...w.team, appliedVersion: team.appliedVersion } : team;
    }
    this.save();
    return this.view(w);
  }

  /** 적용한 팀 설정 버전·필요한 서비스 체크를 저장한다. */
  setTeamProgress(id: string, patch: { appliedVersion?: number; serviceId?: string; done?: boolean }): LocalWorkspaceView {
    const w = this.get(id);
    if (!w.team) throw new Error('팀에 연결된 워크스페이스가 아니에요.');
    if (patch.appliedVersion !== undefined) {
      if (!Number.isInteger(patch.appliedVersion) || patch.appliedVersion < 0) throw new Error('설정 버전이 올바르지 않아요.');
      w.team.appliedVersion = patch.appliedVersion;
    }
    if (patch.serviceId !== undefined) {
      if (typeof patch.serviceId !== 'string' || !patch.serviceId || patch.serviceId.length > 200) throw new Error('서비스 정보가 올바르지 않아요.');
      if (patch.done) w.team.services[patch.serviceId] = true;
      else delete w.team.services[patch.serviceId];
    }
    this.save();
    return this.view(w);
  }

  rename(id: string, name: string): LocalWorkspaceView {
    const w = this.get(id);
    w.name = validateName(name);
    this.save();
    return this.view(w);
  }

  remove(id: string): StoredWorkspace {
    const w = this.get(id);
    this.data.workspaces = this.data.workspaces.filter((x) => x.id !== id);
    this.save();
    return w;
  }

  setState(id: string, state: WorkspaceState): void {
    const w = this.get(id);
    if (state === 'active') {
      for (const x of this.data.workspaces) if (x.id !== id && x.state === 'active') x.state = 'background';
    }
    w.state = state;
    this.save();
  }

  /** 여러 워크스페이스의 탭을 한 번에 저장한다(파일은 한 번만 쓴다). 지워진 워크스페이스는 건너뛴다. */
  setTabs(entries: Array<{ id: string; tabs: StoredTab[]; activeTabId: string | null }>): void {
    let changed = false;
    for (const e of entries) {
      if (!this.has(e.id)) continue;
      const w = this.get(e.id);
      w.tabs = e.tabs.slice(0, 30);
      w.activeTabId = e.activeTabId;
      changed = true;
    }
    if (changed) writeJsonAtomic(this.file, this.data); // 탭 변화는 화면에 따로 알린다(browser:tabs)
  }

  async setEnv(id: string, name: string, value: string): Promise<LocalWorkspaceView> {
    const w = this.get(id);
    if (!isValidEnvName(name)) throw new Error('환경변수 이름은 영문·숫자·밑줄만 쓸 수 있어요.');
    // PATH 같은 시스템 값과 Cadora가 넣는 값은 실행할 때 쓰이지 않으므로(env.ts) 저장하지 않고 알려 준다.
    if (isReservedEnvName(name)) throw new Error(`${name}은(는) 시스템이나 Cadora가 정하는 환경변수라 워크스페이스에서 바꿀 수 없어요.`);
    if (typeof value !== 'string' || value.length > 8192) throw new Error('값이 너무 길어요.');
    const enc = await encryptSecret(value);
    w.env = w.env.filter((e) => e.name !== name).concat({ name, enc, masked: maskValue(name, value) });
    this.save();
    return this.view(w);
  }

  removeEnv(id: string, name: string): LocalWorkspaceView {
    const w = this.get(id);
    w.env = w.env.filter((e) => e.name !== name);
    this.save();
    return this.view(w);
  }

  /** main 전용: 복호화한 환경변수. 프로세스를 띄울 때만 쓰고 화면으로 보내지 않는다. */
  async envValues(id: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const e of this.get(id).env) {
      const v = await decryptSecret(e.enc);
      if (v !== null) out[e.name] = v;
    }
    return out;
  }
}
