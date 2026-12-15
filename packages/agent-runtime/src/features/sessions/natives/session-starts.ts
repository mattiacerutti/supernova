import {SendCancelledError} from "@supernova/contracts/services/chat/procedures";
import {CreateSessionError} from "@supernova/contracts/services/sessions/procedures";

/** Stop for a session whose first message is still being sent, possibly before its chat host exists. */
export class SessionStart {
  private cancelled = false;
  private stopSend: (() => Promise<unknown>) | undefined;

  public throwIfCancelled(): void {
    if (this.cancelled) throw new SendCancelledError();
  }

  /** From here on, Stop goes to the session's chat. */
  public sending(stop: () => Promise<unknown>): void {
    this.stopSend = stop;
  }

  public async cancel(): Promise<void> {
    this.cancelled = true;
    await this.stopSend?.();
  }
}

export class SessionStarts {
  private readonly starts = new Map<string, SessionStart>();

  public begin(sessionId: string): SessionStart {
    if (this.starts.has(sessionId)) throw new CreateSessionError({message: "A session with this id already exists."});
    const start = new SessionStart();
    this.starts.set(sessionId, start);
    return start;
  }

  public end(sessionId: string): void {
    this.starts.delete(sessionId);
  }

  public async cancel(sessionId: string): Promise<void> {
    await this.starts.get(sessionId)?.cancel();
  }
}
