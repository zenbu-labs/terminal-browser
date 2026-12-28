import { parentPort } from "node:worker_threads";

import { taggedLanguage } from "./languages";
import { escape } from "./style";

export interface HighlightRequest {
  id: number;
  source: string;
  language: string;
}

export interface HighlightReply {
  id: number;
  html: string | null;
}

const MAX_LINE_LENGTH = 5000;

const SCOPES: Record<string, string[]> = {
  comment: ["comment", "punctuation.definition.comment", "string.quoted.docstring"],
  keyword: [
    "keyword",
    "storage",
    "variable.language",
    "keyword.operator.new",
    "keyword.operator.expression",
    "keyword.operator.wordlike",
    "keyword.operator.logical.python",
    "punctuation.definition.template-expression",
    "entity.name.function.preprocessor",
  ],
  string: ["string", "markup.inline.raw", "markup.fenced_code"],
  constant: ["constant", "keyword.other.unit", "support.constant", "constant.character.escape"],
  function: ["entity.name.function", "support.function", "meta.function-call.generic", "entity.name.command"],
  type: [
    "entity.name.type",
    "entity.name.class",
    "entity.name.namespace",
    "entity.other.inherited-class",
    "support.type",
    "support.class",
  ],
  property: ["support.type.property-name", "entity.other.attribute-name", "entity.name.tag.yaml", "variable.other.key"],
  tag: ["entity.name.tag", "punctuation.definition.tag"],
  heading: ["markup.heading", "entity.name.section"],
  strong: ["markup.bold"],
  emphasis: ["markup.italic"],
  inserted: ["markup.inserted"],
  deleted: ["markup.deleted"],
  changed: ["markup.changed"],
  text: ["keyword.operator", "meta.template.expression", "punctuation.separator", "punctuation.terminator"],
};

const theme = {
  name: "terminal",
  type: "dark" as const,
  fg: "plain",
  bg: "none",
  settings: Object.entries(SCOPES).map(([foreground, scope]) => ({ scope, settings: { foreground } })),
};

const tools = load();

async function load() {
  const { createHighlighterCore } = await import("shiki/core");
  const { createJavaScriptRegexEngine } = await import("shiki/engine/javascript");
  const { bundledLanguages } = await import("shiki/langs");
  const highlighter = await createHighlighterCore({
    themes: [theme],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return { highlighter, languages: bundledLanguages as Record<string, (typeof bundledLanguages)["typescript"]> };
}

async function highlight(source: string, tag: string): Promise<string | null> {
  const { highlighter, languages } = await tools;
  const language = Object.hasOwn(languages, tag) ? tag : taggedLanguage(tag);
  if (!language) return null;
  await highlighter.loadLanguage(languages[language]);
  const lines = highlighter.codeToTokensBase(source, {
    lang: language,
    theme: theme.name,
    tokenizeMaxLineLength: MAX_LINE_LENGTH,
  });
  return lines
    .map((line) =>
      line
        .map(({ content, color }) =>
          color && Object.hasOwn(SCOPES, color)
            ? `<span class="syntax-${color}">${escape(content)}</span>`
            : escape(content),
        )
        .join(""),
    )
    .join("\n");
}

parentPort?.on("message", async ({ id, source, language }: HighlightRequest) => {
  const html = await highlight(source, language).catch(() => null);
  parentPort?.postMessage({ id, html } satisfies HighlightReply);
});
