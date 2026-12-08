/**
 * 书内索引 Web Worker：把耗时的 MiniSearch 分词建库与全书英语词出现扫描移出主线程。
 */
import {
  buildMiniSearchSerialized,
  scanOccurrenceBatches,
  type CorpusSectionInput,
  type OccurrenceBatchPayload
} from './search-core'

export type SearchWorkerRequest =
  | { id: number; kind: 'mini'; sections: CorpusSectionInput[] }
  | { id: number; kind: 'occ'; sections: CorpusSectionInput[] }

export type SearchWorkerResponse =
  | { id: number; kind: 'mini'; ok: true; json: string; size: number }
  | { id: number; kind: 'occ'; ok: true; payload: OccurrenceBatchPayload }
  | { id: number; ok: false; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SearchWorkerRequest>) => void) | null
  postMessage: (message: SearchWorkerResponse, transfer?: Transferable[]) => void
}

scope.onmessage = (event: MessageEvent<SearchWorkerRequest>): void => {
  const req = event.data
  try {
    if (req.kind === 'mini') {
      const { json, size } = buildMiniSearchSerialized(req.sections)
      scope.postMessage({ id: req.id, kind: 'mini', ok: true, json, size })
      return
    }
    const payload = scanOccurrenceBatches(req.sections)
    scope.postMessage({ id: req.id, kind: 'occ', ok: true, payload }, [
      payload.ranges.buffer,
      payload.coords.buffer
    ])
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    scope.postMessage({ id: req.id, ok: false, error: message })
  }
}
