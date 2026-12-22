import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  BarChart3,
  Building2,
  CalendarDays,
  ChevronRight,
  Clock3,
  Coins,
  Home,
  Landmark,
  ReceiptText,
  RefreshCw,
  Shuffle,
  Store,
  Tv,
  Trophy,
  UserCog,
  Users,
  WalletCards,
} from 'lucide-react'
import { AppHeader, AppShell, CoachToolsLink, SignOutButton } from '../components/Shell'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import {
  AttentionList,
  FactList,
  FigureGrid,
  FigureGridLoading,
  Section,
  SortableTable,
  StatCard,
  UpdatedStamp,
} from '../components/dashboard'
import { useAuth } from '../context/AuthContext'
import { api, type ClubFeeSummary } from '../lib/api'
import { addDays, bookingStatusLabel, phDay, rangeInstants, sum, type ClubAnalytics } from '../lib/analytics'
import { stagger } from '../lib/motion'
import { paymentDeadline } from '../lib/paymentDeadline'
import { platformFeeApi } from '../lib/platformFeeApi'
import { isDemoMode } from '../lib/supabase'
import type { Booking, Court, DashboardStats, PlatformFeeBill, PlatformFeeWeek, Transaction } from '../types'
import { appHour, feeDueLabel, feeWeekLabel, fmtDateTime, fmtTime, peso } from '../types'

/** Figures refresh on their own this often while the page is open. */
const REFRESH_MS = 60_000

/** Runs an optional read; a failure only hides its part of the page. */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch {
    return null
  }
}

interface HomeData {
  stats: DashboardStats
  transactions: Transaction[]
  analytics: ClubAnalytics | null
  toConfirm: Booking[] | null
  today: Booking[] | null
  courts: Court[] | null
  fees: ClubFeeSummary | null
  currentFeeWeek: PlatformFeeWeek | null
  feeBills: PlatformFeeBill[] | null
}

function greeting(now: Date) {
  const hour = appHour(now.toISOString())
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
}

function todayLabel(now: Date) {
  return now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'Asia/Manila' })
}

const HELD: Booking['status'][] = ['confirmed', 'completed', 'no_show']

/** Shaped like the dashboard: greeting, today's figures, then the attention and bookings cards. */
function AdminHomeLoading() {
  return (
    <LoadingShapes label="Loading admin home…">
      <div className="space-y-4" aria-hidden>
        <div>
          <SkeletonLine size="title" className="w-48" />
          <SkeletonLine size="caption" className="w-64" />
        </div>
        <FigureGridLoading cards={[true, false, false, true]} />
        <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
          <div className="space-y-4">
            <SkeletonBlock className="h-28 w-full rounded-[12px]!" />
            <SkeletonBlock className="h-[104px] w-full rounded-[12px]!" />
          </div>
          <SkeletonBlock className="h-40 w-full rounded-[12px]!" />
        </div>
      </div>
    </LoadingShapes>
  )
}

export function AdminHome() {
  const { user, activeClub } = useAuth()
  const [data, setData] = useState<HomeData | null>(null)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const [stale, setStale] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    const now = new Date()
    const today = rangeInstants({ from: phDay(now), to: phDay(now), days: 1 })
    try {
      const [stats, transactions, analytics, toConfirm, todayBookings, courts, fees, currentFeeWeek, feeBills] = await Promise.all([
        api.stats(),
        api.transactions(),
        optional(() => api.clubAnalytics(30)),
        optional(() => api.paymentsToConfirm()),
        optional(() => api.bookingsBetween(today.from, today.to)),
        optional(() => api.listCourts()),
        optional(() => api.myClubFeeSummary(now)),
        optional(() => platformFeeApi.currentWeek()),
        optional(() => platformFeeApi.bills()),
      ])
      setData({ stats, transactions, analytics, toConfirm, today: todayBookings, courts, fees, currentFeeWeek, feeBills })
      setUpdatedAt(new Date())
      setStale(false)
    } catch {
      // Keep the last figures on screen and say they are not current.
      setStale(true)
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [load])

  return (
    <AppShell role="admin">
      <AppHeader
        title="Admin home"
        subtitle={user?.full_name}
        right={
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setRefreshing(true)
                void load()
              }}
              disabled={refreshing}
              aria-busy={refreshing}
              aria-label="Refresh figures"
            >
              <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} aria-hidden />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <SignOutButton />
          </div>
        }
      />
      <main className="safe-bottom space-y-4 px-4 pt-4">
        {!data ? (
          stale ? (
            <p role="alert" className="rounded-2xl bg-red-50 p-4 text-base font-semibold text-red-800">
              We could not load the dashboard. Check your connection and press Refresh.
            </p>
          ) : (
            <AdminHomeLoading />
          )
        ) : (
          <Dashboard data={data} clubName={activeClub?.name ?? null} updatedAt={updatedAt} stale={stale} />
        )}
        <CoachToolsLink />
      </main>
    </AppShell>
  )
}

