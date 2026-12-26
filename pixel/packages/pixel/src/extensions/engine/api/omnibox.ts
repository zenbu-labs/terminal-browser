import { parseDescription } from "../../omnibox-xml";
import type { Caller } from "../router";
import type { ExtensionService } from "../service";

function invalidArgument(): Error {
  // fixme: placeholder copy
  return new Error("Invalid suggestion.");
}

function suggestionArg(value: unknown): { content: string; description: string; deletable: boolean } {
  const { content, description, deletable } = (value ?? {}) as Record<string, unknown>;
  if (typeof content !== "string" || typeof description !== "string") throw invalidArgument();
  return { content, description, deletable: deletable === true };
}

export function installOmnibox(service: ExtensionService) {
  const { router, app } = service;
  const withKeyword = (caller: Caller) => {
    // fixme: placeholder copy
    if (!caller.extension.manifest.omnibox) throw new Error("Access to extension API denied.");
    return caller.extension.id;
  };
  router.handle("omnibox.setDefaultSuggestion", (caller, suggestion) => {
    const { description } = (suggestion ?? {}) as { description?: unknown };
    if (typeof description !== "string") throw invalidArgument();
    parseDescription(description);
    app.omniboxDefault(withKeyword(caller), description);
  });
  router.handle("omnibox.sendSuggestions", (caller, requestId, results) => {
    if (typeof requestId !== "number" || !Array.isArray(results)) throw invalidArgument();
    const rows = results.map((value) => {
      const suggestion = suggestionArg(value);
      return { content: suggestion.content, description: parseDescription(suggestion.description), deletable: suggestion.deletable };
    });
    app.omniboxRows(withKeyword(caller), requestId, rows);
  });
}
