const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("stockApi", {
  listStocks: () => ipcRenderer.invoke("stock:list"),
  getActiveStock: () => ipcRenderer.invoke("stock:getActive"),
  setActiveStock: (key) => ipcRenderer.invoke("stock:setActive", key),
  getQuote: (key) => ipcRenderer.invoke("quote:get", key),
  refreshQuote: (key) => ipcRenderer.invoke("quote:refresh", key),
  openSource: (key) => ipcRenderer.invoke("quote:openSource", key),
  onActiveStockChanged: (callback) => {
    const listener = (_event, stock) => callback(stock);
    ipcRenderer.on("stock:activeChanged", listener);
    return () => ipcRenderer.removeListener("stock:activeChanged", listener);
  },
  notify: (payload) => ipcRenderer.invoke("notify", payload)
});
