import { ipcMain } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { buildExplainMessages, EXPLAIN_TEMPLATE_ID } from '@core/ai/prompt'
import type { AiConfigInput, AiStreamEvent, ExplainRequest } from '@core/types'
import {
  getAiConfig,
  saveAiConfig,
  streamChat,
  testAiConnection
} from '../services/ai'
import { loadApiKey } from '../services/secrets'
import { getCachedAnswer, saveCachedAnswer } from '../db/repositories/ai'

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
    const config = await getAiConfig()
    const apiKey = await loadApiKey()
    if (!apiKey) throw new Error('还没有配置 API Key，请先在「设置」里填写')

    const messages = buildExplainMessages(req)
    // 缓存键 = 模型 + 模板版本 + 完整对话内容。换模型或改模板都必须重新答。
    const promptHash = createHash('sha1')
      .update([config.model, EXPLAIN_TEMPLATE_ID, ...messages.map((m) => m.content)].join('\u0000'))
      .digest('hex')

    const cached = getCachedAnswer(promptHash)
    if (cached) {
      return { requestId: '', fromCache: true, cachedText: cached, model: config.model }
    }

    const requestId = randomUUID()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    active.set(requestId, controller)

    const sender = event.sender
    const send = (payload: AiStreamEvent): void => {
      if (!sender.isDestroyed()) sender.send('ai:event', requestId, payload)
    }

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
            templateId: EXPLAIN_TEMPLATE_ID,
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
            message: error instanceof Error ? error.message : String(error)
          })
        }
      } finally {
        clearTimeout(timeout)
        active.delete(requestId)
      }
    })()

    return { requestId, fromCache: false, model: config.model }
  })
}
