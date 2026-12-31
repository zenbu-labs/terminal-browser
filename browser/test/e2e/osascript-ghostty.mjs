#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [language, , source, pid, command, ...rest] = process.argv.slice(2);
if (language !== "-l" || source !== "-") {
  console.log("2");
  process.exit(0);
}
const root = process.env.FAKE_GHOSTTY;
const owner = execFileSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" });
const app = path.basename(owner.split(".app/")[0]);
const panes = () =>
  fs
    .readdirSync(path.join(root, "panes"))
    .map((file) => JSON.parse(fs.readFileSync(path.join(root, "panes", file), "utf8")))
    .filter((pane) => pane.app === app);

if (command === "list") {
  for (const pane of panes()) console.log(["w1", `${app}-tab`, pane.id, "", pane.tty, "/"].join("\t"));
} else if (command === "split") {
  const id = `split-${process.pid}`;
  const request = path.join(root, "splits", id);
  fs.writeFileSync(`${request}.tmp`, JSON.stringify({ id, app, command: rest[3] }));
  fs.renameSync(`${request}.tmp`, `${request}.json`);
  while (!panes().some((pane) => pane.id === id)) await new Promise((resolve) => setTimeout(resolve, 20));
  console.log(id);
} else {
  console.log("ok");
}
