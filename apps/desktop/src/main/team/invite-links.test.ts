import { expect, it, vi } from 'vitest';
import { inviteCodeFromUrl, InviteLinkQueue } from './invite-links';

it('only accepts exact invite URLs and queues them until the listener is ready', () => {
  for (const invalid of ['https://invite/a', 'cadora://invite/a?x=1', 'cadora://invite/a/b', 'cadora://invite/%61', 'cadora://invite/', 'cadora://invite/' + 'a'.repeat(201)]) expect(inviteCodeFromUrl(invalid)).toBeNull();
  const queue = new InviteLinkQueue();
  const deliver = vi.fn();
  queue.receive('cadora://invite/first'); queue.receive('cadora://invite/second');
  expect(deliver).not.toHaveBeenCalled();
  queue.ready(deliver);
  expect(deliver.mock.calls).toEqual([['first'], ['second']]);
  queue.pause(); queue.receive('cadora://invite/third');
  expect(deliver).toHaveBeenCalledTimes(2);
  queue.ready(deliver);
  expect(deliver).toHaveBeenLastCalledWith('third');
});
