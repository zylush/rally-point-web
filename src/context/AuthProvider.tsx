import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { isDemoMode, supabase } from '../lib/supabase'
import { demoStore } from '../lib/demoStore'
import { clearCachedPasses } from '../lib/passCache'
import { api } from '../lib/api'
import {
  CLUB_UNAVAILABLE_EVENT,
  chooseActiveClub,
  getActiveClubId,
  rememberClub,
  setActiveClubId,
} from '../lib/clubContext'
import type { MyClub, OwnerClub, Profile } from '../types'
import { AuthContext, type SignUpResult } from './AuthContext'

interface Access {
  profile: Profile
  clubs: MyClub[]
  activeClub: MyClub | null
  /** Clubs the person owns through an owner invite (any status). */
  ownerClubs: OwnerClub[]
}

/**
 * A plain message for a court owner who cannot use the app yet: their only club
 * is still being set up, or a sign-up landed them in their own club's admin
 * screens. It replaces the generic "profile is not ready" error.
 */
class OwnerNotice extends Error {}
/** The person's clubs are all closed by the platform; carries the message they should see. */
class ClosedClubNotice extends Error {}

async function closedClubNotice(): Promise<ClosedClubNotice | null> {
  if (typeof api.myClosedClubs !== 'function') return null
  try {
    const closed = await api.myClosedClubs()
    if (!closed.length) return null
    const names = ownerNames(closed.map((club) => ({ name: club.name })) as OwnerClub[])
    return new ClosedClubNotice(
      `${names} ${closed.length === 1 ? 'is' : 'are'} closed right now, so you cannot use ${closed.length === 1 ? 'it' : 'them'} for now. Contact the club about any bookings you have there.`,
    )
  } catch {
    return null
  }
}

