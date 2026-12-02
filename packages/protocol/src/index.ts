/**
 * Cadora 공통 계약(데스크톱 쪽) — 서버 REST · WebSocket · 데스크톱 IPC의 타입과 zod 검증 스키마를 둘 곳이다.
 * 기준은 docs/API.md와 공통 계약 사례다. Java 서버는 자체 DTO·검증을 쓰고 같은 사례로 일치를 확인한다(API.md 머리말).
 * 스키마는 #23에서 채운다.
 *
 * 경계: 순수 TypeScript만 쓴다. 데스크톱 main·preload·renderer가 모두 import하므로 DOM·Node API를 쓰지 않는다.
 */

/** 이벤트 스키마 버전 — API.md §2.3 `EventBase.v`. */
export const PROTOCOL_VERSION = 1;

/** 서버 REST·WebSocket 경로 접두사 — API.md §0 Base URL `https://<host>/v1`. */
export const API_PREFIX = '/v1';

export { apiErrorSchema, seqSchema } from './common';
export type { ApiError, Seq } from './common';
export { teamEventSchema } from './events';
export type { TeamEvent } from './events';
export { ipcErrorSchema, ipcEnvelopeSchema, unwrapIpcEnvelope } from './ipc';
export type { IpcError, IpcEnvelope } from './ipc';
export { ackSchema, helloOkSchema, helloSchema, pingSchema, presenceUpdateSchema, publishSchema, snapshotApplySchema, snapshotReadySchema, snapshotSubscribedSchema, snapshotSubscribeSchema, stateChangedSchema } from './websocket';
export { agentStatusSchema, memberSchema, onboardingSchema, roleSchema, userSchema, workspaceSchema, workspaceTypeSchema } from './domain';
export type { Member, Role, User, Workspace, WorkspaceType } from './domain';
export { sharedConfigSchema, viewerConfigSchema } from './domain';
export type { SharedConfig, ViewerConfig } from './domain';
export type { AgentStatus, Alert, CadoraAPI, CadoraEvents, LocalAgentRunInfo, LocalWorkspace, LocalWorkspaceSettings, Me, ProcessInfo, Rect, RunStatus, TabInfo, Tool } from './cadora-api';
export { alertSchema } from './domain';
export { configUpdatedSchema, memberUpdatedSchema, presenceSchema, serverErrorSchema, serverEventSchema } from './websocket';
export { alertCausedSchema, alertMessageSchema, clientWsMessageSchema, pongSchema, serverWsMessageSchema } from './websocket';
export { configHistoryLimitSchema, eventLimitSchema, taskTitleSchema, workspaceNameSchema } from './inputs';
export { agentRunInfoSchema, configSnapshotSchema } from './domain';
export { snapshotSchema } from './snapshot';
export type { SyncSnapshot } from './snapshot';
export { alertActionSchema, alertFeedbackSchema, authPendingSchema, authSuccessSchema, deviceCodeSchema, devicePollSchema, inviteRequestSchema, privacySettingSchema, refreshRequestSchema, tokenPairSchema, workspaceCreateSchema, workspaceDetailSchema, workspacePatchSchema } from './rest';
