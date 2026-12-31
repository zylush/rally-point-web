import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Award, Bell, ChevronRight, Flame, GraduationCap, MapPin, Pencil, QrCode, Receipt, Shuffle, Trash2, Trophy, UserRoundCog } from 'lucide-react'
import { AppHeader, AppShell, SignOutAction } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonCard, SkeletonLine, SkeletonRows } from '../components/Skeleton'
import { MemberAvatar } from '../components/MemberIdentity'
import { passStatus, passToneClass } from '../lib/memberPass'
import { memberPhotoUrl } from '../lib/photos'
import { PickPhotos } from './AdminPhotos'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { stagger } from '../lib/motion'
import { isDemoMode } from '../lib/supabase'
import type { MemberPass, OpenPlayRosterVisibility, PlayerStatsSnapshot, SelfSkillLevel, Transaction } from '../types'
import { fmtDate, peso, ymdLocal } from '../types'

const FULL_NAME_MAX = 80
const NICKNAME_MAX = 30

function messageOf(error: unknown) {
  if (error instanceof Error) return error.message
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : 'Something went wrong. Please try again.'
}

function AccountLoading() {
  return (
    <LoadingShapes label="Loading your account…">
      <div className="space-y-4" aria-hidden>
        <SkeletonCard>
          <div className="flex items-center gap-4">
            <SkeletonBlock className="h-14 w-14 shrink-0 rounded-2xl!" />
            <div className="flex-1 space-y-2">
              <SkeletonLine size="heading" className="w-3/5" />
              <SkeletonLine className="w-2/5" />
            </div>
          </div>
        </SkeletonCard>
        <SkeletonCard>
          <SkeletonLine size="subtitle" className="w-1/3" />
          <SkeletonRows count={2} />
        </SkeletonCard>
      </div>
    </LoadingShapes>
  )
}

