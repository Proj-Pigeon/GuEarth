import type { ChildProcess } from 'node:child_process'

export function writeRawVideoFrame(
  encoder: ChildProcess | null,
  frame: Buffer,
  repeats: number
): Promise<void> {
  const stdin = encoder?.stdin
  if (!stdin || stdin.destroyed) {
    return Promise.resolve()
  }
  return new Promise((resolveWrite, rejectWrite) => {
    let remaining = Math.max(1, repeats)
    const writeNext = (): void => {
      if (remaining <= 0) {
        resolveWrite()
        return
      }
      remaining -= 1
      try {
        stdin.write(frame, error => {
          if (error) {
            rejectWrite(error)
            return
          }
          writeNext()
        })
      } catch (error) {
        rejectWrite(error instanceof Error ? error : new Error(String(error)))
      }
    }
    writeNext()
  })
}
