import { useEffect, useState } from 'react'

export function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

type FeeResult<T> = {
  data?: T
  error?: string
  loading: boolean
}

export type FeeLoad<T = unknown> = FeeResult<T> & { retry: () => void }

// Keep the last result only for the same request. A new filter changes read immediately.
export function useFeeLoad<T>(read: () => Promise<T>, refreshKey = 0): FeeLoad<T> {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<FeeResult<T> & { read: typeof read }>()

  useEffect(() => {
    let current = true
    setResult((last) => ({ read, data: last?.read === read ? last.data : undefined, loading: true }))
    void read().then(
      (data) => {
        if (current) setResult({ read, data, loading: false })
      },
      (error) => {
        if (!current) return
        setResult((last) => ({ read, data: last?.data, error: errorText(error, 'Please try again.'), loading: false }))
      },
    )
    return () => { current = false }
  }, [read, refreshKey, attempt])

  const active = result?.read === read ? result : undefined
  return {
    data: active?.data,
    error: active?.error,
    loading: active?.loading ?? true,
    retry: () => setAttempt((count) => count + 1),
  }
}

/** Once there is data, a later refresh is silent: it swaps in new data, and a failure keeps the old. */
export function keepShown<T>(load: FeeLoad<T>): FeeLoad<T> {
  return load.data === undefined ? load : { ...load, loading: false, error: undefined }
}
