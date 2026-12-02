/** 순수 TypeScript 공통 규칙. DOM과 Node API에 의존하지 않는다. */
export { maskEnv, maskSecrets, suggestBranch, titleSimilarity } from './text';
export { privacyCheck } from './privacy';
export type { PrivacyCheckResult } from './privacy';
export { toRelative, dirKey } from './paths';
export { classify } from './classify';
export type { Category, Classification } from './classify';
export { computeAlerts } from './alerts';
export type { AlertInput, RuleAlert, RuleFile, RuleRun } from './alerts';