function Dashboard({ data, clubName, updatedAt, stale }: { data: HomeData; clubName: string | null; updatedAt: Date | null; stale: boolean }) {
  const { stats, analytics, toConfirm, courts } = data
  const now = new Date()
  const todayKey = phDay(now)
  const yesterday = analytics?.by_day.find((day) => day.day === addDays(todayKey, -1)) ?? null
  const todayBookings = (data.today ?? []).filter((booking) => phDay(booking.start_at) === todayKey)
  const held = todayBookings.filter((booking) => HELD.includes(booking.status))
  const waiting = todayBookings.filter((booking) => booking.status === 'pending_payment')
  const upcoming = todayBookings
    .filter((booking) => booking.status !== 'cancelled' && new Date(booking.end_at) > now)
    .sort((a, b) => a.start_at.localeCompare(b.start_at))
    .slice(0, 5)
  const overdue = (toConfirm ?? []).filter((booking) => {
    const deadline = paymentDeadline(booking)
    return deadline != null && deadline <= now.getTime()
  })
  const outOfService = (courts ?? []).filter((court) => court.status === 'maintenance')
  const chargesLabel = isDemoMode ? 'Revenue today' : 'Recorded charges today'
  const last7 = analytics ? analytics.by_day.slice(-7) : []

  const attention = [
    toConfirm === null
      ? { key: 'payments', tone: 'warn' as const, title: 'Payments to check could not load', detail: 'Press Refresh to try again' }
      : null,
    toConfirm && toConfirm.length > 0
      ? {
          key: 'payments',
          tone: overdue.length > 0 ? ('danger' as const) : ('warn' as const),
          title: toConfirm.length === 1 ? '1 online payment to check' : `${toConfirm.length} online payments to check`,
          detail: overdue.length > 0 ? `${overdue.length} waiting longer than they should` : 'Players are waiting for your answer',
          count: toConfirm.length,
          to: '/admin/bookings',
        }
      : null,
    analytics && analytics.members.ending_soon > 0
      ? {
          key: 'memberships',
          tone: 'brand' as const,
          title: analytics.members.ending_soon === 1 ? '1 membership ends this week' : `${analytics.members.ending_soon} memberships end this week`,
          detail: 'A reminder now helps them renew on time',
          count: analytics.members.ending_soon,
          to: '/admin/members',
        }
      : null,
    outOfService.length > 0
      ? {
          key: 'courts',
          tone: 'warn' as const,
          title: outOfService.length === 1 ? `${outOfService[0].name} is out of service` : `${outOfService.length} courts are out of service`,
          detail: 'Players cannot book them until you put them back',
          count: outOfService.length,
          to: '/admin/venues',
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null)

  return (
    <>
      <section className="enter-rise flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-title font-semibold text-ink">
            {greeting(now)}
            {clubName ? `, ${clubName}` : ''}
          </p>
          <p className="text-body text-muted">{todayLabel(now)}</p>
        </div>
        <UpdatedStamp at={updatedAt} stale={stale} />
      </section>

      <FigureGrid label="Today" className="enter-rise">
        <StatCard
          label={chargesLabel}
          wide
          value={peso(stats.revenue_today)}
          icon={Coins}
          tone="ok"
          details={
            analytics
              ? [
                  ...(yesterday ? [{ label: 'Yesterday', value: peso(yesterday.charges) }] : []),
                  { label: 'Last 7 days', value: peso(sum(last7.map((day) => day.charges))) },
                ]
              : undefined
          }
        />
        <StatCard
          label="Bookings today"
          value={data.today ? String(held.length) : '—'}
          icon={CalendarDays}
          details={[
            { label: 'Court hours booked', value: data.today ? sum(held.map((booking) => booking.hours)) : '—' },
            { label: 'Waiting for payment', value: data.today ? waiting.length : '—' },
            { label: 'Playing now', value: stats.active_now },
          ]}
        />
        <StatCard
          label="Payments to check"
          value={toConfirm ? String(toConfirm.length) : '—'}
          icon={WalletCards}
          tone={overdue.length > 0 ? 'danger' : 'warn'}
          details={[{ label: 'Overdue', value: toConfirm ? overdue.length : '—', strong: overdue.length > 0 }]}
          sub="Open the bookings desk"
          to="/admin/bookings"
        />
        <StatCard
          label="Members"
          wide
          value={String(stats.members)}
          icon={Users}
          tone="ink"
          details={
            analytics
              ? [
                  { label: 'Active memberships', value: analytics.members.active_members },
                  { label: 'Ending within 7 days', value: analytics.members.ending_soon },
                  { label: 'Players without one', value: analytics.members.players },
                ]
              : undefined
          }
        />
      </FigureGrid>

      <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
        <div className="min-w-0 space-y-4">
          <Section title="Needs attention" icon={Clock3} id="needs-attention">
            <AttentionList items={attention} empty="Nothing needs you right now." />
          </Section>
          <LinkTiles label="Manage your club" links={manageLinks} className="grid grid-cols-2 gap-2" />
        </div>

        <Section
          title="Next bookings today"
          icon={CalendarDays}
          id="next-bookings"
          actions={
            <Link to="/admin/board" className="control-feedback inline-flex min-h-12 items-center px-2 text-body font-semibold text-brand-700">
              Schedule
            </Link>
          }
        >
          {!data.today ? (
            <p className="text-body text-muted">Bookings could not load. Press Refresh to try again.</p>
          ) : upcoming.length === 0 ? (
            <p className="text-body text-muted">No more bookings today.</p>
          ) : (
            <ul className="-my-2 divide-y divide-line">
              {upcoming.map((booking) => (
                <li key={booking.id} className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0">
                    <p className="text-body font-semibold text-ink tabular-nums">
                      {fmtTime(booking.start_at)} – {fmtTime(booking.end_at)}
                    </p>
                    <p className="text-body text-muted wrap-anywhere">
                      {booking.court?.name ?? 'Court'} · {booking.hours === 1 ? '1 hour' : `${booking.hours} hours`}
                    </p>
                  </div>
                  <span className={`pill ${booking.status === 'pending_payment' ? 'pill-warn' : 'pill-ok'}`}>
                    {bookingStatusLabel[booking.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {data.fees || data.currentFeeWeek || data.feeBills ? <PlatformFees fees={data.fees} currentWeek={data.currentFeeWeek} bills={data.feeBills} /> : null}

      {analytics ? <LastThirtyDays analytics={analytics} /> : null}

      <Section
        title="Latest transactions"
        icon={ReceiptText}
        id="latest-transactions"
        actions={
          <Link to="/admin/transactions" className="control-feedback inline-flex min-h-12 min-w-12 items-center justify-center px-2 text-body font-semibold text-brand-700">
            All
          </Link>
        }
      >
        <SortableTable
          caption="Latest transactions"
          rows={data.transactions.slice(0, 5)}
          rowKey={(tx) => tx.id}
          initialSort={{ key: 'time', dir: 'desc' }}
          empty={<p className="text-body text-muted">No transactions yet.</p>}
          columns={[
            { key: 'time', header: 'When', render: (tx) => fmtDateTime(tx.created_at), sortValue: (tx) => tx.created_at },
            { key: 'what', header: 'What', render: (tx) => <span className="font-semibold text-ink">{tx.description}</span>, sortValue: (tx) => tx.description },
            {
              key: 'amount',
              header: 'Amount',
              align: 'right',
              render: (tx) => (
                <span className="font-semibold tabular-nums">
                  {peso(tx.amount)}
                  {!isDemoMode || tx.verification_status === 'unverified' ? ' recorded' : ''}
                </span>
              ),
              sortValue: (tx) => tx.amount,
            },
          ]}
        />
      </Section>

      <LinkTiles label="Go to" links={quickLinks} className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4" />
    </>
  )
}

function billStatusBadge(bill: PlatformFeeBill): { label: string; className: string } {
  if (bill.status === 'unpaid') {
    if (bill.is_overdue) return { label: 'Overdue', className: 'bg-red-100 text-red-900' }
    if (bill.is_closed) return { label: 'Closed', className: 'pill-muted' }
    return { label: 'Due', className: 'pill-warn' }
  }
  if (bill.status === 'payment_sent') return { label: 'Awaiting verification', className: 'pill-brand' }
  if (bill.status === 'paid') return { label: 'Paid', className: 'pill-ok' }
  return { label: 'Closed, nothing owed', className: 'pill-muted' }
}

/**
 * Expanded platform fee summary on Admin home: this week's running total, last week's bill
 * and status, the Saturday due date, and a direct Pay link to /admin/platform-fee.
 */
function PlatformFees({
  fees,
  currentWeek,
  bills,
}: {
  fees: ClubFeeSummary | null
  currentWeek: PlatformFeeWeek | null
  bills: PlatformFeeBill[] | null
}) {
  const latestBill = bills && bills.length > 0 ? bills[0] : null
  const unpaidBills = bills ? bills.filter((bill) => bill.status === 'unpaid' && !bill.is_closed) : []
  const hasUnpaid = unpaidBills.length > 0
  const earlierUnpaidCount =
    latestBill && latestBill.status === 'unpaid' && !latestBill.is_closed
      ? Math.max(0, unpaidBills.length - 1)
      : unpaidBills.length
  const badge = latestBill ? billStatusBadge(latestBill) : null

  return (
    <section aria-labelledby="platform-fees" className="card enter-rise px-[14px] py-[12px] sm:px-[18px]" style={stagger(2)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-[10px]">
          <span className="grid size-[32px] shrink-0 place-items-center rounded-lg bg-slate-100 text-ink" aria-hidden>
            <Landmark size={18} />
          </span>
          <div className="min-w-0">
            <h2 id="platform-fees" className="text-subtitle font-bold text-ink">
              Platform fee
            </h2>
            <p className="text-status text-muted">Online bookings · billed weekly, due every Saturday</p>
          </div>
        </div>
        <Link to="/admin/platform-fee" className={hasUnpaid ? 'btn-primary' : 'btn-secondary'}>
          Pay
        </Link>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="min-w-0 rounded-[12px] border border-line bg-slate-50/70 p-3">
          <p className="text-body font-semibold text-slate-600">This week so far</p>
          {currentWeek ? (
            <>
              <p className="figure-value mt-1">{peso(currentWeek.amount)}</p>
              <p className="mt-1 text-body text-muted">
                {currentWeek.booking_count} online {currentWeek.booking_count === 1 ? 'booking' : 'bookings'} ·{' '}
                {feeWeekLabel(currentWeek.week_start, currentWeek.week_end)}
              </p>
              <p className="mt-0.5 text-body text-muted">Billed after Sunday · due {feeDueLabel(currentWeek.due_on)}</p>
            </>
          ) : fees ? (
            <>
              <p className="figure-value mt-1">{peso(fees.total)}</p>
              <p className="mt-1 text-body text-muted">Recorded on bookings since you joined</p>
            </>
          ) : (
            <p className="mt-1 text-body text-muted">This week’s fees could not load right now.</p>
          )}
        </div>

        <div className="min-w-0 rounded-[12px] border border-line bg-slate-50/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-body font-semibold text-slate-600">Last week’s bill</p>
            {bills && bills.length === 0 ? (
              <span className="pill pill-muted">No bill yet</span>
            ) : badge ? (
              <span className={`pill ${badge.className}`}>{badge.label}</span>
            ) : null}
          </div>
          {bills === null ? (
            <p className="mt-1 text-body text-muted">Weekly bill details could not load right now. Open Pay to view your bills.</p>
          ) : !latestBill ? (
            <>
              <p className="mt-1 text-subtitle font-semibold text-ink">No bill yet</p>
              <p className="mt-0.5 text-body text-muted">
                Your first weekly bill appears after a week with online bookings ends. Bills are due every Saturday.
              </p>
            </>
          ) : (
            <>
              <p className="mt-1 text-heading-2 font-bold tabular-nums text-ink">{peso(latestBill.amount)}</p>
              <p className="mt-0.5 text-body text-muted">
                {feeWeekLabel(latestBill.week_start, latestBill.week_end)} · {latestBill.booking_count} online{' '}
                {latestBill.booking_count === 1 ? 'booking' : 'bookings'}
              </p>
              <p className="mt-1 text-body font-medium text-ink">Due {feeDueLabel(latestBill.due_on)}</p>
              {latestBill.status === 'payment_sent' && latestBill.payment_reference ? (
                <p className="mt-0.5 text-body wrap-anywhere text-muted">Ref {latestBill.payment_reference} sent</p>
              ) : null}
              {latestBill.payment_status === 'rejected' && latestBill.status === 'unpaid' ? (
                <p className="mt-0.5 text-body font-semibold text-red-800">
                  Not approved{latestBill.payment_decision_reason ? `: ${latestBill.payment_decision_reason}` : ''}
                </p>
              ) : null}
              {earlierUnpaidCount > 0 ? (
                <p className="mt-1 text-body font-semibold text-amber-800">
                  Plus {earlierUnpaidCount} earlier unpaid {earlierUnpaidCount === 1 ? 'week' : 'weeks'}
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>

      {fees ? (
        <div className="mt-3 border-t border-line pt-1">
          <FactList
            facts={[
              { label: 'This month', value: peso(fees.thisMonth) },
              { label: 'Total recorded', value: peso(fees.total) },
              {
                label: 'Fee per online booking',
                value: fees.bookingFee === null ? '—' : fees.bookingFee > 0 ? peso(fees.bookingFee) : 'None yet',
              },
            ]}
          />
        </div>
      ) : null}
    </section>
  )
}

/** The Oefy-style strip: four figures for the last 30 days, each against the 30 before. */
function LastThirtyDays({ analytics }: { analytics: ClubAnalytics }) {
  const { current, previous, by_day } = analytics
  return (
    <section aria-labelledby="last-30" className="enter-rise space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="last-30" className="text-subtitle font-bold text-ink">
          Last 30 days
        </h2>
        <Link to="/admin/analytics" className="control-feedback inline-flex min-h-12 items-center gap-1 px-2 text-body font-semibold text-brand-700">
          See analytics <ChevronRight size={18} aria-hidden />
        </Link>
      </div>
      <FigureGrid label="Last 30 days figures">
        <StatCard
          label={isDemoMode ? 'Revenue' : 'Recorded charges'}
          wide
          value={peso(current.charges)}
          icon={Coins}
          tone="ok"
          current={current.charges}
          previous={previous.charges}
          series={by_day.map((day) => day.charges)}
          to="/admin/analytics"
        />
        <StatCard
          label="Court hours booked"
          value={String(current.hours)}
          icon={CalendarDays}
          current={current.hours}
          previous={previous.hours}
          series={by_day.map((day) => day.hours)}
          to="/admin/analytics"
        />
        <StatCard
          label="Bookings"
          value={String(current.bookings)}
          icon={BarChart3}
          current={current.bookings}
          previous={previous.bookings}
          series={by_day.map((day) => day.bookings)}
          to="/admin/analytics"
        />
        <StatCard
          label="New members and players"
          wide
          value={String(current.new_members + current.new_players)}
          icon={Users}
          tone="ink"
          current={current.new_members + current.new_players}
          previous={previous.new_members + previous.new_players}
          series={by_day.map((day) => day.new_members)}
          to="/admin/analytics"
        />
      </FigureGrid>
    </section>
  )
}

type LinkTile = { to: string; label: string; icon: typeof Home }

/** The screens an admin sets the club up on; the menus leave these out, so they sit near the top. */
const manageLinks: LinkTile[] = [
  { to: '/admin/members', label: 'Members', icon: Users },
  { to: '/admin/users', label: 'Users', icon: UserCog },
  { to: '/admin/profile', label: 'Business profile', icon: Store },
  { to: '/admin/venues', label: 'Venues & courts', icon: Building2 },
]

const quickLinks: LinkTile[] = [
  { to: '/admin/ops', label: 'Floor ops', icon: Home },
  { to: '/admin/bookings', label: 'Bookings', icon: CalendarDays },
  { to: '/admin/board', label: 'Schedule board', icon: Tv },
  { to: '/admin/open', label: 'Open play', icon: Users },
  { to: '/admin/leaderboard', label: 'Leaderboard & scorers', icon: Trophy },
  { to: '/admin/tournaments', label: 'Tournaments', icon: Shuffle },
  { to: '/admin/analytics', label: 'Analytics', icon: BarChart3 },
  { to: '/admin/platform-fee', label: 'Platform fee', icon: Landmark },
]

function LinkTiles({ label, links, className }: { label: string; links: LinkTile[]; className: string }) {
  return (
    <nav aria-label={label} className="enter-rise">
      <h2 className="mb-2 text-subtitle font-bold text-ink">{label}</h2>
      <ul className={className}>
        {links.map(({ to, label: name, icon: Icon }) => (
          <li key={to}>
            <Link to={to} className="card control-feedback flex h-full min-h-12 items-center gap-[10px] px-3 py-1.5 text-body font-semibold text-ink">
              <Icon size={18} className="shrink-0 text-brand-700" aria-hidden />
              <span className="min-w-0 wrap-anywhere">{name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
