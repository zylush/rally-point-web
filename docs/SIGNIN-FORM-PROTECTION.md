# Sign-in and form protection

Branch `feature/signin-form-protection`. Notion card: "Sign-in and form protection on the live site".
Nothing here has been applied to staging or production.

## What changed

### Owner call-request form (`#/owners`)

Migration `supabase/migrations/20270102120000_signin_form_protection.sql`.

| Limit | Before | Now |
| --- | --- | --- |
| Same phone or email | 3 a day | 3 a day (unchanged) |
| Same visitor address (IP) | none | 5 an hour, 10 a day |
| Everyone together | 30 an hour (one sender could block all owners) | 300 an hour, last-resort ceiling |

- The visitor address comes from the API gateway headers: `cf-connecting-ip`, else the first `x-forwarded-for` entry, else `x-real-ip`. Only a SHA-256 hash is stored, in `private.form_rate_limit_events`; rows older than 2 days are deleted as requests arrive. With no address (direct SQL), the per-visitor check is skipped.
- New function `public.request_owner_call_checked(...)` takes the same fields plus `p_website` (hidden honeypot) and `p_elapsed_ms` (time the form was open). A filled honeypot returns a made-up id and saves nothing. Under 3 seconds is refused with "That was sent very quickly. Please check your details and send it again."
- The old `public.request_owner_call(...)` keeps its signature and grants, so older builds of the site keep working and get the new limits. The site falls back to it if the new function is not on the database yet.
- The page also refuses a send under 3 seconds and keeps its existing honeypot.

### Sign-in, sign-up, password reset, resend code

- A hidden honeypot field on the log-in / sign-up / reset form. If it is filled, nothing is sent.
- Cloudflare Turnstile widget on those forms and on the owner form, shown **only** when `VITE_TURNSTILE_SITE_KEY` is set (and not in demo mode). The token is passed to Supabase Auth as `captchaToken` for sign-in, sign-up, password reset and resending the sign-up code. The widget resets after every attempt because a token works once.
- `captcha_failed` from Supabase Auth is shown as "The security check did not work or has expired. Please complete it again."
- `vercel.json` CSP now allows `https://challenges.cloudflare.com` in `script-src`, `connect-src`, `frame-src` and `img-src`, plus `worker-src 'self' blob:`.

## Settings needed (dashboard; not changed by this branch)

Do these on staging first, test with the test accounts, then production. Each needs owner approval.

1. **Apply the migration** `20270102120000_signin_form_protection.sql` (staging release process). Safe before or after the frontend: the old function keeps working.
2. **Authentication > Hooks**: turn on **Before User Created** = `private.auth_rate_limit_before_user_created` (sign-up limit: 5 per email and per IP in 5 minutes). It is in the database but was off as of 2026-11-28.
3. **Authentication > Hooks**: **Password Verification Attempt**. The lockout hook needs a Supabase Teams plan; if the plan does not allow it, it stays off and Supabase's own per-IP limits apply.
4. **Authentication > Rate Limits**: keep per-IP limits on. Do not set them so low that a shared office or mobile network locks people out.
5. **CAPTCHA (optional, needs a Cloudflare account)**:
   1. In Cloudflare, create a Turnstile widget for the site domains (staging and production, plus localhost for testing). Copy the site key and secret key.
   2. Set `VITE_TURNSTILE_SITE_KEY=<site key>` in the Vercel project for that environment and redeploy the frontend.
   3. Only after that deploy is live, in Supabase **Authentication > Bot and Abuse Protection**, enable CAPTCHA, provider **Turnstile**, and paste the **secret** key.
   4. To turn it off, disable it in Supabase first, then remove the site key.
   Order matters: if Supabase CAPTCHA is on while the site has no key, every sign-in, sign-up and reset fails with the security-check message.

## Known limits

- The owner form's Turnstile check is enforced in the browser only. A script calling the API directly can skip it; the per-visitor and per-contact limits in the database are the server-side guard. Server-side Turnstile checking would need an Edge Function holding the secret, which is not built here.
- The honeypot and time checks on the checked function can also be skipped by a direct API caller.
- Addresses can be shared (mobile carriers, offices). 5 an hour per address is meant to leave room for several real owners behind one address.
- Repeat sign-up with an email that already has an unconfirmed account is still untested on staging (needs the test accounts).
