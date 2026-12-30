import http from "node:http";

export async function site(port) {
  const server = http.createServer((request, response) => {
    const name = request.url === "/docs/start" ? "Getting started" : "Example site";
    response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>${name}</title><style>body{margin:0;background:#fff}</style>`);
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  server.unref();
  return `http://localhost:${port}`;
}
