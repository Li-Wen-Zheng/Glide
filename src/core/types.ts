/**
 * core/ 是平台无关层：不 import electron，也不 import node: 内置模块。
 * 这里定义主进程、预加载、渲染进程共用的类型契约。
 * 类型写错，编辑器立刻标红，不用等运行时才发现。
 */

/** 预加载脚本通过 contextBridge 暴露给渲染进程的全部能力。 */
export interface AppApi {
  app: {
    /** 应用版本号，例如 "0.1.0" */
    getVersion(): Promise<string>
  }
}

/** 统一的 IPC 返回结构：失败不抛异常，而是带回可展示的错误信息。 */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string }
