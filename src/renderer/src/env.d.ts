import type { AppApi } from '@core/types'

declare global {
  interface Window {
    api: AppApi
  }
}

export {}
