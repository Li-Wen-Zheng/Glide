import { useSyncExternalStore } from 'react'

export type AddedCard = {
  word: string
  gloss: string
  context: string
  at: number
}

type State = {
  added: AddedCard[]
  highlight: string | null
}

let state: State = { added: [], highlight: null }
const listeners = new Set<() => void>()
let highlightTimer: number | null = null

function emit() {
  listeners.forEach((fn) => fn())
}

/**
 * 跨章节的小状态：
 * - 划词区「加入复习」的卡片会出现在复习区的队列里；
 * - 复习卡「回书中原位」会让划词区高亮原词。
 * 只是一个演示用的轻量 store，不碰真实数据。
 */
export const demoStore = {
  get: () => state,
  subscribe: (fn: () => void) => {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  },
  addCard(card: Omit<AddedCard, 'at'>) {
    if (state.added.some((item) => item.word === card.word)) return false
    state = { ...state, added: [...state.added, { ...card, at: Date.now() }] }
    emit()
    return true
  },
  highlightWord(word: string) {
    if (highlightTimer !== null) window.clearTimeout(highlightTimer)
    state = { ...state, highlight: word }
    emit()
    highlightTimer = window.setTimeout(() => {
      state = { ...state, highlight: null }
      highlightTimer = null
      emit()
    }, 2800)
  },
}

export function useDemoStore(): State {
  return useSyncExternalStore(demoStore.subscribe, demoStore.get, demoStore.get)
}
