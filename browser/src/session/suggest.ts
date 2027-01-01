import { parseSuggestions, SETTINGS, SUGGESTIONS_OFF } from "shared";
import { searchUrlFor } from "../url";

export function effectiveSuggestionsProvider(configured: string, override: boolean | null): string | null {
  if (override === false) return null;
  if (configured !== SUGGESTIONS_OFF) return configured;
  return override === true ? SETTINGS["search.suggestions"].default : null;
}

export async function fetchSuggestions(template: string, query: string, limit = 6): Promise<string[]> {
  const body = await (await fetch(searchUrlFor(template)(query))).text();
  return parseSuggestions(body).slice(0, limit);
}