/** The member's own page: who they are, their clubs and memberships, and everything else they own. */
export function MemberAccount() {
  const { user, refresh } = useAuth()
  const userId = user?.id
  const [passes, setPasses] = useState<MemberPass[]>([])
  const [txs, setTxs] = useState<Transaction[]>([])
  const [unread, setUnread] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [busyClub, setBusyClub] = useState<string | null>(null)
  const [clubError, setClubError] = useState<{ clubId: string; message: string } | null>(null)

  const loadPasses = useCallback(async () => {
    if (!userId) return
    setPasses(await api.myMemberPasses(userId))
  }, [userId])

  useEffect(() => {
    if (!userId) return
    let current = true
    void (async () => {
      setLoading(true)
      setLoadError(null)
      try {
        const [list, notes, charges] = await Promise.all([
          api.myMemberPasses(userId),
          api.notifications(userId),
          api.transactions(userId, 'member'),
        ])
        if (!current) return
        setPasses(list)
        setUnread(notes.filter((note) => !note.read).length)
        setTxs(charges.slice(0, 3))
      } catch (error) {
        if (current) setLoadError(messageOf(error))
      } finally {
        if (current) setLoading(false)
      }
    })()
    return () => {
      current = false
    }
  }, [userId])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4000)
    return () => window.clearTimeout(timer)
  }, [toast])

  async function clubAction(pass: MemberPass, action: 'request' | 'withdraw') {
    if (!userId) return
    setBusyClub(pass.club_id)
    setClubError(null)
    try {
      if (action === 'request') {
        await api.requestMembership(userId, pass.club_id)
        setToast(`Request sent to ${pass.club_name}.`)
      } else if (pass.request) {
        await api.cancelMembershipRequest(userId, pass.request.id)
        setToast('Request withdrawn.')
      }
      await loadPasses()
    } catch (error) {
      setClubError({ clubId: pass.club_id, message: messageOf(error) })
    } finally {
      setBusyClub(null)
    }
  }

  const recorded = (t: Transaction) => !isDemoMode || t.verification_status === 'unverified'
  const greetingName = user?.nickname || user?.full_name.split(' ')[0] || 'there'

  return (
    <AppShell role="member">
      <AppHeader title="Account" subtitle={`Hi, ${greetingName}`} />
      <main className="safe-bottom px-4 pt-4 space-y-4">
        {user ? <ProfileCard onSaved={refresh} onToast={setToast} /> : null}
        {user ? <PlayerStatsCard /> : null}
        {user ? <PlayerSettingsCard onSaved={refresh} onToast={setToast} /> : null}
        {user ? <OpenPlayPrivacyCard onSaved={refresh} onToast={setToast} /> : null}

        {loading ? (
          <AccountLoading />
        ) : loadError ? (
          <section className="card p-4 border-red-200 bg-red-50 text-body text-red-800" role="alert">
            {loadError}
          </section>
        ) : (
          <>
            <section className="enter-rise space-y-3" aria-labelledby="my-clubs-heading">
              <h2 id="my-clubs-heading" className="text-title font-semibold px-1">My clubs</h2>
              {passes.length === 0 ? (
                <div className="card p-4 space-y-3">
                  <p className="text-subtitle text-muted">You have not joined a club yet. Book a court at a club to join it as a player.</p>
                  <Link to="/clubs" className="btn-secondary">Find a court <ChevronRight size={16} aria-hidden /></Link>
                </div>
              ) : (
                passes.map((pass, index) => (
                  <ClubMembershipCard
                    key={pass.club_id}
                    pass={pass}
                    index={index}
                    busy={busyClub === pass.club_id}
                    error={clubError?.clubId === pass.club_id ? clubError.message : null}
                    onRequest={() => void clubAction(pass, 'request')}
                    onWithdraw={() => void clubAction(pass, 'withdraw')}
                  />
                ))
              )}
            </section>

            <nav className="card divide-y divide-line" aria-label="More for you">
              <AccountRow to="/host/open-play/new" icon={<Flame size={20} />} title="Host open play" detail="Create a community game — no club needed" />
              <AccountRow to="/member/leaderboard" icon={<Trophy size={20} />} title="Leaderboard" detail="Club rankings and results" />
              <AccountRow to="/member/tournaments" icon={<Shuffle size={20} />} title="Tournaments" detail="Brackets and results" />
              <AccountRow to="/member/notifications" icon={<Bell size={20} />} title="Notifications" detail="Bookings and reminders" badge={unread || undefined} />
              <AccountRow to="/member/transactions" icon={<Receipt size={20} />} title="Transactions" detail={isDemoMode ? 'Everything you paid' : 'Charges your clubs recorded'} />
              <AccountRow to="/clubs" icon={<MapPin size={20} />} title="Find a court" detail="Clubs you can book online" />
              <AccountRow to="/member/coaches" icon={<GraduationCap size={20} />} title="Book a coach" detail="Lesson times at your club" />
              <AccountRow to="/coach" icon={<UserRoundCog size={20} />} title="Coach tools" detail="For coaches linked by a club" />
            </nav>

            <section className="enter-rise card p-4" style={stagger(2)}>
              <div className="flex items-center justify-between">
                <h2 className="text-subtitle font-semibold">{isDemoMode ? 'Recent payments' : 'Recent charges'}</h2>
                <Link to="/member/transactions" className="quiet-action">
                  See all
                </Link>
              </div>
              {txs.length === 0 ? (
                <p className="text-subtitle text-muted py-2">{isDemoMode ? 'No payments yet.' : 'No charges recorded yet.'}</p>
              ) : (
                txs.map((t) => (
                  <div key={t.id} className="list-row">
                    <div className="flex-1 min-w-0">
                      <p className="text-subtitle font-semibold wrap-anywhere">{t.description}</p>
                      <p className="text-body text-muted">{recorded(t) ? 'Recorded ' : ''}{fmtDate(t.created_at)}</p>
                    </div>
                    <p className="shrink-0 text-subtitle font-semibold tabular-nums">{peso(t.amount)}</p>
                  </div>
                ))
              )}
            </section>
          </>
        )}

        <section className="border-t border-line pt-4">
          <SignOutAction className="btn-compact btn-compact-danger">
            Log out
          </SignOutAction>
        </section>
      </main>
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </AppShell>
  )
}

