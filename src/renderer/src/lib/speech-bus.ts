/**
 * 朗读互斥。
 *
 * 书页的朗读条（TtsBar）、AI 精读面板的「朗读原文」、复习卡的两个喇叭
 * 和查词面板的发音按钮是四套独立播放器：各自持有 Audio 元素与自己的状态，
 * 但最终都从同一个扬声器出声，同时开口就是几重人声。
 *
 * 所以这里只广播一个「我要开始读了」的信号，收到别人的信号就把自己按停。
 * 不共用播放器是故意的：面板随时关闭、书页要逐词高亮、复习卡一张一换，
 * 硬塞进一套状态里只会让三方互相牵制。
 */
export type SpeechOwner = 'book' | 'ai' | 'ai-word' | 'review' | 'dict' | 'menu'

const EVENT = 'glide:speech-start'

/** 我要开始读了 */
export function announceSpeech(owner: SpeechOwner): void {
  window.dispatchEvent(new CustomEvent<SpeechOwner>(EVENT, { detail: owner }))
}

/** 别人开始读的时候叫醒我；返回取消订阅 */
export function onOtherSpeech(owner: SpeechOwner, handler: () => void): () => void {
  const listener = (event: Event): void => {
    if ((event as CustomEvent<SpeechOwner>).detail === owner) return
    handler()
  }
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
