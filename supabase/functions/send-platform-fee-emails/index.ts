import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createPlatformFeeEmailHandler, type FeeDbClient } from './handler.ts'

// Sends the platform fee notices queued for club admins. The request handling lives in
// handler.ts; this file only passes in Deno's settings, supabase-js and fetch.
Deno.serve(
  createPlatformFeeEmailHandler({
    env: (name) => Deno.env.get(name),
    createClient: (url, key) =>
      createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as FeeDbClient,
    fetch: (url, init) => fetch(url, init),
  }),
)
