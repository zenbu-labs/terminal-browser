import type { ExtensionService } from "../service";

export function installCommands(service: ExtensionService) {
  service.router.handle("commands.getAll", (caller) => service.app.commandsOf(caller.extension.id));
}
