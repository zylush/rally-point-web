import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { clubAwareFetch } from './clubContext'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isDemoMode = !url || !anon || url.trim() === '' || anon.trim() === ''

// Remember only the kind of callback. PASSWORD_RECOVERY can fire before React
// subscribes. As in auth-js, query parameters take precedence over the fragment.
function recoveryCallback() {
  if (typeof window === 'undefined') return null
  const address = new URL(window.location.href)
  const params = new URLSearchParams(address.hash.slice(1))
  address.searchParams.forEach((value, key) => params.set(key, value))
  if (params.get('type') === 'recovery') {
    return params.get('access_token') ? 'link' : 'invalid'
  }
  // Our own marker, set in resetPassword. An expired sign-up link fails with the same
  // error code and no type, so the error alone must not be read as a password reset.
  return address.searchParams.get('recovery') === '1' ? 'invalid' : null
}

const recoveryLink = recoveryCallback()

export const supabase: SupabaseClient | null = isDemoMode
  ? null
  : createClient(url!, anon!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
      // Database requests carry the active club; see clubContext.ts.
      global: { fetch: clubAwareFetch },
    })

// The default implicit client parses the URL synchronously in createClient.
// Scrub it before HashRouter starts, including on errors. Auth clears the hash
// again on success, so mark the history entry only after initialization.
if (recoveryLink) {
  window.history.replaceState(null, '', window.location.pathname)
  if (supabase) {
    void supabase.auth.initialize().then(({ error }) => {
      // A rejected link can leave an older session signed in.
      const recovery = error ? 'invalid' : recoveryLink
      window.history.replaceState({ ...window.history.state, recovery }, '')
    })
  } else {
    window.history.replaceState(null, '', '#/reset-password')
  }
}