/** Photo, full name and nickname, each editable by the member. */
function ProfileCard({ onSaved, onToast }: { onSaved: () => Promise<void>; onToast: (message: string) => void }) {
  const { user } = useAuth()
  const [editing, setEditing] = useState(false)
  const [fullName, setFullName] = useState('')
  const [nickname, setNickname] = useState('')
  const [saving, setSaving] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!user) return null

  function startEditing() {
    setFullName(user!.full_name)
    setNickname(user!.nickname ?? '')
    setError(null)
    setEditing(true)
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!fullName.trim()) {
      setError('Please enter your name')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await api.updateMyAccount(user!.id, { full_name: fullName, nickname })
      await onSaved()
      setEditing(false)
      onToast('Your name is saved.')
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setSaving(false)
    }
  }

  async function changePhoto(file: File | null) {
    setPhotoBusy(true)
    setError(null)
    try {
      await api.setMyPhoto(user!.id, file, user!.photo_path ?? null)
      await onSaved()
      onToast(file ? 'Your photo is saved.' : 'Your photo is removed.')
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setPhotoBusy(false)
    }
  }

  return (
    <section className="enter-rise card p-4 space-y-3" aria-label="Your profile">
      <div className="flex items-center gap-4">
        <MemberAvatar name={user.full_name} photoUrl={user.photo_path ? memberPhotoUrl(user.photo_path) : null} />
        <div className="min-w-0">
          <p className="text-title font-semibold break-words">{user.full_name}</p>
          {user.nickname ? <p className="text-body text-muted">Goes by <span className="font-semibold">{user.nickname}</span></p> : null}
          <p className="text-body text-muted wrap-anywhere">{user.email}</p>
        </div>
      </div>

      {editing ? (
        <form className="form-panel max-w-[480px] space-y-3" onSubmit={(event) => void save(event)} noValidate>
          <div>
            <label className="label" htmlFor="account-full-name">Full name</label>
            <input
              id="account-full-name"
              className="input"
              value={fullName}
              maxLength={FULL_NAME_MAX}
              autoComplete="name"
              aria-describedby="account-full-name-hint"
              onChange={(event) => setFullName(event.target.value)}
            />
            <p id="account-full-name-hint" className="text-body text-muted mt-1">Your clubs see this name on your member card.</p>
          </div>
          <div>
            <label className="label" htmlFor="account-nickname">Nickname (optional)</label>
            <input
              id="account-nickname"
              className="input"
              value={nickname}
              maxLength={NICKNAME_MAX}
              autoComplete="nickname"
              aria-describedby="account-nickname-hint"
              onChange={(event) => setNickname(event.target.value)}
            />
            <p id="account-nickname-hint" className="text-body text-muted mt-1">What you like to be called in the app.</p>
          </div>
          <div className="action-row">
            <button type="submit" className="btn-primary" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn-secondary" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="action-row">
          <button type="button" className="btn-secondary" onClick={startEditing}>
            <Pencil size={18} aria-hidden /> Edit name
          </button>
          <PickPhotos label={photoBusy ? 'Saving photo…' : user.photo_path ? 'Change photo' : 'Add photo'} disabled={photoBusy} onPick={(files) => void changePhoto(files[0])} />
          {user.photo_path ? (
            <button type="button" className="btn-secondary" onClick={() => void changePhoto(null)} disabled={photoBusy}>
              <Trash2 size={18} aria-hidden /> Remove photo
            </button>
          ) : null}
        </div>
      )}
      {error ? <p className="text-body text-red-700" role="alert">{error}</p> : null}
    </section>
  )
}

