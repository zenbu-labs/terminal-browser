import type { CdpMessage, CdpTransport } from "./pipe";

export interface CdpClient {
  receive(message: CdpMessage): void;
  closed(): void;
}

export interface CdpConnection {
  send(message: CdpMessage): void;
  close(): void;
}

interface Owner {
  client: CdpClient;
  root: string;
  sessions: Set<string>;
  pending: Set<number>;
}

export class CdpHub {
  private nextId = 0;
  private readonly waiting = new Map<number, (message: CdpMessage) => void>();
  private readonly owners = new Map<string, Owner>();

  constructor(private readonly transport: CdpTransport) {
    transport.onMessage((message) => this.route(message));
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      this.forward({ method, params }, (reply) => {
        if (reply.error) reject(new Error(reply.error.message));
        else resolve(reply.result ?? {});
      });
    });
  }

  connect(client: CdpClient, targetId: string | null): Promise<CdpConnection> {
    const message: CdpMessage = targetId
      ? { method: "Target.attachToTarget", params: { targetId, flatten: true } }
      : { method: "Target.attachToBrowserTarget" };
    return new Promise((resolve, reject) => {
      this.forward(message, (reply) => {
        const root = reply.result?.sessionId;
        if (typeof root !== "string") {
          reject(new Error(reply.error?.message));
          return;
        }
        const owner: Owner = { client, root, sessions: new Set([root]), pending: new Set() };
        this.owners.set(root, owner);
        resolve({ send: (command) => this.command(owner, command), close: () => this.disconnect(owner) });
      });
    });
  }

  private forward(message: CdpMessage, onReply: (reply: CdpMessage) => void): number {
    const id = ++this.nextId;
    this.waiting.set(id, onReply);
    this.transport.send({ ...message, id });
    return id;
  }

  private command(owner: Owner, message: CdpMessage) {
    const { id, sessionId = owner.root } = message;
    const reply = (answer: CdpMessage) => owner.client.receive({ ...answer, id, sessionId: message.sessionId });
    if (!owner.sessions.has(sessionId)) {
      reply({ error: { code: -32001, message: "Session with given id not found." } });
      return;
    }
    const forwarded = this.forward({ method: message.method, params: message.params, sessionId }, (answer) => {
      owner.pending.delete(forwarded);
      reply(answer);
    });
    owner.pending.add(forwarded);
  }

  private disconnect(owner: Owner) {
    if (!this.owners.has(owner.root)) return;
    this.forget(owner);
    this.forward({ method: "Target.detachFromTarget", params: { sessionId: owner.root } }, () => {});
  }

  private forget(owner: Owner) {
    for (const sessionId of owner.sessions) this.owners.delete(sessionId);
    owner.sessions.clear();
    for (const id of owner.pending) this.waiting.delete(id);
    owner.pending.clear();
  }

  private route(message: CdpMessage) {
    if (message.id !== undefined) {
      const onReply = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      onReply?.(message);
      return;
    }
    const about = message.params?.sessionId;
    if (message.sessionId === undefined) {
      const ended = message.method === "Target.detachedFromTarget" && typeof about === "string" ? this.owners.get(about) : undefined;
      if (ended?.root !== about || !ended) return;
      this.forget(ended);
      ended.client.closed();
      return;
    }
    const owner = this.owners.get(message.sessionId);
    if (!owner) return;
    if (typeof about === "string" && message.method === "Target.attachedToTarget") {
      owner.sessions.add(about);
      this.owners.set(about, owner);
    }
    owner.client.receive({ ...message, sessionId: message.sessionId === owner.root ? undefined : message.sessionId });
    if (typeof about === "string" && message.method === "Target.detachedFromTarget") {
      owner.sessions.delete(about);
      this.owners.delete(about);
    }
  }
}
