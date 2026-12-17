// SPDX-License-Identifier: MPL-2.0
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('r4Host', {
  preview: (tool, png) => ipcRenderer.invoke('r4:preview', tool, png),
})
