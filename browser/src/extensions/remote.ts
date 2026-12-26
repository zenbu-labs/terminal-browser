import { browserExtensions } from "./index";

export interface ExtensionCommand {
  cmd: "extensions";
  action: string;
  id?: string;
  dir?: string;
}

function requireId(message: ExtensionCommand): string {
  // fixme: placeholder copy
  if (!message.id || !browserExtensions().get(message.id)) throw new Error(`no extension with id ${message.id ?? ""}`);
  return message.id;
}

export async function extensionCommand(message: ExtensionCommand): Promise<unknown> {
  const extensions = browserExtensions();
  await extensions.ready();
  switch (message.action) {
    case "list":
      return extensions.list();
    case "refresh": {
      await extensions.refresh();
      const failed = message.id ? extensions.get(message.id)?.loadError : null;
      if (failed) throw new Error(failed);
      return null;
    }
    case "load": {
      // fixme: placeholder copy
      if (!message.dir) throw new Error("load needs a directory");
      return extensions.loadUnpacked(message.dir);
    }
    case "reload": {
      const ids = message.id
        ? [requireId(message)]
        : extensions
            .list()
            .filter((extension) => extension.source === "unpacked" && extension.enabled)
            .map((extension) => extension.id);
      const failed: Record<string, string[]> = {};
      for (const id of ids) {
        await extensions.reload(id).catch((error: unknown) => {
          failed[id] = [error instanceof Error ? error.message : String(error)];
        });
      }
      return { reloaded: ids, failed };
    }
    case "remove":
      await extensions.remove(requireId(message));
      return null;
    case "update":
      return extensions.update(message.id);
    default:
      // fixme: placeholder copy
      throw new Error(`unknown extensions action ${message.action}`);
  }
}
