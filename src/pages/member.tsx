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
import { stagger } from '../lib/motion'
import { isDemoMode } from '../lib/supabase'
import type { Notification } from '../types'
import { fmtDate, peso } from '../types'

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
        <div aria-hidden>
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
            <section className="enter-rise card p-4">
              {rows.map((t) => (
                <div key={t.id} className="list-row">
                  <div className="flex-1 min-w-0">
                    <p className="text-body font-semibold">{t.description}</p>
                    <p className="text-xs text-slate-400 capitalize">
                      {t.type.replace('_', ' ')} · {fmtDate(t.created_at)}
                    </p>
                  </div>
                  <p className="text-body font-bold">{peso(t.amount)}{!isDemoMode || t.verification_status === 'unverified' ? ' recorded' : ''}</p>
                </div>
              ))}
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
          {(rows, refresh) => rows.map((n, index) => (
            <NotificationRow key={n.id} notice={n} index={index} refresh={refresh} />
          ))}
        </MemberList>
      </main>
    </AppShell>
  )
}

function NotificationRow({ notice, index, refresh }: { notice: Notification; index: number; refresh: () => void }) {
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
    <>
      <button
        type="button"
        className={`enter-rise control-feedback card p-4 w-full text-left ${read ? 'opacity-70' : 'ring-1 ring-brand-200'}`}
        style={stagger(index)}
        aria-busy={pending}
        onClick={markRead}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-body font-bold">{notice.title}</p>
          {!read ? <span className="pill pill-brand">New</span> : null}
        </div>
        <p className="text-body font-normal text-slate-600 mt-1">
          {notice.body}
        </p>
        <p className="text-xs text-slate-400 mt-2">
          {fmtDate(notice.created_at)}
        </p>
      </button>
      {mark === 'error' && !read && (
        <p role="alert" className="notice notice-error">Could not mark this notification as read. Tap it to try again.</p>
      )}
    </>
  )
}