/** Current quarterly season rating (provisional until 10 games), streaks & earned badges. */
function PlayerStatsCard() {
  const { user } = useAuth()
  const [stats, setStats] = useState<PlayerStatsSnapshot | null>(null)

  useEffect(() => {
    if (!user || typeof api.getMyPlayerStats !== 'function') return
    let active = true
    Promise.resolve(api.getMyPlayerStats())
      .then((res) => { if (active) setStats(res ?? null) })
      .catch(() => { if (active) setStats(null) })
    return () => { active = false }
  }, [user])

  if (!user || !stats?.current_season) return null
  const s = stats.current_season
  const progress = Math.min(100, Math.round((s.games_played / 10) * 100))

  return (
    <section className="enter-rise card p-4 space-y-3" aria-labelledby="my-season-rating-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="my-season-rating-heading" className="flex items-center gap-2 text-subtitle font-semibold text-ink">
          <Trophy size={18} className="text-amber-600" aria-hidden />
          Season {s.season_key} rating
        </h2>
        <span className={`pill ${s.is_rated ? 'pill-ok' : 'pill-warn'}`}>
          {s.is_rated ? `Rated · ${Math.round(s.rating)}` : `Provisional (${s.games_played}/10)`}
        </span>
      </div>
      {!s.is_rated ? (
        <div className="space-y-1">
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div className="h-full bg-brand-700" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-body text-muted">
            Play {Math.max(0, 10 - s.games_played)} more rated game{10 - s.games_played === 1 ? '' : 's'} to unlock your official {s.season_key} rating.
          </p>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-body">
        <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
          <p className="text-muted">Record</p>
          <p className="font-bold tabular-nums">{s.wins}W–{s.losses}L</p>
        </div>
        <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
          <p className="text-muted flex items-center gap-1"><Flame size={14} aria-hidden /> Win streak</p>
          <p className="font-bold tabular-nums">{s.current_win_streak} (best {s.best_win_streak})</p>
        </div>
        <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
          <p className="text-muted">Weekly streak</p>
          <p className="font-bold tabular-nums">{s.weekly_play_streak} wk</p>
        </div>
        <div className="rounded-xl border border-line bg-slate-50/70 p-2.5">
          <p className="text-muted">Badges</p>
          <p className="font-bold tabular-nums">{stats.badges.length}</p>
        </div>
      </div>
      {stats.badges.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {stats.badges.map((b) => (
            <span key={b.badge_code} className="pill pill-brand inline-flex items-center gap-1" title={b.description}>
              <Award size={13} aria-hidden /> {b.label}
            </span>
          ))}
        </div>
      ) : null}
      <Link to={`/players/${user.id}`} className="text-link inline-flex min-h-12 items-center text-body font-semibold">
        View my public profile <ChevronRight size={16} aria-hidden />
      </Link>
    </section>
  )
}

/** Skill level, optional self-rating label, short bio, and public stats visibility toggles. */
function PlayerSettingsCard({ onSaved, onToast }: { onSaved: () => Promise<void>; onToast: (message: string) => void }) {
  const { user } = useAuth()
  const [skill, setSkill] = useState<'' | SelfSkillLevel>(user?.self_skill_level ?? '')
  const [label, setLabel] = useState(user?.skill_rating_label ?? '')
  const [bio, setBio] = useState(user?.bio ?? '')
  const [showRating, setShowRating] = useState(user?.show_rating_publicly !== false)
  const [showHistory, setShowHistory] = useState(user?.show_match_history_publicly !== false)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setSkill(user?.self_skill_level ?? '')
    setLabel(user?.skill_rating_label ?? '')
    setBio(user?.bio ?? '')
    setShowRating(user?.show_rating_publicly !== false)
    setShowHistory(user?.show_match_history_publicly !== false)
  }, [user?.self_skill_level, user?.skill_rating_label, user?.bio, user?.show_rating_publicly, user?.show_match_history_publicly])

  if (!user) return null

  async function save(e: FormEvent) {
    e.preventDefault()
    if (saving || typeof api.updateMyPlayerProfile !== 'function') return
    setSaving(true)
    setError(null)
    try {
      await api.updateMyPlayerProfile(user!.id, {
        self_skill_level: skill || null,
        skill_rating_label: label.trim() || null,
        bio: bio.trim() || null,
        show_rating_publicly: showRating,
        show_match_history_publicly: showHistory,
      })
      await onSaved()
      setOpen(false)
      onToast('Player profile saved.')
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="enter-rise card p-4 space-y-3" aria-labelledby="player-settings-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="player-settings-heading" className="text-subtitle font-semibold text-ink">
            Skill &amp; player profile
          </h2>
          <p className="text-body text-muted">
            {user.self_skill_level ? `Level: ${user.self_skill_level}` : 'Set your skill level'}
            {user.skill_rating_label ? ` · ${user.skill_rating_label}` : ''}
          </p>
        </div>
        <button type="button" className="btn-secondary min-h-12" onClick={() => setOpen((v) => !v)}>
          {open ? 'Close' : 'Edit skill'}
        </button>
      </div>
      {open ? (
        <form onSubmit={(e) => void save(e)} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="profile-skill-level">Skill level</label>
              <select id="profile-skill-level" className="input" value={skill} onChange={(e) => setSkill(e.target.value as '' | SelfSkillLevel)}>
                <option value="">Not set</option>
                <option value="beginner">Beginner</option>
                <option value="novice">Novice</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="profile-rating-label">Tier / DUPR label (optional)</label>
              <input id="profile-rating-label" className="input" maxLength={20} placeholder="e.g. 3.5" value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="profile-bio">Short bio (optional)</label>
            <textarea id="profile-bio" rows={2} maxLength={200} className="input" value={bio} onChange={(e) => setBio(e.target.value)} />
          </div>
          <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
            <input type="checkbox" checked={showRating} onChange={(e) => setShowRating(e.target.checked)} className="h-5 w-5 accent-brand-700" />
            Show my season rating publicly
          </label>
          <label className="flex min-h-12 cursor-pointer items-center gap-2 text-body font-medium text-ink">
            <input type="checkbox" checked={showHistory} onChange={(e) => setShowHistory(e.target.checked)} className="h-5 w-5 accent-brand-700" />
            Show my recent games publicly
          </label>
          {error ? <p className="text-body text-red-700" role="alert">{error}</p> : null}
          <button type="submit" disabled={saving} className="btn-primary min-h-12">
            {saving ? 'Saving…' : 'Save profile'}
          </button>
        </form>
      ) : null}
    </section>
  )
}

