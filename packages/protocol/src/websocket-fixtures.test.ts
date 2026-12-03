import { describe, expect, it } from 'vitest';
import cases from '../fixtures/ws.json';
import { helloSchema, pingSchema, presenceUpdateSchema, snapshotApplySchema, snapshotSubscribeSchema } from './index';

describe('서버와 공유하는 WebSocket 계약', () => {
  it.each(cases)('$name', ({ message, valid }) => {
    const schema = message.t === 'hello' ? helloSchema : message.t === 'snapshot.apply' ? snapshotApplySchema : message.t === 'ping' ? pingSchema : message.t === 'presence.update' ? presenceUpdateSchema : snapshotSubscribeSchema;
    expect(schema.safeParse(message).success).toBe(valid);
  });
});
