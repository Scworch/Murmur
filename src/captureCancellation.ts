/**
 * Cancellation controller for the capture preparation run.
 *
 * The preparation waits on async calls (ASR status polling, model loading, audio
 * startup) that can hang for a long time. Every wait is raced against {@link signal},
 * so requesting cancellation ends the wait immediately even when the underlying
 * async call never settles. A fresh controller is created for every preparation run.
 */
export interface CaptureCancellation {
  /** Resolves with `'cancelled'` the moment cancellation is requested. */
  readonly signal: Promise<'cancelled'>
  /** Requests cancellation. Safe to call more than once. */
  cancel(): void
  /** Whether cancellation has been requested during this run. */
  readonly cancelled: boolean
}

export function createCaptureCancellation(): CaptureCancellation {
  let cancelled = false
  let resolveSignal!: () => void
  const signal = new Promise<'cancelled'>((resolve) => {
    resolveSignal = () => resolve('cancelled')
  })

  return {
    signal,
    cancel() {
      cancelled = true
      resolveSignal()
    },
    get cancelled() {
      return cancelled
    },
  }
}