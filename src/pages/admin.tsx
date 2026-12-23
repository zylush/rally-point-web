import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Pencil, Plus, Search } from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { BackButton } from '../components/BackButton'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { isDemoMode } from '../lib/supabase'
import type {
  Member,
  MembershipType,
  MemberStatus,
  Profile,
  Transaction,
  Venue,
} from '../types'
import { bookingFeeBreakdown, fmtDate, formatBookingAddonLabel, peso } from '../types'
import { CourtDesk, MemberRowCells, WalkInForm, type DeskTabProps } from './staff'

/*
 * Loading shapes for the admin screens, drawn to the size of what replaces them
 * (name and detail lines, buttons, `.list-row` rows) so nothing jumps.
 */

/** A `.list-row` with a name, a detail line and a short value or status pill on the right. */
function RowShapes({ count, pill, avatar }: { count: number; pill: boolean; avatar: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, key) => (
        <div key={key} className="list-row min-h-16">
          {avatar ? <SkeletonBlock className="size-9 shrink-0 rounded-xl!" /> : null}
          <div className={`min-w-0 flex-1 ${avatar ? 'sm:grid sm:grid-cols-2 sm:gap-4' : ''}`}>
            <SkeletonLine size="subtitle" className="w-3/5" />
            <SkeletonLine className="w-2/5" />
          </div>
          {pill ? <SkeletonBlock className="h-6 w-16 rounded-full!" /> : <SkeletonLine size="subtitle" className="w-20" />}
        </div>
      ))}
    </>
  )
}

/** A card of list rows: transactions, members or users. */
function AdminListLoading({ label, count, pill = false, avatar = false }: { label: string; count: number; pill?: boolean; avatar?: boolean }) {
  return (
    <LoadingShapes label={label}>
      <div className="card max-w-[860px] px-4 py-1" aria-hidden>
        <RowShapes count={count} pill={pill} avatar={avatar} />
      </div>
    </LoadingShapes>
  )
}

/** The member form: labelled fields, the notes box and the save button. */
function MemberFormLoading() {
  return (
    <LoadingShapes label="Loading member…">
      <div className="form-panel form-grid card p-4" aria-hidden>
        {['w-24', 'w-14', 'w-14', 'w-36', 'w-14', 'w-24'].map((width, key) => (
          <div key={key} className={key === 0 || key === 5 ? 'col-span-full' : undefined}>
            <div className="mb-[0.4rem] flex h-[22px] items-center">
              <div className={`skeleton h-3.5 ${width}`} />
            </div>
            <SkeletonBlock className="h-[52px] w-full sm:h-[48px] sm:max-w-[440px] rounded-[14px]!" />
          </div>
        ))}
        <div className="col-span-full">
          <div className="mb-[0.4rem] flex h-[22px] items-center">
            <div className="skeleton h-3.5 w-12" />
          </div>
          <SkeletonBlock className="h-[104px] sm:h-[96px] w-full rounded-[14px]!" />
        </div>
        <SkeletonBlock className="h-[52px] w-full sm:h-[48px] sm:w-44 rounded-[16px]!" />
      </div>
    </LoadingShapes>
  )
}

export { AdminHome } from './AdminHome'