function ownerNames(clubs: OwnerClub[]) {
  const names = clubs.map((club) => club.name)
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * Works out where a person may act. Identity comes from profiles; authority
 * comes only from trusted club roles, memberships and platform roles, never
 * from profiles.role. Returns null when the person has no access anywhere.
 */
async function loadAccess(identity: Profile, preferredClubId?: string | null): Promise<Access | null> {
  // The owner check runs with the other lookups, while the session is certainly
  // still open. It takes up any owner invites for a confirmed email; it never
  // fails the sign-in (it answers "no owner clubs" when it cannot tell).
  const [ownerClubs, firstClubs, platform] = await Promise.all([
    api.claimOwnerClubs(),
    api.myClubs(identity.id),
    api.platformAccess(identity.id),
  ])
  if (platform === 'superadmin') {
    // Platform accounts work in the platform portal only, with no club context.
    setActiveClubId(null)
    return { profile: { ...identity, role: 'superadmin' }, clubs: [], activeClub: null, ownerClubs: [] }
  }
  // An invite taken up just now for an open club: read the club list once more.
  const clubs = ownerClubs.some((owned) => owned.status === 'active' && !firstClubs.some((club) => club.club_id === owned.club_id))
    ? await api.myClubs(identity.id)
    : firstClubs
  const activeClub = chooseActiveClub(clubs, identity.id, preferredClubId)
  if (!activeClub) {
    setActiveClubId(null)
    const waiting = ownerClubs.filter((club) => club.status === 'provisioning')
    if (waiting.length) {
      throw new OwnerNotice(
        `Your owner account is ready. ${ownerNames(waiting)} ${waiting.length === 1 ? 'is' : 'are'} still being set up. You can log in as soon as bRineLy opens ${waiting.length === 1 ? 'it' : 'them'}.`,
      )
    }
    const closed = await closedClubNotice()
    if (closed) throw closed
    return null
  }
  setActiveClubId(activeClub.club_id)
  rememberClub(identity.id, activeClub.club_id)
  return { profile: { ...identity, role: activeClub.role }, clubs, activeClub, ownerClubs }
}

async function fetchIdentity(userId: string): Promise<Profile | null> {
  if (!supabase) return null
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
  if (error) throw error
  return (data as Profile | null) ?? null
}

const profileSetupError =
  'Your club profile is not ready. Please try again or contact staff.'

/** The owner's own message when there is one; otherwise the usual setup error. */
function accessError(error: unknown) {
  if (error instanceof OwnerNotice) return error
  if (error instanceof ClosedClubNotice && error.message) return error
  return new Error(profileSetupError)
}

const invalidClubLinkError = 'This club link is not valid. Ask the club for a new link.'

const recoveryKey = 'brinely_password_recovery'

function savedRecovery() {
  try {
    if (!isDemoMode && window.location.hash === '#/reset-password') return sessionStorage.getItem(recoveryKey)
  } catch { /* Storage may be blocked. */ }
  return null
}

async function clearUnauthorizedSession() {
  clearCachedPasses()
  if (!supabase) return
  try {
    const { error } = await supabase.auth.signOut()
    if (error) console.error(error)
  } catch (error) {
    console.error(error)
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Profile | null>(null)
  const [clubs, setClubs] = useState<MyClub[]>([])
  const [activeClub, setActiveClub] = useState<MyClub | null>(null)
  const [loading, setLoading] = useState(true)
  const [recoveryId, setRecoveryId] = useState(savedRecovery)

  const endRecovery = useCallback(() => setRecoveryId(null), [])

  // A reload can resume this form only in the same tab for the same account.
  useEffect(() => {
    try {
      if (recoveryId) sessionStorage.setItem(recoveryKey, recoveryId)
      else sessionStorage.removeItem(recoveryKey)
    } catch { /* Recovery still works in memory. */ }
  }, [recoveryId])

  const applyAccess = useCallback((access: Access | null) => {
    if (!access) setActiveClubId(null)
    setUser(access?.profile ?? null)
    setClubs(access?.clubs ?? [])
    setActiveClub(access?.activeClub ?? null)
  }, [])

  const refresh = useCallback(async () => {
    if (isDemoMode) {
      try {
        const identity = demoStore.currentUser()
        applyAccess(identity ? await loadAccess(identity, getActiveClubId()) : null)
      } catch (error) {
        console.error(error)
        applyAccess(null)
      }
      setLoading(false)
      return
    }
    if (!supabase) {
      applyAccess(null)
      setLoading(false)
      return
    }
    const { data } = await supabase.auth.getSession()
    const uid = data.session?.user?.id
    if (window.history.state?.recovery === 'link' && uid) setRecoveryId(uid)
    if (!uid) {
      applyAccess(null)
      setLoading(false)
      return
    }
    try {
      const identity = await fetchIdentity(uid)
      // Keep this tab's club across token refreshes when it is still allowed.
      const access = identity ? await loadAccess(identity, getActiveClubId()) : null
      if (!access) {
        applyAccess(null)
        await clearUnauthorizedSession()
      } else {
        applyAccess(access)
      }
    } catch (error) {
      console.error(error)
      applyAccess(null)
      await clearUnauthorizedSession()
    }
    setLoading(false)
  }, [applyAccess])

  useEffect(() => {
    void refresh()
    if (!isDemoMode && supabase) {
      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        // Signed out in another tab, or the session ended: drop this phone's saved QR codes.
        if (event === 'SIGNED_OUT') clearCachedPasses()
        setRecoveryId((id) => event !== 'SIGNED_OUT' && id === session?.user.id ? id : null)
        void refresh()
      })
      return () => sub.subscription.unsubscribe()
    }
  }, [refresh])

  // A club can be suspended while someone is using it; re-check where they may act.
  useEffect(() => {
    const recheck = () => void refresh()
    window.addEventListener(CLUB_UNAVAILABLE_EVENT, recheck)
    return () => window.removeEventListener(CLUB_UNAVAILABLE_EVENT, recheck)
  }, [refresh])

  const signIn = useCallback(async (email: string, password: string, captchaToken?: string) => {
    if (isDemoMode) {
      const identity = demoStore.login(email, password)
      let access: Access | null
      try {
        access = await loadAccess(identity)
      } catch (error) {
        demoStore.logout()
        applyAccess(null)
        throw accessError(error)
      }
      if (!access) {
        demoStore.logout()
        applyAccess(null)
        throw new Error(profileSetupError)
      }
      applyAccess(access)
      return access.profile
    }
    if (!supabase) throw new Error('Supabase not configured')
    const { data, error } = await supabase.auth.signInWithPassword({ email, password, ...(captchaToken ? { options: { captchaToken } } : {}) })
    if (error) throw error
    const uid = data.user?.id
    if (!uid) throw new Error('No user returned')
    try {
      const identity = await fetchIdentity(uid)
      const access = identity ? await loadAccess(identity) : null
      if (!access) throw new Error(profileSetupError)
      applyAccess(access)
      return access.profile
    } catch (error) {
      applyAccess(null)
      await clearUnauthorizedSession()
      throw accessError(error)
    }
  }, [applyAccess])

  // The club a pending sign-up came from, so confirming the code opens that club.
  // It only picks among the person's trusted clubs; it never grants access.
  const pendingSignup = useRef<{ email: string; clubId?: string } | null>(null)

  /** After a new account has a session: load trusted access and accept only a member. */
  const finishMemberSignup = useCallback(
    async (userId: string, preferredClubId?: string) => {
      try {
        const identity = await fetchIdentity(userId)
        const access = identity ? await loadAccess(identity, preferredClubId) : null
        if (access && access.profile.role !== 'member') {
          // Sign-up only ever opens a member's screens. An owner whose club is
          // already open is told to log in, which opens their admin screens.
          const owned = access.ownerClubs.find((club) => club.club_id === access.activeClub?.club_id)
          if (owned) throw new OwnerNotice(`Your owner account is ready. Log in to manage ${owned.name}.`)
        }
        if (!access || access.profile.role !== 'member') throw new Error(profileSetupError)
        applyAccess(access)
        return access.profile
      } catch (error) {
        applyAccess(null)
        await clearUnauthorizedSession()
        throw accessError(error)
      }
    },
    [applyAccess],
  )

  const signUpMember = useCallback(
    async (input: {
      email: string
      password: string
      full_name: string
      phone?: string
      clubSlug?: string
      /** The Turnstile token, only when CAPTCHA is configured. */
      captchaToken?: string
    }): Promise<SignUpResult> => {
      const email = input.email.trim().toLowerCase()
      const full_name = input.full_name.trim()
      if (!full_name) throw new Error('Please enter your name')
      if (input.password.length < 6) throw new Error('Password must be at least 6 characters')

      // A join link names its club; check it before creating the account.
      const clubSlug = input.clubSlug?.trim() || undefined
      const joining = clubSlug ? await api.publicClub(clubSlug) : null
      if (clubSlug && !joining) throw new Error(invalidClubLinkError)

      if (isDemoMode) {
        const identity = demoStore.registerMember({
          email,
          password: input.password,
          full_name,
          phone: input.phone?.trim() || undefined,
          clubSlug,
        })
        let access: Access | null
        try {
          access = await loadAccess(identity, joining?.id)
        } catch (error) {
          demoStore.logout()
          throw accessError(error)
        }
        if (!access) throw new Error(profileSetupError)
        applyAccess(access)
        return { status: 'signed_in', profile: access.profile }
      }
      if (!supabase) throw new Error('Supabase not configured')

      // Public signup is always member — never admin/staff. Only the club link
      // is added to the sign-up details, and only when one was used.
      const details: Record<string, string | null> = { full_name, phone: input.phone?.trim() || null }
      if (clubSlug) details.club_slug = clubSlug
      const { data, error } = await supabase.auth.signUp({
        email,
        password: input.password,
        options: { data: details, ...(input.captchaToken ? { captchaToken: input.captchaToken } : {}) },
      })
      if (error) throw error
      if (!data.user) throw new Error('Sign-up failed')

      // With email confirmation on there is no session yet: the person types
      // the code from the email, then verifySignupCode signs them in.
      if (!data.session) {
        pendingSignup.current = { email, clubId: joining?.id }
        return { status: 'needs_code', email }
      }

      pendingSignup.current = null
      const profile = await finishMemberSignup(data.user.id, joining?.id)
      return { status: 'signed_in', profile }
    },
    [applyAccess, finishMemberSignup],
  )

  const verifySignupCode = useCallback(
    async (rawEmail: string, rawCode: string) => {
      if (isDemoMode) throw new Error('Sign-up codes are not used in the demo')
      if (!supabase) throw new Error('Supabase not configured')
      const email = rawEmail.trim().toLowerCase()
      const token = rawCode.replace(/\D/g, '')
      const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'signup' })
      if (error) throw error
      const uid = data.user?.id ?? data.session?.user?.id
      if (!uid) throw new Error('No user returned')
      const pending = pendingSignup.current
      const clubId = pending?.email === email ? pending.clubId : undefined
      pendingSignup.current = null
      return finishMemberSignup(uid, clubId)
    },
    [finishMemberSignup],
  )

  const resendSignupCode = useCallback(async (rawEmail: string, captchaToken?: string) => {
    if (isDemoMode) throw new Error('Sign-up codes are not used in the demo')
    if (!supabase) throw new Error('Supabase not configured')
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: rawEmail.trim().toLowerCase(),
      ...(captchaToken ? { options: { captchaToken } } : {}),
    })
    if (error) throw error
  }, [])

  const joinClub = useCallback(
    async (slug: string, options?: { asPlayer?: boolean }) => {
      if (!user) throw new Error('Please sign in to join a club')
      // As a player: no membership, just enough to book there. A join link keeps its own terms.
      const clubId = options?.asPlayer
        ? await api.joinClubAsPlayer(user.id, slug)
        : await api.joinClub(user.id, slug)
      const identity = isDemoMode ? demoStore.currentUser() : await fetchIdentity(user.id)
      const access = identity ? await loadAccess(identity, clubId) : null
      if (!access?.activeClub) throw new Error(profileSetupError)
      applyAccess(access)
      return access.activeClub
    },
    [user, applyAccess],
  )

  const switchClub = useCallback(
    (clubId: string) => {
      if (!user) return
      const next = clubs.find((club) => club.club_id === clubId)
      if (!next) return
      setActiveClubId(next.club_id)
      rememberClub(user.id, next.club_id)
      setActiveClub(next)
      setUser({ ...user, role: next.role })
    },
    [user, clubs],
  )

  const resetPassword = useCallback(async (email: string, captchaToken?: string) => {
    if (isDemoMode) {
      return
    }
    if (!supabase) throw new Error('Supabase not configured')
    const normalizedEmail = email.trim().toLowerCase()
    // Failed links may carry only an error, with no type to distinguish them from OAuth.
    const redirectTo = new URL(`${import.meta.env.BASE_URL}?recovery=1`, window.location.origin).href
    const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, captchaToken ? { redirectTo, captchaToken } : { redirectTo })
    if (error) throw error
  }, [])

  const updatePassword = useCallback(async (password: string) => {
    if (!supabase || !recoveryId || user?.id !== recoveryId) throw new Error('Invalid reset link')
    const { data } = await supabase.auth.getSession()
    if (data.session?.user.id !== recoveryId) {
      endRecovery()
      throw new Error('Invalid reset link')
    }
    const { error } = await supabase.auth.updateUser({ password })
    if (error) {
      if (error.status === 401 || error.code === 'session_expired' || error.code === 'session_not_found') endRecovery()
      throw error
    }
    endRecovery()
  }, [user, recoveryId, endRecovery])

  const signInWithGoogle = useCallback(async () => {
    if (isDemoMode) {
      throw new Error('Google sign-in is available in live mode. Use a quick demo account or email below.')
    }
    if (!supabase) throw new Error('Supabase not configured')
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.href },
    })
    if (error) throw error
  }, [])

  const signOut = useCallback(async () => {
    // The next person on a shared phone must not see this person's QR codes.
    clearCachedPasses()
    if (isDemoMode) {
      demoStore.logout()
      applyAccess(null)
      return
    }
    if (supabase) await supabase.auth.signOut()
    applyAccess(null)
  }, [applyAccess])

  const value = useMemo(
    () => ({
      user,
      loading,
      demo: isDemoMode,
      clubs,
      activeClub,
      switchClub,
      joinClub,
      signIn,
      signInWithGoogle,
      signUpMember,
      verifySignupCode,
      resendSignupCode,
      resetPassword,
      canResetPassword: !!recoveryId && recoveryId === user?.id,
      updatePassword,
      endRecovery,
      signOut,
      refresh,
    }),
    [user, loading, clubs, activeClub, switchClub, joinClub, signIn, signInWithGoogle, signUpMember, verifySignupCode, resendSignupCode, resetPassword, recoveryId, updatePassword, endRecovery, signOut, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
