import { contextBridge, ipcRenderer as ipc } from "electron";
const api = {
  state: () => ipc.invoke("state"),
  rows: (id: string, all: boolean) => ipc.invoke("rows", id, all),

  copy: (id: string) => ipc.invoke("copy", id),
  send: (id: string) => ipc.invoke("send", id),
  subscribe: (fn: (data: any) => void) => {
    ipc.on("update", (_, data) => {
      fn(data);
    });
  },
};
contextBridge.exposeInMainWorld("captions", api);
export type API = typeof api;
