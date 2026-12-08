export const SECTIONS = [
  { id: 'library', label: '书库' },
  { id: 'reader', label: '阅读' },
  { id: 'lookup', label: '划词' },
  { id: 'ai', label: 'AI 精读' },
  { id: 'tts', label: '朗读' },
  { id: 'review', label: '复习' },
  { id: 'local', label: '本地' },
  { id: 'details', label: '细节' },
  { id: 'download', label: '下载' },
] as const

export type SectionId = (typeof SECTIONS)[number]['id']