/** Controls whether the member appears on public Open Play "Who's in" rosters. */
function OpenPlayPrivacyCard({ onSaved, onToast }: { onSaved: () => Promise<void>; onToast: (message: string) => void }) {
  const { user } = useAuth()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!user) return null

  const current: OpenPlayRosterVisibility = user.open_play_roster_visibility ?? 'display_name'

  async function choose(next: OpenPlayRosterVisibility) {
    if (saving || next === current) return
    setSaving(true)
    setError(null)
    try {
      await api.setMyOpenPlayPrivacy(user!.id, next)
      await onSaved()
      onToast(next === 'hidden' ? 'You now show as Anonymous player on open play rosters.' : 'Your display name is now visible on open play rosters.')
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="enter-rise card p-4 space-y-3" aria-labelledby="open-play-privacy-heading">
      <div>
        <h2 id="open-play-privacy-heading" className="text-subtitle font-semibold text-ink">
          Open play privacy
        </h2>
        <p className="text-body text-muted">
          Choose how you appear on public &ldquo;Who&apos;s in&rdquo; lists for open play sessions. Club staff always see your full name for check-in.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="Open play roster visibility">
        <button
          type="button"
          disabled={saving}
          aria-pressed={current === 'display_name'}
          onClick={() => void choose('display_name')}
          className={`control-feedback rounded-xl border px-3 py-2 text-left min-h-12 ${
            current === 'display_name'
              ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
              : 'border-field bg-white text-ink'
          }`}
        >
          <span className="block text-subtitle font-semibold">Show my name</span>
          <span className="block text-body text-muted">Nickname, or first name + last initial</span>
        </button>
        <button
          type="button"
          disabled={saving}
          aria-pressed={current === 'hidden'}
          onClick={() => void choose('hidden')}
          className={`control-feedback rounded-xl border px-3 py-2 text-left min-h-12 ${
            current === 'hidden'
              ? 'border-brand-700 bg-brand-50 text-ink ring-1 ring-brand-700'
              : 'border-field bg-white text-ink'
          }`}
        >
          <span className="block text-subtitle font-semibold">Stay anonymous</span>
          <span className="block text-body text-muted">Shown as Anonymous player with no photo</span>
        </button>
      </div>
      {error ? <p className="text-body text-red-700" role="alert">{error}</p> : null}
    </section>
  )
}

/** Days before the expiry date when Renew becomes the main button (the admin dashboard's "ending soon"). */
const RENEW_SOON_DAYS = 7

