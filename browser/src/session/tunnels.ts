import { app } from "electron";
import { stopSshTunnel } from "@zenbu-labs/pixel/ssh";
import type { SshTunnelRef } from "@zenbu-labs/pixel/ssh";

const held = new Map<string, { browsers: number; tunnels: SshTunnelRef[] }>();

app.once("quit", () => {
  for (const { tunnels } of held.values()) tunnels.forEach(stopSshTunnel);
});

export function leaveTunnelsRunning() {
  held.clear();
}

// Browsers on the same ssh target share a profile, and a profile sends everything through the
// newest tunnel, so none of its tunnels can stop until the last of those browsers closes.
export function holdTunnel(partition: string, tunnel: SshTunnelRef): () => void {
  const entry = held.get(partition) ?? { browsers: 0, tunnels: [] };
  held.set(partition, entry);
  entry.browsers++;
  entry.tunnels.push(tunnel);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--entry.browsers > 0) return;
    held.delete(partition);
    for (const open of entry.tunnels) stopSshTunnel(open);
  };
}
