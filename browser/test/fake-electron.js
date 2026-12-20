const { EventEmitter } = require("node:events");
const Module = require("node:module");

// A stand-in for the parts of Electron the main-process modules under test touch.
class FakeSession extends EventEmitter {
  constructor(name) {
    super();
    this.name = name;
    this.preloads = [];
    this.serviceWorkers = new EventEmitter();
    this.cookies = new EventEmitter();
  }

  registerPreloadScript(script) {
    this.preloads.push(script);
  }
}

const invokeHandlers = new Map();
const ipcMain = Object.assign(new EventEmitter(), {
  handle(channel, handler) {
    if (invokeHandlers.has(channel)) throw new Error(`second handler for ${channel}`);
    invokeHandlers.set(channel, handler);
  },
});

const partitions = new Map();
const app = new EventEmitter();
app.whenReady = () => Promise.resolve();

const electron = {
  app,
  ipcMain,
  invokeHandlers,
  FakeSession,
  session: {
    defaultSession: new FakeSession("default"),
    fromPartition(name) {
      if (!partitions.has(name)) partitions.set(name, new FakeSession(name));
      return partitions.get(name);
    },
  },
  webContents: { getAllWebContents: () => [] },
  protocol: {
    handlers: new Map(),
    handle(scheme, handler) {
      this.handlers.set(scheme, handler);
    },
  },
};

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return electron;
  return load.call(this, request, ...rest);
};

module.exports = electron;
