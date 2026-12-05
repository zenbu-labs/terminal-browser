import { useLayoutEffect, useRef } from "react";
import { Box, Input, Text } from "@zenbu-labs/pixel";
import type { NodeHandle } from "@zenbu-labs/pixel";
import { ModalCard } from "./modals";
import { PillButton } from "./permission-prompt";
import type { Theme } from "./theme";
import type { ChromeActions, ChromeLayout, DialogSource, DialogView } from "./types";

const COPY = {
  // fixme: placeholder copy
  siteSays: (host: string) => `${host} says`,
  // fixme: placeholder copy
  pageSays: "This page says",
  // fixme: placeholder copy
  embeddedSays: (host: string) => `An embedded page at ${host} says`,
  // fixme: placeholder copy
  leaveTitle: "Leave site?",
  // fixme: placeholder copy
  reloadTitle: "Reload site?",
  // fixme: placeholder copy
  unsaved: "Changes you made may not be saved.",
  // fixme: placeholder copy
  ok: "OK",
  // fixme: placeholder copy
  cancel: "Cancel",
  // fixme: placeholder copy
  leave: "Leave",
  // fixme: placeholder copy
  reload: "Reload",
};

function wording(view: DialogView) {
  if (view.type === "beforeunload") {
    return view.reload
      ? { title: COPY.reloadTitle, body: COPY.unsaved, accept: COPY.reload, cancel: COPY.cancel }
      : { title: COPY.leaveTitle, body: COPY.unsaved, accept: COPY.leave, cancel: COPY.cancel };
  }
  const title = says(view.source);
  if (view.type === "alert") return { title, body: view.message, accept: COPY.ok, cancel: null };
  return { title, body: view.message, accept: COPY.ok, cancel: COPY.cancel };
}

function says(source: DialogSource): string {
  if (source.kind === "site") return COPY.siteSays(source.host);
  if (source.kind === "embedded") return COPY.embeddedSays(source.host);
  return COPY.pageSays;
}

export function PageDialog({
  view,
  actions,
  layout,
  theme,
}: {
  view: DialogView;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const width = Math.min(rem * 28, layout.width - rem * 2);
  const words = wording(view);
  return (
    <ModalCard layout={layout} theme={theme} width={width} backdropArea={layout.page} onClose={() => {}}>
      <Box
        style={{
          flexDirection: "column",
          gap: rem * 0.9,
          padding: { left: rem * 1.2, right: rem * 1.2, top: rem * 1, bottom: rem * 1.1 },
        }}
      >
        <Text style={{ fontSize: rem * 1.15, color: theme.fg, wrap: false, selectable: false }}>{words.title}</Text>
        {words.body ? (
          <Box style={{ maxHeight: Math.max(rem * 3, Math.round(layout.page.height * 0.5)), overflow: "hidden" }}>
            <Text style={{ flexGrow: 1, flexBasis: 0, fontSize: rem * 0.95, color: theme.fg }}>{words.body}</Text>
          </Box>
        ) : null}
        {view.type === "prompt" && <PromptField view={view} actions={actions} rem={rem} theme={theme} />}
        <Box style={{ alignItems: "center", justifyContent: "end", gap: rem * 0.6, padding: { top: rem * 0.2 } }}>
          {words.cancel && (
            <PillButton
              label={words.cancel}
              tone="neutral"
              rem={rem}
              theme={theme}
              onClick={() => actions.dialogAnswer(false)}
            />
          )}
          <PillButton label={words.accept} tone="accent" rem={rem} theme={theme} onClick={() => actions.dialogAnswer(true)} />
        </Box>
      </Box>
    </ModalCard>
  );
}

function PromptField({
  view,
  actions,
  rem,
  theme,
}: {
  view: DialogView;
  actions: ChromeActions;
  rem: number;
  theme: Theme;
}) {
  const input = useRef<NodeHandle | null>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.selectAll();
  }, []);
  return (
    <Box
      style={{
        height: rem * 2.1,
        alignItems: "center",
        padding: { left: rem * 0.6, right: rem * 0.6 },
        background: theme.field,
        cornerRadius: rem * 0.35,
        border: { width: 1, color: theme.fieldBorder },
      }}
    >
      <Input
        ref={input}
        autoFocus
        defaultValue={view.defaultText}
        style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 0.95 }}
        caretColor={theme.accent}
        selectionColor={theme.selection}
        onChange={(text) => actions.dialogText(text)}
        onSubmit={(text) => actions.dialogAnswer(true, text)}
      />
    </Box>
  );
}