export function AdminMembers() {
  const nav = useNavigate()
  const [members, setMembers] = useState<Member[]>([])
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    void api.listMembers().then((m) => {
      setMembers(m)
      setLoading(false)
    })
  }, [])

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return members
    return members.filter(
      (m) =>
        m.full_name.toLowerCase().includes(s) ||
        m.member_code.toLowerCase().includes(s) ||
        (m.email ?? '').toLowerCase().includes(s),
    )
  }, [members, q])

  return (
    <AppShell role="admin">
      <AppHeader
        title="Members"
        subtitle={`${members.length} on file`}
        left={<BackButton />}
        right={
          <button
            type="button"
            className="flex size-12 items-center justify-center rounded-full bg-brand-700 text-white"
            onClick={() => nav('/admin/members/new')}
            aria-label="New member"
          >
            <Plus size={20} />
          </button>
        }
      />
      <main className="safe-bottom px-4 pt-4 space-y-3">
        <div className="relative sm:max-w-[420px]">
          <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 z-10 -translate-y-1/2 text-muted" aria-hidden />
          <input
            className="input input-with-icon"
            type="search"
            placeholder="Search members…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search members"
          />
        </div>
        {loading ? (
          <AdminListLoading label="Loading members…" count={6} pill avatar />
        ) : (
          <section className="enter-rise card max-w-[860px] px-4 py-1">
            {filtered.length === 0 ? <p className="py-3 text-body text-muted">No members found.</p> : null}
            {filtered.map((m) => (
              <button
                key={m.id}
                type="button"
                className="list-row min-h-16 w-full text-left"
                onClick={() => nav(`/admin/members/${m.id}`)}
              >
                <MemberRowCells member={m} />
              </button>
            ))}
          </section>
        )}
      </main>
      </AppShell>
  )
}

export function AdminMemberForm() {
  const { id } = useParams()
  const nav = useNavigate()
  const isNew = !id || id === 'new'
  const [loading, setLoading] = useState(!isNew)
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [type, setType] = useState<MembershipType>('standard')
  const [status, setStatus] = useState<MemberStatus>('active')
  const [expiry, setExpiry] = useState('')
  const [notes, setNotes] = useState('')
  const [isPlayer, setIsPlayer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (isNew) return
    void api.getMember(id!).then((m) => {
      if (!m) {
        setError('Member not found')
        setLoading(false)
        return
      }
      setFullName(m.full_name)
      setEmail(m.email ?? '')
      setPhone(m.phone ?? '')
      // A player has no plan yet; saving this form with a plan makes them a member.
      setIsPlayer(!m.membership_type)
      setType(m.membership_type ?? 'standard')
      setStatus(m.status)
      setExpiry(m.expiry_date ?? '')
      setNotes(m.notes ?? '')
      setLoading(false)
    })
  }, [id, isNew])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.saveMember({
        id: isNew ? undefined : id,
        full_name: fullName,
        email,
        phone,
        membership_type: type,
        status,
        expiry_date: expiry || undefined,
        notes,
      })
      nav('/admin/members')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppShell role="admin">
      <AppHeader
        title={isNew ? 'New member' : 'Update member'}
        subtitle="Member directory record"
        left={<BackButton />}
      />
      <main className="safe-bottom px-4 pt-4">
        {loading ? (
          <MemberFormLoading />
        ) : (
          <form className="enter-rise form-panel form-grid card p-4" onSubmit={submit}>
            <div className="col-span-full">
              <label className="label" htmlFor="member-name">Full name</label>
              <input id="member-name" className="input" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="member-email">Email</label>
              <input id="member-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="member-phone">Phone</label>
              <input id="member-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="member-plan">Membership type</label>
              {isPlayer ? (
                <p className="text-sm text-amber-800 mb-2" role="note">
                  This player has no membership yet. Saving gives them the plan you choose here.
                </p>
              ) : null}
              <select id="member-plan" className="input" value={type} onChange={(e) => setType(e.target.value as MembershipType)}>
                <option value="basic">Basic</option>
                <option value="standard">Standard</option>
                <option value="premium">Premium</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="member-status">Status</label>
              <select id="member-status" className="input" value={status} onChange={(e) => setStatus(e.target.value as MemberStatus)}>
                <option value="active">Active</option>
                <option value="pending">Pending</option>
                <option value="expired">Expired</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
            <div className="col-span-full">
              <label className="label" htmlFor="member-expiry">Expiry date</label>
              <input id="member-expiry" className="input" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            </div>
            <div className="col-span-full">
              <label className="label" htmlFor="member-notes">Notes</label>
              <textarea id="member-notes" className="input min-h-24" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
            {error ? <p role="alert" className="col-span-full text-sm font-semibold text-red-600">{error}</p> : null}
            <button className="btn-primary max-sm:w-full" disabled={busy} aria-busy={busy}>
              {busy ? 'Saving…' : isNew ? 'Create member' : 'Save changes'}
            </button>
            {!isNew ? (
              <p className="flex items-center gap-1 text-body text-muted">
                <Pencil size={14} aria-hidden /> Editing existing record
              </p>
            ) : null}
          </form>
        )}
      </main>
      </AppShell>
  )
}

