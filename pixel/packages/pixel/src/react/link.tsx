import { spawn } from "node:child_process";

function openLink(href: string) {
  const url = new URL(href);
  if (!["http:", "https:", "mailto:"].includes(url.protocol)) return;
  const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url.href], { stdio: "ignore" });
  child.on("error", error => process.emitWarning(error));
  child.unref();
}
import type { ReactNode } from "react";

import { Box, Text } from "./components";
import type { ClickEvent } from "./reconciler-config";
import type { Style } from "./styles";

export interface LinkProps {
  href: string;
  children: ReactNode;
  style?: Style;
  onClick?(event: ClickEvent): void;
}

export function Link({ href, children, style, onClick }: LinkProps) {
  const plain = typeof children === "string" || typeof children === "number";
  return (
    <Box
      style={{ ...(plain ? undefined : style), pointerShape: "pointer" }}
      onClick={(event) => (onClick ? onClick(event) : void openLink(href))}
    >
      {plain ? <Text style={{ selectable: false, ...style }}>{children}</Text> : children}
    </Box>
  );
}
