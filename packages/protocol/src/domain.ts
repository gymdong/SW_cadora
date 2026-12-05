import { z } from 'zod';

export const roleSchema = z.enum(['LEADER', 'MEMBER', 'VIEWER']);
export const workspaceTypeSchema = z.enum(['DEV_TEAM', 'ASSIGNMENT', 'CONTEST', 'CUSTOM']);
export const userSchema = z.strictObject({ id: z.string().min(1), displayName: z.string(), avatarUrl: z.string().nullable() });
export const workspaceSchema = z.strictObject({ id: z.string().min(1), name: z.string(), type: workspaceTypeSchema, configVersion: z.number().int().nonnegative(), discordUrl: z.string().nullable() });
export const agentStatusSchema = z.enum(['working', 'waiting', 'idle', 'done', 'unknown']);
export const onboardingSchema = z.strictObject({
  steps: z.array(z.strictObject({ id: z.enum(['clone', 'install', 'secrets', 'services', 'server']), status: z.enum(['pending', 'running', 'done', 'failed', 'skipped']), detail: z.string().optional() })),
  services: z.array(z.strictObject({ id: z.string(), done: z.boolean() })),
});
export const memberSchema = z.strictObject({ userId: z.string().min(1), displayName: z.string(), role: roleSchema, appliedVersion: z.number().int().nonnegative(), onboarding: onboardingSchema.nullable(), online: z.boolean() });
export type Role = z.infer<typeof roleSchema>;
export type WorkspaceType = z.infer<typeof workspaceTypeSchema>;
export type User = z.infer<typeof userSchema>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type Member = z.infer<typeof memberSchema>;

export const safeUrlSchema = z.string().max(2048).refine((url) => !url.includes('\\') && ![...url].some((char) => char.codePointAt(0)! <= 32 || char.codePointAt(0) === 127) && !/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*@/.test(url));
/** 고정 탭·자료·서비스·Discord 링크는 http(s) 주소만 받는다(서버 ConfigValidator와 같은 판정). */
export const webUrlSchema = safeUrlSchema.refine((url) => /^https?:\/\/[^/?#]/i.test(url));
/** 저장소는 http(s)·ssh·git URL 또는 git@host:path. 호스트·사용자는 영숫자로 시작해 '-' 옵션 주입을 막는다. */
export const repoUrlSchema = safeUrlSchema.refine((url) => /^(?:(?:https?|ssh|git):\/\/[A-Za-z0-9[][\s\S]*|[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[\s\S]+)$/i.test(url));
/** git 브랜치 이름 규칙(git check-ref-format)의 핵심만 검사한다. */
export const branchNameSchema = z.string().max(255).refine((name) => ![...name].some((char) => char.codePointAt(0)! <= 32 || char.codePointAt(0) === 127) && /^(?!-)(?!\/)(?![\s\S]*(?:\.\.|\/\/|@\{|\/\.))(?![\s\S]*(?:\/|\.lock|\.)$)[^~^:?*[\\]{1,255}$/.test(name));
const linkSchema = z.strictObject({ id: z.string(), title: z.string(), url: webUrlSchema });
const uniqueBy = <T>(items: T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
export const sharedConfigSchema = z.strictObject({
  repo: z.strictObject({ url: repoUrlSchema, baseBranch: branchNameSchema }).nullable(),
  scripts: z.array(z.strictObject({ id: z.string(), name: z.string(), command: z.string(), autoStart: z.boolean(), requiresApproval: z.boolean(), port: z.number().int().optional(), host: z.string().optional() })).refine((items) => uniqueBy(items, (item) => item.id)),
  pinnedTabs: z.array(linkSchema).refine((items) => uniqueBy(items, (item) => item.id)), materials: z.array(linkSchema).refine((items) => uniqueBy(items, (item) => item.id)),
  services: z.array(z.strictObject({ id: z.string(), name: z.string(), url: webUrlSchema })).refine((items) => uniqueBy(items, (item) => item.id)),
  aiRules: z.strictObject({ path: z.string(), content: z.string() }).nullable(),
  secrets: z.array(z.strictObject({ name: z.string() })).refine((items) => uniqueBy(items, (item) => item.name)),
  watch: z.strictObject({ extraIgnore: z.array(z.string()) }),
});
export type SharedConfig = z.infer<typeof sharedConfigSchema>;
export const viewerConfigSchema = sharedConfigSchema.pick({ repo: true, pinnedTabs: true, materials: true, services: true });
export type ViewerConfig = z.infer<typeof viewerConfigSchema>;
export const alertSchema = z.strictObject({
  id: z.string().min(1), workspaceId: z.string().min(1), recipientId: z.string().min(1), key: z.string().min(1),
  type: z.enum(['db', 'dep', 'env', 'sim']), severity: z.enum(['high', 'medium', 'info']), title: z.string(), fromUserId: z.string().min(1),
  file: z.string().optional(), branch: z.string().optional(), myRunId: z.string().optional(), otherRunId: z.string().optional(),
  rule: z.string(), evidence: z.array(z.uuidv4()).min(1), actions: z.array(z.enum(['notify', 'evidence', 'restart', 'peek', 'dismiss'])),
  status: z.enum(['new', 'dismissed', 'notified', 'handled']), createdAt: z.iso.datetime({ offset: true }),
});
export const agentRunInfoSchema = z.strictObject({
  id: z.uuidv4(), workspaceId: z.string().min(1), userId: z.string().min(1), tool: z.enum(['claude-code', 'codex', 'other']),
  taskTitle: z.string().nullable(), branch: z.string(), runStatus: z.enum(['running', 'stopped', 'exited', 'error']),
  agentStatus: agentStatusSchema, observe: z.enum(['hooks', 'herdr', 'process']), lastActivityAt: z.iso.datetime({ offset: true }).nullable(),
});
export const configSnapshotSchema = z.strictObject({ version: z.number().int().positive(), config: sharedConfigSchema, authorId: z.string().min(1), createdAt: z.iso.datetime({ offset: true }) });