export function AdminOps() {
  const { user } = useAuth()
  const [venues, setVenues] = useState<Venue[]>([])
  const [venueId, setVenueId] = useState('')
  const [venueError, setVenueError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void api.listVenues(user?.id, 'admin').then((next) => {
      if (!active) return
      setVenues(next)
      setVenueId(next[0]?.id ?? '')
    }).catch((cause: unknown) => {
      if (active) setVenueError(cause instanceof Error ? cause.message : 'Could not load venues')
    })
    return () => { active = false }
  }, [user?.id])

  return (
    <CourtDesk role="admin" venueId={venueId} OtherTabs={AdminDeskTabs}>
      {venues.length > 1 ? (
        <section className="card p-3">
          <label className="label" htmlFor="admin-ops-venue">Venue</label>
          <select id="admin-ops-venue" className="input sm:max-w-[400px]" value={venueId} onChange={(event) => setVenueId(event.target.value)}>
            {venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
          </select>
        </section>
      ) : null}
      {venueError ? <section className="card p-4 text-sm text-red-600" role="alert">{venueError}</section> : null}
    </CourtDesk>
  )
}

function AdminDeskTabs({ tab, venueId, members, setMsg }: DeskTabProps) {
  const { user } = useAuth()
  const [checkMemberId, setCheckMemberId] = useState('')
  const activeMembers = members.filter((m) => m.status === 'active')
  // A pick that is no longer on the list (another venue, a member put on hold) does not count.
  const checkMember = activeMembers.find((m) => m.id === checkMemberId)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const checkingRef = useRef(false)
  const [checkNote, setCheckNote] = useState('')

  async function checkIn(e: FormEvent) {
    e.preventDefault()
    if (!checkMember || checkingRef.current) return
    checkingRef.current = true
    setChecking(true)
    setCheckError(null)
    try {
      if (venueId) await api.checkIn(checkMember.id, user?.id, checkNote || undefined, venueId)
      else await api.checkIn(checkMember.id, user?.id, checkNote || undefined)
      setMsg({ text: 'Checked in' })
      setCheckMemberId('')
      setCheckNote('')
    } catch (err) {
      setCheckError(err instanceof Error && err.message ? err.message : 'Could not check in. Check your connection and try again.')
    } finally {
      checkingRef.current = false
      setChecking(false)
    }
  }

  return (
    <>
      {tab === 'walkin' ? (
        <WalkInForm venueId={venueId} setMsg={setMsg} />
      ) : null}

      {tab === 'checkin' ? (
        <form className="form-panel max-w-[480px] card p-4 space-y-3" onSubmit={checkIn}>
          <div>
            <label className="label" htmlFor="admin-checkin-member">Member</label>
            <select id="admin-checkin-member" className="input" required disabled={checking} value={checkMember?.id ?? ''} onChange={(e) => setCheckMemberId(e.target.value)}>
              <option value="">Choose a member</option>
              {activeMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.member_code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="admin-checkin-note">Note (optional)</label>
            <input id="admin-checkin-note" className="input" disabled={checking} value={checkNote} onChange={(e) => setCheckNote(e.target.value)} />
          </div>
          {checkError ? <p role="alert" className="text-sm font-semibold text-red-700">{checkError}</p> : null}
          <button className="btn-primary max-sm:w-full" type="submit" disabled={!checkMember || checking} aria-busy={checking}>
            {checking ? 'Checking in…' : 'Confirm check-in'}
          </button>
        </form>
      ) : null}
    </>
  )
}

export function AdminTransactions() {
  const [rows, setRows] = useState<Transaction[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    void api.transactions().then((t) => {
      setRows(t)
      setLoading(false)
    })
  }, [])

  return (
    <AppShell role="admin">
      <AppHeader title="Transactions" subtitle={isDemoMode ? 'All revenue' : 'Recorded charges'} right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4">
        {loading ? (
          <AdminListLoading label="Loading transactions…" count={6} />
        ) : (
          <section className="enter-rise card max-w-[860px] px-4 py-1">
            {rows.map((t) => {
              const fees = t.type === 'booking'
                ? bookingFeeBreakdown({
                  amount: t.amount,
                  court_amount: t.court_amount,
                  addons_amount: t.addons_amount,
                  service_fee: t.service_fee,
                  addons: t.addon_items,
                })
                : null
              const showBreakdown = fees != null && (fees.addons.length > 0 || fees.serviceFee > 0)
              return (
              // The detail line runs under the amount, so a phone row stays two lines.
              <div key={t.id} className="list-row min-h-16 flex-wrap content-center items-baseline! gap-y-0!">
                <p className="min-w-0 flex-1 text-subtitle font-semibold text-ink wrap-anywhere">{t.description}</p>
                <p className="shrink-0 text-subtitle font-bold tabular-nums whitespace-nowrap">{peso(t.amount)}</p>
                <p className="basis-full text-body text-muted wrap-anywhere">
                  {t.member?.full_name ?? 'Walk-in / club'} · {fmtDate(t.created_at)}
                  {t.verification_status === 'verified' ? ' · Verified' : !isDemoMode || t.verification_status === 'unverified' ? ' · Recorded' : ''}
                </p>
                {showBreakdown ? (
                  <dl className="mt-1.5 basis-full max-w-[360px] space-y-0.5 text-caption text-muted">
                    <div className="flex justify-between gap-3">
                      <dt>Court booking fee</dt>
                      <dd className="tabular-nums text-ink">{peso(fees.courtFee)}</dd>
                    </div>
                    {fees.addons.map((item, idx) => (
                      <div key={item.id ?? `${item.addon_id ?? item.name}-${idx}`} className="flex justify-between gap-3">
                        <dt>{formatBookingAddonLabel(item)}</dt>
                        <dd className="tabular-nums text-ink">{peso(item.line_total)}</dd>
                      </div>
                    ))}
                    {fees.serviceFee > 0 ? (
                      <div className="flex justify-between gap-3">
                        <dt>Platform fee</dt>
                        <dd className="tabular-nums text-ink">{peso(fees.serviceFee)}</dd>
                      </div>
                    ) : null}
                  </dl>
                ) : null}
              </div>
              )
            })}
          </section>
        )}
      </main>
      </AppShell>
  )
}

export function AdminUsers() {
  const [users, setUsers] = useState<Profile[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    void api.users().then((u) => {
      setUsers(u)
      setLoading(false)
    })
  }, [])

  return (
    <AppShell role="admin">
      <AppHeader
        title="Users"
        subtitle="Staff & accounts"
        left={<BackButton />}
      />
      <main className="safe-bottom px-4 pt-4">
        {loading ? (
          <AdminListLoading label="Loading users…" count={5} pill />
        ) : (
          <section className="enter-rise card max-w-[860px] px-4 py-1">
            {users.map((u) => (
              <div key={u.id} className="list-row min-h-16">
                <div className="flex-1 min-w-0">
                  <p className="text-subtitle font-semibold text-ink wrap-anywhere">{u.full_name}</p>
                  <p className="text-body text-muted wrap-anywhere">{u.email}</p>
                </div>
                <span className="pill pill-brand">{u.role.charAt(0).toUpperCase() + u.role.slice(1)}</span>
              </div>
            ))}
          </section>
        )}
      </main>
      </AppShell>
  )
}
