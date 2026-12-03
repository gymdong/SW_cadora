import { describe, expect, it } from 'vitest';
import cases from '../fixtures/ws-server.json';
import { serverWsMessageSchema } from './index';

describe('서버와 공유하는 송신 WebSocket 계약', () => {
  it.each(cases)('$name', ({ message, valid }) => {
    expect(serverWsMessageSchema.safeParse(message).success).toBe(valid);
  });
});
