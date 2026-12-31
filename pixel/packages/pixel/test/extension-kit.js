const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

class MemoryState {
  constructor(directory) {
    this.root = directory;
    this.records = new Map();
  }

  list() {
    return [...this.records.values()];
  }

  save(record) {
    this.records.set(record.id, structuredClone(record));
  }

  remove(id) {
    this.records.delete(id);
  }

  directory(id, version) {
    return path.join(this.root, id, version);
  }
}

function memoryState() {
  return new MemoryState(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-extensions-")));
}

function extensionDir(manifest, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-extension-")));
  const written = { "manifest.json": JSON.stringify({ manifest_version: 3, name: "Test", version: "1.0", ...manifest }), ...files };
  for (const [name, text] of Object.entries(written)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

function fakeEngine(overrides = {}) {
  const calls = [];
  const engine = new Proxy(overrides, {
    get: (target, method) => {
      if (method === "then") return undefined;
      return (...args) => {
        calls.push([method, ...args]);
        return target[method]?.(...args);
      };
    },
  });
  return { engine, calls };
}

function snapshot(loaded, extra = {}) {
  return { loaded, loadErrors: {}, errors: {}, actions: {}, tabs: [], openPanels: [], addresses: [], privacy: {}, ...extra };
}

module.exports = { extensionDir, fakeEngine, memoryState, snapshot };
