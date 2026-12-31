import { session as electronSession } from "electron";

import { EXECUTE_ACTION } from "../commands";
import type { EngineCalls, StartEngine } from "../link";
import { ReplicaRecords } from "../records";
import type { TabId } from "../types";
import { provideExtensionEngine } from "../../web/host";
import { persistentPartition } from "../../web/policy";
import { installApis } from "./api";
import { DevReloader } from "./dev";
import { ExtensionService } from "./service";
import { WebStore } from "./webstore";

export const startEngine: StartEngine = (app, records, options): EngineCalls => {
  const session = options.partition === null ? electronSession.defaultSession : electronSession.fromPartition(persistentPartition(options.partition));
  const service = new ExtensionService(session, app, records, options);
  provideExtensionEngine(session, service);
  if (options.storeName !== null) new WebStore(service, options.storeName);
  service.onActivate(() => {
    installApis(service);
    new DevReloader(service);
  });

  const start = async (id: string, reason: "install" | "update" | null, previousVersion: string | null) => {
    const record = records.get(id);
    if (record) await service.manager.start(record, reason, previousVersion);
  };

  const run = async (id: string, name: string, tabId: TabId | null) => {
    const extension = service.get(id);
    if (!extension) return;
    const ref = tabId === null ? null : service.tab(tabId);
    extension.noteUserGesture();
    if (EXECUTE_ACTION.includes(name)) {
      if (ref) await service.actions.activate(ref, id);
      return;
    }
    service.dispatch(id, "commands.onCommand", ref ? [name, service.tabInfo(extension, ref)] : [name]);
  };

  return {
    ready: () => service.ready,
    records(list, received = 0) {
      if (records instanceof ReplicaRecords) records.replace(list, received);
      service.refreshRecords();
    },
    load: start,
    unload: (id) => service.unload(id),
    setEnabled: (id, enabled) => service.manager.setEnabled(id, enabled),
    removed: (id) => service.manager.removed(id),
    refresh: () => service.refresh(),
    async setUserScripts(id) {
      if (service.get(id)) await start(id, null, null);
    },
    clearErrors: (id) => service.clearErrors(id),
    async clickAction(id, tabId) {
      const ref = service.tab(tabId);
      if (ref) await service.actions.activate(ref, id);
    },
    toggleSidePanel(id, tabId) {
      const ref = service.tab(tabId);
      const extension = service.get(id);
      if (ref && extension) service.sidePanels.toggle(ref.window, extension);
    },
    closeSurface: (key) => service.closeSurface(key),
    menuItems: (params, extensionId) => service.menus.items(params as Electron.ContextMenuParams | null, extensionId),
    clickMenuItem(key, params, tabId) {
      service.menus.click(tabId === null ? null : service.tab(tabId), key, params as Electron.ContextMenuParams | null);
    },
    runCommand: run,
    omnibox(id, event, args) {
      const extension = service.get(id);
      if (event === "omnibox.onInputEntered") extension?.noteUserGesture();
      service.dispatch(id, event, args);
    },
    clickNotification: (key) => service.notificationClicked(key),
    privacyDefaultChanged: (key, value) => service.privacy.hostDefaultChanged(key, value),
  };
};
