// GPU 合成器的 preload：只暴露三个 IPC，渲染层拿不到 Node
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('gpuSynth', {
  next: (n) => ipcRenderer.invoke('synth:next', n),
  commit: (batchId, segments) => ipcRenderer.invoke('synth:commit', batchId, segments),
  finish: () => ipcRenderer.invoke('synth:finish'),
  log: (msg) => ipcRenderer.invoke('synth:log', msg)
})
