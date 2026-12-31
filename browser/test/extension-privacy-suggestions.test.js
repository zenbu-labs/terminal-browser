const assert = require("node:assert/strict");
const { test } = require("node:test");

const { SETTINGS, SUGGESTIONS_OFF } = require("shared");
const { effectiveSuggestionsProvider } = require("../dist/session/suggest.js");

const CUSTOM = "https://suggest.example/?q=%s";

test("effectiveSuggestionsProvider honors searchSuggestEnabled overrides without losing the configured provider", () => {
  assert.equal(effectiveSuggestionsProvider(CUSTOM, null), CUSTOM);
  assert.equal(effectiveSuggestionsProvider(CUSTOM, false), null);
  assert.equal(effectiveSuggestionsProvider(CUSTOM, true), CUSTOM);
  assert.equal(effectiveSuggestionsProvider(SUGGESTIONS_OFF, null), null);
  assert.equal(effectiveSuggestionsProvider(SUGGESTIONS_OFF, false), null);
  assert.equal(effectiveSuggestionsProvider(SUGGESTIONS_OFF, true), SETTINGS["search.suggestions"].default);
});
