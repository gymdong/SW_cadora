import { z } from 'zod';
import { roleSchema, sharedConfigSchema, userSchema, webUrlSchema, workspaceSchema, workspaceTypeSchema } from './domain';
import { workspaceNameSchema } from './inputs';

const token = z.string().min(1);
export const deviceCodeSchema = z.strictObject({ deviceCode: token, userCode: token, verificationUri: z.string(), interval: z.number().int().positive(), expiresIn: z.number().int().positive() });
export const devicePollSchema = z.strictObject({ deviceCode: token });
export const tokenPairSchema = z.strictObject({ accessToken: token, refreshToken: token });
export const authSuccessSchema = tokenPairSchema.extend({ user: userSchema });
export const authPendingSchema = z.strictObject({ status: z.literal('pending') });
export const refreshRequestSchema = z.strictObject({ refreshToken: token });
export const workspaceCreateSchema = z.strictObject({ name: workspaceNameSchema, type: workspaceTypeSchema, config: sharedConfigSchema.optional() });
export const workspacePatchSchema = z.strictObject({ name: workspaceNameSchema.optional(), discordUrl: webUrlSchema.nullable().optional() }).refine((patch) => patch.name !== undefined || patch.discordUrl !== undefined);
export const workspaceDetailSchema = workspaceSchema.extend({ myRole: roleSchema });
export const inviteRequestSchema = z.strictObject({ role: z.enum(['MEMBER', 'VIEWER']), expiresInHours: z.number().int().min(1).max(720) });
export const privacySettingSchema = z.strictObject({ shareTaskTitle: z.boolean() });
export const alertActionSchema = z.strictObject({ action: z.enum(['dismiss', 'notified', 'handled']) });
export const alertFeedbackSchema = z.strictObject({ useful: z.boolean(), note: z.string().optional() });
