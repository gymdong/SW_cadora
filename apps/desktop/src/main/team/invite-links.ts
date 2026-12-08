/** Accept only the app's exact invite URL shape, never arbitrary URLs or paths. */
export function inviteCodeFromUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = /^cadora:\/\/invite\/([a-zA-Z0-9_-]{1,200})$/.exec(raw);
  return match?.[1] ?? null;
}

/** Keep startup links until the application renderer has installed its listener. */
export class InviteLinkQueue {
  private pending: string[] = [];
  private deliver: ((code: string) => void) | null = null;
  receive(raw: unknown): void {
    const code = inviteCodeFromUrl(raw);
    if (!code) return;
    if (this.deliver) this.deliver(code);
    else if (this.pending.length < 20) this.pending.push(code);
  }
  ready(deliver: (code: string) => void): void {
    this.deliver = deliver;
    for (const code of this.pending.splice(0)) deliver(code);
  }
  pause(): void { this.deliver = null; }
}
