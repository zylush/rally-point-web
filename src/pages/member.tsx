import { useCallback, useEffect, useReducer, useState, type ReactNode } from 'react'
import {
  AppHeader,
  AppShell,
  EmptyState,
  SignOutButton,
} from '../components/Shell'
import {
  LoadingShapes,
  SkeletonCard,
  SkeletonRows,
} from '../components/Skeleton'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { isDemoMode } from '../lib/supabase'
import type { Notification } from '../types'
import { bookingFeeBreakdown, fmtDate, formatBookingAddonLabel, peso } from '../types'

// The member's own page (profile, clubs, memberships) is MemberAccount; these are its sub-pages.

// Key the list by player so a change of account clears rows and pending actions immediately.
function MemberList<T>({ name, load, children }: {
  name: 'transactions' | 'notifications'
  load: () => Promise<T[]>
  children: (rows: T[], refresh: () => void) => ReactNode
}) {
  const [rows, setRows] = useState<T[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [revision, refresh] = useReducer((value: number) => value + 1, 0)

  useEffect(() => {
    let active = true
    setStatus('loading')
    void load().then((result) => {
      if (!active) return
      setRows(result)
      setStatus('ready')
    }).catch(() => {
      if (active) setStatus('error')
    })
    return () => { active = false }
  }, [load, revision])

  if (status === 'loading' && !rows.length) {
    return (
      <LoadingShapes label={`Loading your ${name}…`}>
        <div aria-hidden className="max-w-[760px]">
          <SkeletonCard>
            <SkeletonRows count={4} />
          </SkeletonCard>
        </div>
      </LoadingShapes>
    )
  }

  return (
    <>
      {status === 'loading' && <p role="status" className="sr-only">Updating your {name}…</p>}
      {status === 'error' && (
        <section role="alert" className="notice notice-error space-y-3">
          <p>{rows.length
            ? `Could not update your ${name}. They may be out of date.`
            : `Could not load your ${name}.`}</p>
          <button type="button" className="btn-secondary" onClick={refresh}>Try again</button>
        </section>
      )}
      {status === 'ready' && !rows.length && <EmptyState title={`No ${name} yet.`} />}
      {rows.length > 0 && children(rows, refresh)}
    </>
  )
}

export function MemberTransactions() {
  const { user } = useAuth()
  const load = useCallback(async () => user?.id ? api.transactions(user.id, 'member') : [], [user])

  return (
    <AppShell role="member">
      <AppHeader
        title="Transactions"
        subtitle={isDemoMode ? 'Your payments' : 'Recorded charges'}
        right={<SignOutButton />}
      />
      <main className="safe-bottom px-4 pt-4 space-y-2">
        <MemberList key={user?.id} name="transactions" load={load}>
          {(rows) => (
            <section className="enter-rise card max-w-[760px] px-4">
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
                <div key={t.id} className="list-row">
                  <div className="flex-1 min-w-0">
                    <p className="text-subtitle font-semibold wrap-anywhere">{t.description}</p>
                    <p className="flex flex-wrap gap-x-3 text-body text-muted">
                      <span className="first-letter:uppercase">{t.type.replace('_', ' ')}</span>
                      <span>{!isDemoMode || t.verification_status === 'unverified' ? 'Recorded ' : ''}{fmtDate(t.created_at)}</span>
                    </p>
                    {showBreakdown ? (
                      <dl className="mt-1.5 max-w-[340px] space-y-0.5 text-caption text-muted">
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
                  <p className="shrink-0 text-subtitle font-semibold tabular-nums">{peso(t.amount)}</p>
                </div>
                )
              })}
            </section>
          )}
        </MemberList>
      </main>
    </AppShell>
  )
}

export function MemberNotifications() {
  const { user } = useAuth()
  const userId = user?.id
  const load = useCallback(async () => userId ? api.notifications(userId) : [], [userId])

  return (
    <AppShell role="member">
      <AppHeader title="Notifications" right={<SignOutButton />} />
      <main className="safe-bottom px-4 pt-4 space-y-2">
        <MemberList key={userId} name="notifications" load={load}>
          {(rows, refresh) => (
            <ul className="enter-rise card max-w-[760px] divide-y divide-line">
              {rows.map((n) => <NotificationRow key={n.id} notice={n} refresh={refresh} />)}
            </ul>
          )}
        </MemberList>
      </main>
    </AppShell>
  )
}

function NotificationRow({ notice, refresh }: { notice: Notification; refresh: () => void }) {
  const [mark, setMark] = useState<'idle' | 'pending' | 'read' | 'error'>('idle')
  const read = notice.read || mark === 'read'
  const pending = mark === 'pending'

  async function markRead() {
    if (read || pending) return
    setMark('pending')
    try {
      await api.markNotifRead(notice.id)
    } catch {
      setMark('error')
      return
    }
    setMark('read')
    refresh()
  }

  return (
    <li>
      <button
        type="button"
        className="control-feedback block w-full rounded-[12px] px-4 py-3 text-left focus-visible:-outline-offset-[3px]!"
        aria-busy={pending}
        onClick={markRead}
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-subtitle font-semibold">{notice.title}</span>
          {!read ? <span className="pill pill-brand">New</span> : null}
        </span>
        <span className="block text-subtitle font-normal text-ink">{notice.body}</span>
        <span className="block text-body font-normal text-muted">{fmtDate(notice.created_at)}</span>
      </button>
      {mark === 'error' && !read && (
        <p role="alert" className="notice notice-error mx-4 mb-3">Could not mark this notification as read. Tap it to try again.</p>
      )}
    </li>
  )
}
