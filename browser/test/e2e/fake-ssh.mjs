#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];

function serveSocks(port) {
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write(Buffer.from([5, 0]));
      socket.once("data", () => {
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        socket.once("data", (request) => {
          const html = `<title>over ssh: ${request.toString().split(" ")[1]}</title>`;
          socket.end(`HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: ${html.length}\r\nconnection: close\r\n\r\n${html}`);
        });
      });
    });
  });
  server.listen(port, "127.0.0.1", () => process.send("ready"));
}

if (args[0] === "serve") {
  serveSocks(Number(args[1]));
} else if (args.includes("-O")) {
  process.kill(Number(fs.readFileSync(after("-S"), "utf8")));
} else {
  const port = after("-D").split(":")[1];
  const server = spawn(process.execPath, [import.meta.filename, "serve", port], {
    detached: true,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  fs.writeFileSync(after("-S"), String(server.pid));
  fs.appendFileSync(process.env.FAKE_SSH_LOG, `${server.pid}\n`);
  server.once("message", () => process.exit(0));
}
