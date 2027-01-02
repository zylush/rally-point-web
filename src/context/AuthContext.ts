import { createContext, useContext } from 'react'
import type { MyClub, Profile } from '../types'

/**
 * What happened after a public sign-up. With email confirmation on, the new
 * account has no session until the person types the code from the email.
 */
export type SignUpResult =
  | { status: 'signed_in'; profile: Profile }
  | { status: 'needs_code'; email: string }

interface AuthState {
  user: Profile | null
  loading: boolean
  demo: boolean
  /** Clubs this person can act in (from trusted access records). */
  clubs: MyClub[]
  /** The club the app is currently showing; null for platform superadmins. */
  activeClub: MyClub | null
  /** Switch to another of the person's clubs. Their role follows the club. */
  switchClub: (clubId: string) => void
  /**
   * Join another club while signed in and switch to it; returns that club.
   * With `asPlayer`, the person joins with no membership (to book from "Find a court").
   */
  joinClub: (slug: string, options?: { asPlayer?: boolean }) => Promise<MyClub>
  /** captchaToken: the Turnstile token, only when CAPTCHA is configured. */
  signIn: (email: string, password: string, captchaToken?: string) => Promise<Profile>
  /** Optional Google OAuth sign-in when configured in Supabase Auth. */
  signInWithGoogle?: () => Promise<void>
  /** Public join — always creates a member (never admin/staff). */
  signUpMember: (input: {
    email: string
    password: string
    full_name: string
    phone?: string
    /** Set only by a club join link. */
    clubSlug?: string
    /** The Turnstile token, only when CAPTCHA is configured. */
    captchaToken?: string
  }) => Promise<SignUpResult>
  /** Confirms a new account with the 6-digit code from the sign-up email, then signs in. */
  verifySignupCode: (email: string, code: string) => Promise<Profile>
  /** Sends a fresh sign-up code to the email. */
  resendSignupCode: (email: string, captchaToken?: string) => Promise<void>
  resetPassword: (email: string, captchaToken?: string) => Promise<void>
  canResetPassword: boolean
  updatePassword: (password: string) => Promise<void>
  endRecovery: () => void
  signOut: () => Promise<void>
  refresh: () => Promise<void>
}

export const AuthContext = createContext<AuthState | null>(null)

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