/** The membership has ended, or ends within RENEW_SOON_DAYS, in Philippine time. */
function renewalDue(pass: MemberPass, now = new Date()) {
  if (!pass.membership_type) return false
  if (!pass.is_active_member) return true
  return !!pass.expiry_date && pass.expiry_date.slice(0, 10) <= ymdLocal(new Date(now.getTime() + RENEW_SOON_DAYS * 86400000))
}

/** One club: membership state, the request in progress, and what the member can do next. */
function ClubMembershipCard({
  pass,
  index,
  busy,
  error,
  onRequest,
  onWithdraw,
}: {
  pass: MemberPass
  index: number
  busy: boolean
  error: string | null
  onRequest: () => void
  onWithdraw: () => void
}) {
  const status = passStatus(pass)
  const pending = pass.request?.status === 'pending'
  const declined = pass.request?.status === 'declined' ? pass.request : null
  const due = renewalDue(pass)
  // An active member needs the code most; asking to renew stays small until the membership is ending.
  const qrFirst = pass.is_active_member && (!due || pending)
  const askClass = due ? 'btn-primary' : pass.is_active_member ? 'quiet-action' : 'btn-secondary'
  const askLabel = pass.membership_type ? 'Renew membership' : 'Become a member'
  return (
    <article className="enter-rise card p-4 space-y-3" style={stagger(index + 1)} aria-label={pass.club_name}>
      <div className="flex flex-col items-start gap-2 min-[440px]:flex-row min-[440px]:justify-between min-[440px]:gap-3">
        <div className="min-w-0">
          <h3 className="text-subtitle font-semibold break-words">{pass.club_name}</h3>
          <p className="text-body text-muted">{status.detail}</p>
          <p className="text-body font-mono text-muted">ID {pass.member_code}</p>
        </div>
        <span className={`pill ${passToneClass[status.tone]} shrink-0`}>{status.label}</span>
      </div>

      {pending ? (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3 text-body text-amber-950" role="status">
          <p className="font-semibold">Membership request sent {fmtDate(pass.request!.requested_at)}</p>
          <p className="mt-1">Pay {pass.club_name} at the front desk or by online payment. Staff will confirm your membership.</p>
        </div>
      ) : declined ? (
        <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 text-body text-slate-800">
          <p className="font-semibold">Your last request was not approved</p>
          {declined.decline_reason ? <p className="mt-1">Reason: {declined.decline_reason}</p> : null}
        </div>
      ) : null}

      <div className="action-row">
        <Link to={`/member/pass?club=${encodeURIComponent(pass.club_id)}`} className={qrFirst ? 'btn-primary' : 'btn-secondary'}>
          {/* Without the picture, both actions fit one row on a phone. */}
          <QrCode size={18} className="max-sm:hidden" aria-hidden /> Show my QR
        </Link>
        {pending ? (
          <button type="button" className="btn-secondary" onClick={onWithdraw} disabled={busy} aria-busy={busy}>
            {busy ? 'Withdrawing…' : 'Withdraw request'}
          </button>
        ) : (
          <button type="button" className={askClass} onClick={onRequest} disabled={busy} aria-busy={busy}>
            {busy ? 'Sending…' : askLabel}
          </button>
        )}
      </div>
      {error ? <p className="text-body text-red-700" role="alert">{error}</p> : null}
    </article>
  )
}

function AccountRow({ to, icon, title, detail, badge }: { to: string; icon: ReactNode; title: string; detail: string; badge?: number }) {
  return (
    <Link to={to} className="control-feedback flex min-h-[64px] items-center gap-3 px-4 py-2">
      <span className="action-tile-icon shrink-0" aria-hidden>{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-subtitle font-semibold">{title}</span>
        <span className="block text-body text-muted">{detail}</span>
      </span>
      {badge ? (
        <span className="text-body font-bold bg-red-700 text-white rounded-full min-w-7 h-7 px-2 flex items-center justify-center" aria-label={`${badge} unread`}>
          {badge}
        </span>
      ) : (
        <ChevronRight className="shrink-0 text-muted" size={20} aria-hidden />
      )}
    </Link>
  )
}
