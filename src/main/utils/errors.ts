/** 将未知异常转换为可读错误文本 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
