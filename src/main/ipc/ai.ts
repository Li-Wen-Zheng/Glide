import { ipcMain } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { buildMessagesFor } from '@core/ai/prompt'
import { streamChat } from '@core/ai/stream'
import type { AiConfigInput, AiStreamEvent, ExplainRequest } from '@core/types'
import { getAiConfig, resolveAiRuntime, saveAiConfig, testAiConnection } from '../services/ai'
import { getCachedAnswer, saveCachedAnswer } from '../db/repositories/ai'
import { errorMessage } from '../utils/errors'

/** 正在跑的请求，用于"停止" */
const active = new Map<string, AbortController>()

const REQUEST_TIMEOUT_MS = 180_000

export function registerAiIpc(): void {
  ipcMain.handle('ai:get-config', () => getAiConfig())
  ipcMain.handle('ai:save-config', (_e, input: AiConfigInput) => saveAiConfig(input))
  ipcMain.handle('ai:test', () => testAiConnection())

  ipcMain.handle('ai:cancel', (_e, requestId: string) => {
    active.get(requestId)?.abort()
  })

  ipcMain.handle('ai:explain', async (event, req: ExplainRequest) => {
    const { config, apiKey } = await resolveAiRuntime()
    const { messages, templateId } = buildMessagesFor(req, config.prompts)
    // 缓存键 = 模型 + 模板版本 + 思考开关 + 完整对话内容。换模型、改模板或切思考都必须重新答。
    const promptHash = createHash('sha1')
      .update(
        [config.model, templateId, String(config.thinking), ...messages.map((m) => m.content)].join(
          '\u0000'
        )
      )
      .digest('hex')

    const cached = getCachedAnswer(promptHash)
    if (cached) {
      return { requestId: '', fromCache: true, cachedText: cached, model: config.model }
    }
    if (req.cacheOnly) {
      return { requestId: '', fromCache: false, model: config.model }
    }

    if (!apiKey) throw new Error('还没有配置 API Key，请先在「设置」里填写')

    const requestId = randomUUID()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    active.set(requestId, controller)

    const sender = event.sender
    const send = (payload: AiStreamEvent): void => {
      if (!sender.isDestroyed()) sender.send('ai:event', requestId, payload)
    }
    // 窗口关了 / 渲染进程崩了就没人在听了：立刻掐掉 HTTP 流，别让它挂满 180 秒超时
    const onSenderGone = (): void => controller.abort()
    sender.once('destroyed', onSenderGone)

    void (async () => {
      const startedAt = Date.now()
      let content = ''
      try {
        const result = await streamChat({
          config,
          apiKey,
          messages,
          signal: controller.signal,
          onReasoning: (delta) => send({ type: 'reasoning', delta }),
          onContent: (delta) => {
            content += delta
            send({ type: 'content', delta })
          }
        })
        const latencyMs = Date.now() - startedAt
        if (result.content.trim()) {
          saveCachedAnswer({
            promptHash,
            bookId: req.bookId,
            cfi: req.cfi,
            templateId,
            model: config.model,
            responseText: result.content,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            latencyMs
          })
        }
        send({
          type: 'done',
          latencyMs,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens
        })
      } catch (error) {
        if (controller.signal.aborted) {
          send({ type: 'done', aborted: true, latencyMs: Date.now() - startedAt })
        } else {
          send({
            type: 'error',
            message: errorMessage(error)
          })
        }
      } finally {
        clearTimeout(timeout)
        sender.removeListener('destroyed', onSenderGone)
        active.delete(requestId)
      }
    })()

    return { requestId, fromCache: false, model: config.model }
  })
}
