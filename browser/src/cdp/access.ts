import crypto from "node:crypto";

import { CdpHub } from "./hub";
import type { CdpTransport } from "./pipe";
import { listen } from "./server";
import type { CdpListener } from "./server";

export type ActiveTargets = () => string[];

export class CdpAccess {
  private readonly hub: CdpHub;
  private own: Promise<CdpListener> | null = null;

  constructor(
    transport: CdpTransport,
    private readonly activeTargets: ActiveTargets = () => [],
  ) {
    this.hub = new CdpHub(transport);
  }

  async privateUrl(): Promise<string> {
    this.own ??= listen(this.hub, { port: 0, secret: crypto.randomBytes(32).toString("base64url"), activeTargets: this.activeTargets });
    try {
      return (await this.own).url;
    } catch (error) {
      this.own = null;
      throw error;
    }
  }

  openPort(port: number): Promise<CdpListener> {
    return listen(this.hub, { port, secret: null, activeTargets: this.activeTargets });
  }
}
