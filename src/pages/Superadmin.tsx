import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { SuperadminBookings } from './SuperadminBookings'
import { SuperadminLeaderboard } from './SuperadminLeaderboard'
import { SuperadminOpenPlay } from './SuperadminOpenPlay'
import { SuperadminTournaments } from './SuperadminTournaments'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  Building2,
  ChevronDown,
  Clock3,
  Coins,
  History,
  LifeBuoy,
  Mail,
  Phone,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  Star,
  TrendingUp,
  TriangleAlert,
  X,
} from 'lucide-react'
import { AppHeader, AppShell, ClubBadge, LoadingBlock, SignOutButton } from '../components/Shell'
import { PickPhotos } from './AdminPhotos'
import { LoadingShapes, SkeletonBlock, SkeletonLine } from '../components/Skeleton'
import { AttentionList, FigureGrid, FigureGridLoading, Section, SortableTable, StatCard, UpdatedStamp } from '../components/dashboard'
import { PlatformAnalyticsView } from './SuperadminAnalytics'
import { SuperadminFeeBills } from './SuperadminFeeBills'
import type { PlatformAnalytics } from '../lib/analytics'
import { api, summarizePlatform } from '../lib/api'
import { DEFAULT_CLUB_SLUG, MAX_FEATURED_CLUBS } from '../lib/tenant'
import { callDayLabel, ownerCallTimeLabel } from '../lib/ownerRequests'
import type {
  ClubOwnerInvite,
  ClubVisibility,
  ClubVisibilityAction,
  ClubStatus,
  OwnerCallRequest,
  OwnerCallStatus,
  PlatformAction,
  PlatformClub,
  PlatformClubAdmin,
  PlatformCommission,
  ProvisionClubInput,
  SupportSession,
  SupportSnapshot,
} from '../types'
import { DEFAULT_BOOKING_FEE, fmtDate, fmtDateTime, fmtTime, peso } from '../types'

export type SuperadminSection =
  | 'overview'
  | 'analytics'
  | 'clubs'
  | 'ledger'
  | 'fees'
  | 'bookings'
  | 'open'
  | 'tournaments'
  | 'leaderboard'
  | 'requests'

type Notice = { tone: 'ok' | 'error'; text: string } | null

const statusLabel: Record<ClubStatus, string> = {
  provisioning: 'In setup',
  active: 'Active',
  suspended: 'Suspended',
}

const statusStyle: Record<ClubStatus, string> = {
  provisioning: 'pill-warn',
  active: 'pill-ok',
  suspended: 'pill-muted',
}

const sectionTitle: Record<SuperadminSection, string> = {
  overview: 'Platform overview',
  analytics: 'Platform analytics',
  clubs: 'Clubs',
  ledger: 'Fee ledger',
  fees: 'Fee bills',
  bookings: 'Club bookings',
  open: 'Club open play',
  tournaments: 'Club tournaments',
  leaderboard: 'Club leaderboard',
  requests: 'Owner requests',
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function joinLink(slug: string) {
  return `#/join/${slug}`
}

/**
 * The platform superadmin portal. Every action goes through audited platform
 * functions; this page never reads a club's member or booking records.
 */
export function SuperadminPage({ section = 'overview' }: { section?: SuperadminSection }) {
  const [clubs, setClubs] = useState<PlatformClub[]>([])
  const [ledger, setLedger] = useState<PlatformCommission[]>([])
  const [actions, setActions] = useState<PlatformAction[]>([])
  const [supportSessions, setSupportSessions] = useState<SupportSession[]>([])
  // Featured club ids in order. Null when they could not load; the rest of the portal still works.
  const [featured, setFeatured] = useState<string[] | null>(null)
  const [ledgerClub, setLedgerClub] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  const [setupDraft, setSetupDraft] = useState<SetupDraft | null>(null)
  // The link name of the last club set up here, so the clubs list can open it.
  const [createdSlug, setCreatedSlug] = useState<string | null>(null)
  // Null when the requests could not load; the rest of the portal still works.
  const [requests, setRequests] = useState<OwnerCallRequest[] | null>([])
  // The last 30 days against the 30 before, for the overview cards. Null hides the trends.
  const [recent, setRecent] = useState<PlatformAnalytics | null>(null)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  // Changing it reloads the analytics and fee bill figures too.
  const [refreshKey, setRefreshKey] = useState(0)

  const load = useCallback(async () => {
    try {
      const [clubRows, ledgerRows, actionRows, sessionRows, requestRows, recentFigures, logoLinks, featuredIds] = await Promise.all([
        api.platformClubs(),
        api.platformLedger(ledgerClub || null, 200),
        api.platformRecentActions(20),
        api.mySupportSessions(),
        api.platformOwnerCallRequests().catch(() => null),
        section === 'overview' ? Promise.resolve().then(() => api.platformAnalytics(30)).catch(() => null) : Promise.resolve(null),
        // Logos are extra: the club list still shows, with initials, if they cannot load.
        Promise.resolve().then(() => api.clubLogoLinks()).catch(() => ({} as Record<string, string>)),
        Promise.resolve().then(() => api.platformFeaturedClubs()).catch(() => null),
      ])
      setClubs(clubRows.map((club) => ({ ...club, logo_url: logoLinks[club.slug] ?? null })))
      setFeatured(featuredIds)
      setLedger(ledgerRows)
      setActions(actionRows)
      setSupportSessions(sessionRows)
      setRequests(requestRows)
      setRecent(recentFigures)
      setUpdatedAt(new Date())
    } catch (error) {
      setNotice({ tone: 'error', text: errorText(error, 'Could not load platform information.') })
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [ledgerClub, section])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * Runs one platform action, then reloads so every figure reflects it.
   * Resolves to null when it worked, or to the error text. Dialogs pass
   * `inline` and show the error themselves, because they cover the page notice.
   */
  async function run<T>(action: () => Promise<T>, success: string | ((result: T) => string), { inline = false } = {}) {
    setNotice(null)
    try {
      const result = await action()
      setNotice({ tone: 'ok', text: typeof success === 'function' ? success(result) : success })
      await load()
      return null
    } catch (error) {
      const text = errorText(error, 'That did not work. Please try again.')
      if (!inline) setNotice({ tone: 'error', text })
      return text
    }
  }

  return (
    <AppShell role="superadmin">
      <AppHeader
        title={sectionTitle[section]}
        subtitle="bRineLy platform"
        right={
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-compact min-w-12"
              onClick={() => {
                setRefreshing(true)
                setRefreshKey((key) => key + 1)
                void load()
              }}
              disabled={refreshing}
              aria-busy={refreshing}
            >
              <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} aria-hidden />
              {/* An icon beside the log-out icon on a phone, so the page title keeps its line. */}
              <span className="max-sm:sr-only">Refresh</span>
            </button>
            <SignOutButton />
          </div>
        }
      />

      <main className="safe-bottom app-content-rail space-y-4 px-4 pt-4">
        {section === 'overview' ? (
          <div className="flex flex-wrap gap-2 md:hidden!">
            <Link to="/superadmin/bookings" className="btn-secondary">Bookings</Link>
            <Link to="/superadmin/open" className="btn-secondary">Open Play</Link>
            <Link to="/superadmin/tournaments" className="btn-secondary">Tournaments</Link>
            <Link to="/superadmin/leaderboard" className="btn-secondary">Leaderboard</Link>
          </div>
        ) : null}
        {notice ? (
          <p
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={`rounded-2xl p-4 text-base font-semibold ${
              notice.tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'
            }`}
          >
            {notice.text}
          </p>
        ) : null}

        {section === 'analytics' ? (
          <PlatformAnalyticsView refreshKey={refreshKey} />
        ) : section === 'fees' ? (
          <SuperadminFeeBills refreshKey={refreshKey} />
        ) : section === 'bookings' ? (
          <SuperadminBookings key={refreshKey} />
        ) : section === 'open' ? (
          <SuperadminOpenPlay key={refreshKey} />
        ) : section === 'tournaments' ? (
          <SuperadminTournaments key={refreshKey} />
        ) : section === 'leaderboard' ? (
          <SuperadminLeaderboard key={refreshKey} />
        ) : loading ? (
          section === 'overview' ? (
            <OverviewLoading />
          ) : (
            <LoadingBlock
              label={section === 'clubs' ? 'Loading clubs…' : section === 'requests' ? 'Loading owner requests…' : 'Loading the fee ledger…'}
            />
          )
        ) : section === 'overview' ? (
          <Overview
            clubs={clubs}
            actions={actions}
            recent={recent}
            updatedAt={updatedAt}
            newRequests={requests?.filter((request) => request.status === 'new').length ?? 0}
          />
        ) : section === 'clubs' ? (
          <ClubDirectory
            clubs={clubs}
            featured={featured}
            openSession={supportSessions.find((session) => session.is_open) ?? null}
            createdSlug={createdSlug}
            onSetUp={() => setSetupDraft(emptyDraft())}
            run={run}
          />
        ) : section === 'requests' ? (
          <OwnerRequests rows={requests} run={run} onSetUp={(request) => setSetupDraft(draftFromRequest(request))} />
        ) : (
          <Ledger clubs={clubs} rows={ledger} clubFilter={ledgerClub} onFilter={setLedgerClub} />
        )}
      </main>

      {setupDraft ? (
        <SetUpClubDialog
          initial={setupDraft}
          onClose={() => setSetupDraft(null)}
          onSubmit={async (input, ownerEmail) => {
            const email = ownerEmail.trim().toLowerCase()
            const error = await run(
              async (): Promise<{ owner: OwnerSetupResult; feeError: string | null }> => {
                const { club_id: clubId, fee_error: feeError } = await api.provisionClub(input)
                if (!email) return { owner: null, feeError }
                // The club exists now, so a failed invite is reported, not retried as a new club.
                try {
                  return { owner: await api.inviteClubOwner(clubId, email), feeError }
                } catch (inviteError) {
                  return { owner: { failed: errorText(inviteError, 'The owner invite did not work.') }, feeError }
                }
              },
              (result) => setupMessage(input.name, email, result.owner, result.feeError),
              { inline: true },
            )
            if (!error) {
              setSetupDraft(null)
              setCreatedSlug(input.slug)
            }
            return error
          }}
        />
      ) : null}
    </AppShell>
  )
}

function RecordedNote() {
  return (
    <p className="text-body text-slate-600">
      Figures come from charges the clubs recorded. Players pay the clubs directly, so this is not collected money.
    </p>
  )
}

/** Shaped like the overview: four totals, the note, then the clubs and recent-actions cards. */
function OverviewLoading() {
  return (
    <LoadingShapes label="Loading platform overview…">
      <div className="space-y-4" aria-hidden>
        <FigureGridLoading cards={[true, true, false, false]} chart />
        <div>
          <SkeletonLine className="w-full" />
          <SkeletonLine className="w-2/3" />
        </div>
        <div className="card p-4">
          <SkeletonLine size="subtitle" className="w-40" />
          <div className="mt-3 divide-y divide-slate-100">
            {[0, 1].map((key) => (
              <div key={key} className="flex items-center justify-between gap-2 py-3">
                <div className="w-2/5 space-y-1">
                  <SkeletonLine size="subtitle" className="w-full" />
                  <SkeletonBlock className="h-5 w-16 rounded-full!" />
                </div>
                <div className="flex w-2/5 flex-col items-end">
                  <SkeletonLine className="w-full" />
                  <SkeletonLine className="w-4/5" />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="card p-4">
          <SkeletonLine size="subtitle" className="w-52" />
          <div className="mt-3 divide-y divide-slate-100">
            {[0, 1, 2].map((key) => (
              <div key={key} className="py-2.5">
                <SkeletonLine className="w-3/5" />
                <SkeletonLine size="caption" className="w-2/5" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </LoadingShapes>
  )
}

function Overview({
  clubs,
  actions,
  recent,
  updatedAt,
  newRequests,
}: {
  clubs: PlatformClub[]
  actions: PlatformAction[]
  recent: PlatformAnalytics | null
  updatedAt: Date | null
  newRequests: number
}) {
  const stats = summarizePlatform(clubs)
  const inSetup = clubs.filter((club) => club.status === 'provisioning')
  const suspended = clubs.filter((club) => club.status === 'suspended')
  const recentByClub = new Map((recent?.top_clubs ?? []).map((club) => [club.club_id, club]))
  const last30 = 'vs the 30 days before'
  const attention = [
    newRequests > 0
      ? {
          key: 'requests',
          tone: 'warn' as const,
          title: newRequests === 1 ? '1 court owner asked for a call' : `${newRequests} court owners asked for a call`,
          detail: 'Call them back and set up their club',
          count: newRequests,
          to: '/superadmin/requests',
        }
      : null,
    inSetup.length > 0
      ? {
          key: 'setup',
          tone: 'brand' as const,
          title: inSetup.length === 1 ? `${inSetup[0].name} is still in setup` : `${inSetup.length} clubs are still in setup`,
          detail: 'They cannot take bookings until they are active',
          count: inSetup.length,
          to: '/superadmin/clubs?show=provisioning',
        }
      : null,
    suspended.length > 0
      ? {
          key: 'suspended',
          tone: 'danger' as const,
          title: suspended.length === 1 ? `${suspended[0].name} is suspended` : `${suspended.length} clubs are suspended`,
          count: suspended.length,
          to: '/superadmin/clubs?show=suspended',
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null)

  return (
    <div className="space-y-4">
      <div className="enter-rise flex justify-end">
        <UpdatedStamp at={updatedAt} />
      </div>
      <FigureGrid label="Platform totals" className="enter-rise">
        <StatCard
          label="Platform fees recorded"
          wide
          value={peso(stats.totalCommissionsEarned)}
          icon={Coins}
          tone="ok"
          sub={recent ? `${peso(recent.current.commission)} in the last 30 days` : 'All time'}
          current={recent?.current.commission}
          previous={recent?.previous.commission}
          compareLabel={last30}
          series={recent?.by_day.map((day) => day.commission)}
        />
        <StatCard
          label="Court charges recorded"
          wide
          value={peso(stats.totalGrossVolume)}
          icon={TrendingUp}
          sub={recent ? `${peso(recent.current.gross)} in the last 30 days` : 'All time'}
          current={recent?.current.gross}
          previous={recent?.previous.gross}
          compareLabel={last30}
          series={recent?.by_day.map((day) => day.gross)}
        />
        <StatCard
          label="Active clubs"
          value={String(stats.activeClubsCount)}
          icon={Building2}
          tone="ink"
          sub={inSetup.length ? `${inSetup.length} more in setup` : `${clubs.length} clubs on the platform`}
          to="/superadmin/clubs"
        />
        <StatCard
          label="Ledger entries"
          value={stats.totalEntriesCount.toLocaleString('en-PH')}
          icon={ReceiptText}
          tone="muted"
          sub={recent ? `${recent.current.lines.toLocaleString('en-PH')} in the last 30 days` : 'All time'}
          current={recent?.current.lines}
          previous={recent?.previous.lines}
          compareLabel={last30}
          to="/superadmin/ledger"
        />
      </FigureGrid>
      <RecordedNote />

      <div className="grid items-start gap-4 lg:grid-cols-[2fr_3fr]">
        <Section title="Needs attention" icon={Clock3} id="platform-attention">
          <AttentionList items={attention} empty="Nothing needs you right now." />
        </Section>

        <Section title="Recent platform actions" icon={History} id="recent-actions">
          {actions.length === 0 ? (
            <p className="text-body text-slate-600">No platform actions yet.</p>
          ) : (
            <ul className="-my-2 divide-y divide-line">
              {actions.slice(0, 8).map((action) => (
                <li key={action.id} className="py-2 text-body text-slate-700">
                  <span className="font-semibold text-slate-900">{describeAction(action)}</span>
                  <span className="block text-status text-muted">
                    {action.actor_email ?? 'System'} · {fmtDateTime(action.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <Section
        title="Clubs at a glance"
        description={recent ? 'Court charges in the last 30 days, and everything recorded so far.' : 'Everything recorded so far.'}
        icon={ReceiptText}
        id="club-figures"
        actions={
          <Link to="/superadmin/analytics" className="control-feedback inline-flex min-h-12 items-center px-2 text-body font-semibold text-brand-700">
            Analytics
          </Link>
        }
      >
        <SortableTable
          caption="Clubs at a glance"
          rows={clubs}
          rowKey={(club) => club.club_id}
          initialSort={{ key: recent ? 'recent' : 'gross', dir: 'desc' }}
          empty={<p className="text-body text-muted">No clubs yet.</p>}
          columns={[
            {
              key: 'name',
              header: 'Club',
              render: (club) => (
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink">{club.name}</span>
                  <StatusBadge status={club.status} />
                </span>
              ),
              sortValue: (club) => club.name,
            },
            { key: 'courts', header: 'Courts', align: 'right', render: (club) => club.court_count, sortValue: (club) => club.court_count },
            { key: 'members', header: 'Players', align: 'right', render: (club) => club.member_count, sortValue: (club) => club.member_count },
            ...(recent
              ? [
                  {
                    key: 'recent',
                    header: 'Last 30 days',
                    align: 'right' as const,
                    render: (club: PlatformClub) => peso(recentByClub.get(club.club_id)?.gross ?? 0),
                    sortValue: (club: PlatformClub) => recentByClub.get(club.club_id)?.gross ?? 0,
                  },
                ]
              : []),
            { key: 'gross', header: 'Court charges', align: 'right', render: (club) => peso(club.gross_amount), sortValue: (club) => club.gross_amount },
            {
              key: 'commission',
              header: 'Platform fees',
              align: 'right',
              render: (club) => <span className="font-semibold">{peso(club.commission_amount)}</span>,
              sortValue: (club) => club.commission_amount,
            },
          ]}
        />
      </Section>
    </div>
  )
}

function reasonSuffix(action: PlatformAction) {
  const reason = typeof action.details.reason === 'string' ? action.details.reason : ''
  return reason ? ` (${reason})` : ''
}

function describeAction(action: PlatformAction) {
  const club = action.club_name ?? 'a club'
  const to = typeof action.details.to === 'string' || typeof action.details.to === 'number' ? String(action.details.to) : ''
  switch (action.action) {
    case 'club.provision':
      return `Set up ${club}`
    case 'club.status':
      return `${club} is now ${statusLabel[to as ClubStatus] ?? to}`
    case 'club.hide':
      return `Hid ${club} from public lists${reasonSuffix(action)}`
    case 'club.unhide':
      return `Listed ${club} publicly again${reasonSuffix(action)}`
    case 'club.close':
      return `Closed ${club}${reasonSuffix(action)}`
    case 'club.reopen':
      return `Reopened ${club}${reasonSuffix(action)}`
    case 'club.booking_fee':
      return `${club} fee per online booking set to ${to === '' ? '—' : peso(Number(to))}`
    case 'club.commission_rate':
      // Recorded before the flat booking fee.
      return `${club} commission set to ${to}%`
    case 'club.admin_assign':
      return `Added an admin to ${club}`
    case 'club.admin_revoke':
      return `Removed an admin from ${club}`
    case 'club.feature':
      return `Featured ${club}`
    case 'club.unfeature':
      return `Removed ${club} from the featured clubs`
    case 'club.feature_move':
      return `Moved ${club} to number ${to} in the featured clubs`
    case 'club.owner_invite':
      return `Invited the owner of ${club}`
    case 'club.owner_invite_cancel':
      return `Cancelled an owner invite for ${club}`
    case 'club.owner_claim':
      return `The owner of ${club} signed up and became its admin`
    case 'owner_request.status':
      return `Marked an owner request as ${to || 'updated'}`
    case 'support.start':
      return `Opened a support view of ${club}`
    case 'support.read':
      return `Looked at ${club} in a support view`
    case 'support.end':
      return `Closed a support view of ${club}`
    case 'platform_role.insert':
      return 'Granted platform access'
    case 'platform_role.delete':
      return 'Removed platform access'
    case 'open_play.create':
      return `Created an open play session at ${club}`
    case 'tournament.create':
      return `Created a tournament at ${club}`
    case 'tournament.event_create':
      return `Created a tournament event at ${club}`
    case 'tournament.event_update':
      return `Updated a tournament event at ${club}`
    case 'tournament.division_add':
      return `Added a tournament division at ${club}`
    case 'tournament.players_set':
      return `Updated tournament players at ${club}`
    case 'tournament.guest_add':
      return `Added a tournament guest at ${club}`
    case 'tournament.entry_remove':
      return `Removed a tournament player at ${club}`
    case 'tournament.team_upsert':
      return `Updated a tournament team at ${club}`
    case 'tournament.team_remove':
      return `Removed a tournament team at ${club}`
    case 'tournament.seeds_reorder':
      return `Updated tournament seed order at ${club}`
    case 'tournament.seeds_shuffle':
      return `Shuffled tournament seeds at ${club}`
    case 'tournament.draw_generate':
      return `Generated a tournament draw at ${club}`
    case 'tournament.start':
      return `Started a tournament at ${club}`
    case 'tournament.pools_advance':
      return `Advanced pools to knockout at ${club}`
    case 'tournament.swiss_next_round':
      return `Generated next Swiss round at ${club}`
    case 'tournament.complete':
      return `Marked a tournament complete at ${club}`
    case 'tournament.cancel':
      return `Cancelled a tournament at ${club}`
    case 'tournament.scorer_set':
      return `Updated tournament scorer access at ${club}`
    case 'tournament.queue_player_toggle':
      return `Updated tournament queue player status at ${club}`
    case 'tournament.player_substitute':
      return `Substituted a tournament player at ${club}`
    case 'tournament.teams_swap':
      return `Swapped tournament match teams at ${club}`
    case 'tournament.team_walkover':
      return `Recorded a tournament walkover at ${club}`
    case 'tournament.registration_settings':
      return `Updated tournament registration settings at ${club}`
    case 'tournament.registration_decide':
      return `Reviewed a tournament registration at ${club}`
    case 'tournament.free_agents_pair':
      return `Paired tournament free agents at ${club}`
    case 'tournament.match_operate':
      return `Updated a tournament match or live score at ${club}`
    case 'leaderboard.match_record':
      return `Recorded a match on the leaderboard at ${club}`
    case 'leaderboard.match_void':
      return `Voided a leaderboard match at ${club}`
    case 'leaderboard.scorer_set':
      return `Updated leaderboard scorer access at ${club}`
    default:
      return action.action
  }
}

function StatusBadge({ status }: { status: ClubStatus }) {
  return (
    <span className={`pill whitespace-nowrap ${statusStyle[status]}`}>
      {statusLabel[status]}
    </span>
  )
}

type Run = <T>(action: () => Promise<T>, success: string | ((result: T) => string), options?: { inline?: boolean }) => Promise<string | null>

type ClubFilter = 'all' | ClubStatus | 'needs-admin'
type ClubSort = 'name' | 'newest' | 'commission' | 'members' | 'courts'

/** How many clubs the list shows at first, and how many more each "Show more" adds. */
const CLUB_PAGE_SIZE = 20

const clubFilters: { value: Exclude<ClubFilter, 'needs-admin'>; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'provisioning', label: 'In setup' },
  { value: 'suspended', label: 'Suspended' },
]

const clubSorts: { value: ClubSort; label: string }[] = [
  { value: 'name', label: 'Name (A to Z)' },
  { value: 'newest', label: 'Newest first' },
  { value: 'commission', label: 'Platform fees recorded' },
  { value: 'members', label: 'Most members' },
  { value: 'courts', label: 'Most courts' },
]

/** A club nobody can run yet: no admin, and not switched off. */
function needsAdmin(club: PlatformClub) {
  return club.admin_count === 0 && club.status !== 'suspended'
}

function matchesFilter(club: PlatformClub, filter: ClubFilter) {
  if (filter === 'all') return true
  if (filter === 'needs-admin') return needsAdmin(club)
  return club.status === filter
}

function compareClubs(sort: ClubSort) {
  const byName = (a: PlatformClub, b: PlatformClub) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
  const most = (value: (club: PlatformClub) => number) => (a: PlatformClub, b: PlatformClub) => value(b) - value(a) || byName(a, b)
  switch (sort) {
    case 'newest':
      return (a: PlatformClub, b: PlatformClub) => Date.parse(b.created_at) - Date.parse(a.created_at) || byName(a, b)
    case 'commission':
      return most((club) => club.commission_amount)
    case 'members':
      return most((club) => club.member_count)
    case 'courts':
      return most((club) => club.court_count)
    default:
      return byName
  }
}

function isClubFilter(value: string | null): value is ClubFilter {
  return value === 'all' || value === 'active' || value === 'provisioning' || value === 'suspended' || value === 'needs-admin'
}

/**
 * Every club as one short row, built to stay usable with hundreds of clubs: search, a status
 * filter with counts, sorting, and 20 rows at a time. A row opens that club's actions below it,
 * one club at a time, so the page never renders hundreds of forms.
 */
function ClubDirectory({
  clubs,
  featured,
  openSession,
  createdSlug,
  onSetUp,
  run,
}: {
  clubs: PlatformClub[]
  /** Featured club ids in order; null when they could not load. */
  featured: string[] | null
  openSession: SupportSession | null
  /** The link name of a club just set up here, opened so its admin can be added at once. */
  createdSlug: string | null
  onSetUp: () => void
  run: Run
}) {
  const [params] = useSearchParams()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ClubFilter>(() => {
    const show = params.get('show')
    return isClubFilter(show) ? show : 'all'
  })
  const [sort, setSort] = useState<ClubSort>('name')
  const [limit, setLimit] = useState(CLUB_PAGE_SIZE)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // A club opened for the person rather than by them (an open support view, a club just set
  // up). It stays in the list, at the top if needed, until they search, filter or sort.
  const [pinnedId, setPinnedId] = useState<string | null>(null)

  const sessionClubId = openSession?.club_id ?? null
  const [shownSession, setShownSession] = useState<string | null>(null)
  if (sessionClubId !== shownSession) {
    setShownSession(sessionClubId)
    if (sessionClubId) {
      setExpandedId(sessionClubId)
      setPinnedId(sessionClubId)
    }
  }
  const createdId = createdSlug ? clubs.find((club) => club.slug === createdSlug)?.club_id ?? null : null
  const [shownCreated, setShownCreated] = useState<string | null>(null)
  if (createdId !== shownCreated) {
    setShownCreated(createdId)
    if (createdId) {
      setExpandedId(createdId)
      setPinnedId(createdId)
    }
  }

  const needle = query.trim().toLowerCase()
  const matching = needle
    ? clubs.filter((club) => [club.name, club.slug, club.city ?? ''].some((text) => text.toLowerCase().includes(needle)))
    : clubs
  const countOf = (value: ClubFilter) => matching.filter((club) => matchesFilter(club, value)).length
  const needsAdminCount = countOf('needs-admin')
  const shown = matching.filter((club) => matchesFilter(club, filter)).sort(compareClubs(sort))
  const page = shown.slice(0, limit)
  const pinned = pinnedId && !page.some((club) => club.club_id === pinnedId) ? clubs.find((club) => club.club_id === pinnedId) : undefined
  const rows = pinned ? [pinned, ...page] : page
  const remaining = shown.length - page.length

  // Opening a row closes the one above it; keep the row that was clicked where it was on screen.
  const anchor = useRef<{ id: string; top: number } | null>(null)
  useLayoutEffect(() => {
    const held = anchor.current
    anchor.current = null
    if (!held) return
    const row = document.getElementById(`club-row-${held.id}`)
    const moved = row ? row.getBoundingClientRect().top - held.top : 0
    if (Math.abs(moved) > 1) window.scrollBy?.(0, moved)
  }, [expandedId])

  // After "Show more", keyboard and screen-reader users land on the first newly shown club.
  const focusNext = useRef<string | null>(null)
  useEffect(() => {
    if (!focusNext.current) return
    document.getElementById(`club-row-${focusNext.current}`)?.focus()
    focusNext.current = null
  }, [limit])

  function changeView(apply: () => void) {
    apply()
    setLimit(CLUB_PAGE_SIZE)
    setPinnedId(null)
  }

  function toggle(clubId: string, row: HTMLElement) {
    anchor.current = { id: clubId, top: row.getBoundingClientRect().top }
    setExpandedId((current) => (current === clubId ? null : clubId))
  }

  return (
    <div className="enter-rise space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-body text-slate-600">
          New clubs start in setup and stay hidden from players until you activate them.
        </p>
        <button type="button" className="btn-primary" onClick={onSetUp}>
          <Plus size={18} aria-hidden /> Set up a club
        </button>
      </div>

      <FeaturedClubsPanel clubs={clubs} featured={featured} run={run} />

      <section className="card min-w-0" aria-label="All clubs">
        <div className="space-y-3 border-b border-line p-4">
          <div role="search" aria-label="Find a club" className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <label className="sr-only" htmlFor="club-directory-search">
                Search clubs
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" size={18} aria-hidden />
                <input
                  id="club-directory-search"
                  type="search"
                  className="input input-with-icon min-h-12"
                  value={query}
                  onChange={(event) => changeView(() => setQuery(event.target.value))}
                  placeholder="Name, link name or city"
                  autoComplete="off"
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <label className="shrink-0 text-body font-semibold text-ink" htmlFor="club-directory-sort">
                Sort by
              </label>
              <select
                id="club-directory-sort"
                className="input min-h-12 lg:w-56"
                value={sort}
                onChange={(event) => changeView(() => setSort(event.target.value as ClubSort))}
              >
                {clubSorts.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <div role="group" aria-label="Show clubs" className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
              {clubFilters.map((option) => (
                <FilterChip
                  key={option.value}
                  label={option.label}
                  count={countOf(option.value)}
                  pressed={filter === option.value}
                  onClick={() => changeView(() => setFilter(option.value))}
                />
              ))}
              {needsAdminCount > 0 || filter === 'needs-admin' ? (
                <FilterChip
                  label="Needs an admin"
                  count={needsAdminCount}
                  pressed={filter === 'needs-admin'}
                  warn
                  onClick={() => changeView(() => setFilter('needs-admin'))}
                />
              ) : null}
            </div>
            <p className="text-status font-semibold text-muted" aria-live="polite">
              {shown.length} of {clubs.length} clubs
              {remaining > 0 ? <span className="font-normal"> · showing the first {page.length}</span> : null}
            </p>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="space-y-3 p-4">
            <p className="text-body text-slate-700">
              {clubs.length === 0 ? 'No clubs yet. Set one up to get started.' : 'No clubs match this search.'}
            </p>
            {clubs.length > 0 ? (
              <button
                type="button"
                className="btn-compact"
                onClick={() =>
                  changeView(() => {
                    setQuery('')
                    setFilter('all')
                  })
                }
              >
                Show all clubs
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div
              aria-hidden
              className={`hidden items-end border-b border-line px-4 py-2 text-status font-semibold text-muted lg:grid ${clubRowGrid}`}
            >
              <span>Club</span>
              <span>Status</span>
              <span className="text-right">Courts</span>
              <span className="text-right">Members</span>
              <span className="text-right">Fee per online booking</span>
              <span className="text-right">Platform fees recorded</span>
              <span />
            </div>
            <ul className="divide-y divide-line">
              {rows.map((club) => (
                <ClubRow
                  key={club.club_id}
                  club={club}
                  featured={featured}
                  expanded={expandedId === club.club_id}
                  supportSession={openSession?.club_id === club.club_id ? openSession : null}
                  onToggle={(row) => toggle(club.club_id, row)}
                  run={run}
                />
              ))}
            </ul>
          </>
        )}

        {remaining > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line p-4">
            <p className="text-status text-muted">{remaining === 1 ? '1 more club' : `${remaining} more clubs`}</p>
            <button
              type="button"
              className="btn-compact"
              onClick={() => {
                focusNext.current = shown[page.length]?.club_id ?? null
                setLimit((value) => value + CLUB_PAGE_SIZE)
              }}
            >
              Show {Math.min(CLUB_PAGE_SIZE, remaining)} more
            </button>
          </div>
        ) : null}
      </section>
    </div>
  )
}

/**
 * The clubs players see first on Find a court and the home page, in order. Clubs are added from
 * their own row in the list below; here they are put in order or taken out.
 */
function FeaturedClubsPanel({ clubs, featured, run }: { clubs: PlatformClub[]; featured: string[] | null; run: Run }) {
  const [busy, setBusy] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const rows = (featured ?? []).map((id) => clubs.find((club) => club.club_id === id)).filter((club): club is PlatformClub => !!club)

  // The buttons stay focusable while one works, so keyboard users keep their place in the list.
  async function act(action: () => Promise<void>, success: string) {
    if (busy) return false
    setBusy(true)
    const ok = (await run(action, success)) === null
    setBusy(false)
    return ok
  }

  return (
    <section className="card px-[14px] sm:px-[18px]" aria-labelledby="featured-clubs-heading">
      <details>
        <summary className="disclosure-summary">
          <h2 id="featured-clubs-heading" ref={headingRef} tabIndex={-1} className="text-subtitle font-bold text-ink">
            Featured clubs
          </h2>
          {featured ? (
            <p className="text-body font-semibold text-muted">
              {rows.length} of {MAX_FEATURED_CLUBS}
            </p>
          ) : (
            <p className="text-body font-semibold text-amber-800">Could not load</p>
          )}
        </summary>
        <div className="space-y-2">
          {featured === null ? (
            <p className="text-body text-slate-700">Could not load the featured clubs. Press Refresh to try again.</p>
          ) : (
            <>
              <p className="text-body text-slate-600">
                Players see these first on Find a court and the home page. To add one, open a club below and press Feature this club.
              </p>
              {rows.length === 0 ? (
                <p className="text-body font-semibold text-slate-700">No featured clubs. Players see only the full list.</p>
              ) : (
                <ol className="divide-y divide-line border-t border-line">
                  {rows.map((club, index) => {
                    const first = index === 0
                    const last = index === rows.length - 1
                    return (
                      <li key={club.club_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
                        <span className="w-5 shrink-0 text-right text-body font-semibold tabular-nums text-muted">{index + 1}</span>
                        <span className="min-w-0 flex-1 basis-40">
                          <span className="block text-body font-semibold text-ink">{club.name}</span>
                          {club.status !== 'active' ? (
                            <span className="block text-status text-amber-800">Hidden from players while {statusLabel[club.status].toLowerCase()}</span>
                          ) : club.venue_count === 0 ? (
                            <span className="block text-status text-amber-800">Hidden from players until it has a location</span>
                          ) : null}
                        </span>
                        <span className="flex gap-2">
                          <button
                            type="button"
                            className="btn-compact min-w-12"
                            aria-label={`Move ${club.name} up`}
                            aria-disabled={first || busy}
                            onClick={() => {
                              if (!first) void act(() => api.moveFeaturedClub(club.club_id, true), `${club.name} moved up.`)
                            }}
                          >
                            <ArrowUp size={18} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="btn-compact min-w-12"
                            aria-label={`Move ${club.name} down`}
                            aria-disabled={last || busy}
                            onClick={() => {
                              if (!last) void act(() => api.moveFeaturedClub(club.club_id, false), `${club.name} moved down.`)
                            }}
                          >
                            <ArrowDown size={18} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="btn-compact"
                            aria-label={`Remove ${club.name} from featured`}
                            aria-disabled={busy}
                            onClick={async () => {
                              const ok = await act(() => api.setClubFeatured(club.club_id, false), `${club.name} is no longer featured.`)
                              if (ok) headingRef.current?.focus()
                            }}
                          >
                            Remove
                          </button>
                        </span>
                      </li>
                    )
                  })}
                </ol>
              )}
            </>
          )}
        </div>
      </details>
    </section>
  )
}

function FilterChip({
  label,
  count,
  pressed,
  warn = false,
  onClick,
}: {
  label: string
  count: number
  pressed: boolean
  warn?: boolean
  onClick: () => void
}) {
  const tone = pressed
    ? 'border-ink bg-ink text-white'
    : warn
      ? 'border-amber-400 bg-amber-50 text-amber-950'
      : 'border-field bg-white text-ink'
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={`${label} ${count}`}
      onClick={onClick}
      className={`inline-flex min-h-12 items-center justify-center gap-1.5 rounded-full border-[1.5px] px-3 text-body font-semibold sm:gap-2 sm:px-4 ${tone}`}
    >
      {warn ? <TriangleAlert size={16} aria-hidden className={`max-sm:hidden ${pressed ? '' : 'text-amber-700'}`} /> : null}
      {label}
      <span
        className={`min-w-6 rounded-full px-1 text-center text-status tabular-nums ${pressed ? 'bg-white/20' : warn ? 'bg-amber-200/70' : 'bg-slate-100'}`}
      >
        {count}
      </span>
    </button>
  )
}

/** A comma heard between the parts of a club row, which the eye separates by layout. */
function Pause() {
  return <span className="sr-only">, </span>
}

/** A dot between the figures on a phone row; desktop columns need none. */
const phoneDot =
  "before:mr-2 before:inline-block before:size-1 before:rounded-full before:bg-slate-400 before:align-middle before:content-[''] lg:before:hidden"

/** The desktop columns, shared by the header and every row so they line up. */
const clubRowGrid =
  'lg:grid-cols-[minmax(0,1fr)_6.5rem_3rem_4.25rem_5.25rem_7.5rem_1.25rem] lg:gap-x-2 xl:grid-cols-[minmax(0,1fr)_7.5rem_4rem_5rem_7rem_9rem_1.25rem] xl:gap-x-3'

function ClubRow({
  club,
  featured,
  expanded,
  supportSession,
  onToggle,
  run,
}: {
  club: PlatformClub
  featured: string[] | null
  expanded: boolean
  supportSession: SupportSession | null
  onToggle: (row: HTMLElement) => void
  run: Run
}) {
  const detailId = `club-detail-${club.club_id}`
  const flag = supportSession
    ? { text: 'Support view open', className: 'text-amber-800' }
    : needsAdmin(club)
      ? { text: 'Needs an admin', className: 'text-amber-800' }
      : club.status === 'provisioning'
        ? { text: 'Ready to activate', className: 'text-brand-700' }
        : null
  return (
    <li className="relative">
      {expanded ? <span aria-hidden className="absolute inset-y-0 left-0 z-10 w-1 bg-brand-700" /> : null}
      <button
        type="button"
        id={`club-row-${club.club_id}`}
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        onClick={(event) => onToggle(event.currentTarget)}
        className={`grid w-full grid-cols-[minmax(0,1fr)_auto_1.25rem] items-center gap-x-3 gap-y-1 border-0 px-4 py-3 text-left focus-visible:outline-offset-[-3px]! lg:py-2 ${clubRowGrid} ${
          expanded ? 'bg-brand-50' : 'bg-transparent'
        }`}
      >
        <span className="col-start-1 row-start-1 min-w-0 lg:col-start-auto lg:row-start-auto">
          <span className="line-clamp-2 text-base font-semibold text-ink lg:text-body xl:block xl:truncate">{club.name}</span>
          <Pause />
          <span className="block text-status text-muted wrap-anywhere">{club.city || 'No city yet'}</span>
          <Pause />
        </span>
        {/* On a phone these sit on one wrapped line under the name; from desktop width each is a column. */}
        <span className="col-span-3 col-start-1 row-start-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-status text-slate-700 lg:contents">
          <span className="flex basis-full flex-wrap items-center gap-x-2 lg:basis-auto lg:flex-col lg:items-start lg:gap-0.5">
            <StatusBadge status={club.status} />
            <Pause />
            {flag ? (
              <span className={`inline-flex items-center gap-1 text-status font-semibold ${flag.className}`}>
                {flag.text === 'Ready to activate' ? null : <TriangleAlert size={13} aria-hidden />}
                {flag.text}
                <Pause />
              </span>
            ) : null}
          </span>
          <span className="tabular-nums lg:text-right lg:text-body lg:text-ink">
            {club.court_count}
            <span className="lg:sr-only"> {club.court_count === 1 ? 'court' : 'courts'}</span>
            <Pause />
          </span>
          <span className={`tabular-nums lg:text-right lg:text-body lg:text-ink ${phoneDot}`}>
            {club.member_count}
            <span className="lg:sr-only"> {club.member_count === 1 ? 'member' : 'members'}</span>
            <Pause />
          </span>
          <span className={`tabular-nums lg:text-right lg:text-body lg:text-ink ${phoneDot}`}>
            <span className="lg:sr-only">Fee </span>
            {peso(club.booking_fee)}
            <Pause />
          </span>
        </span>
        <span className="col-start-2 row-start-1 text-right tabular-nums lg:col-start-auto lg:row-start-auto">
          <span className={`block text-base lg:text-body ${club.commission_amount > 0 ? 'font-bold text-ink' : 'text-muted'}`}>
            {peso(club.commission_amount)}
          </span>
          <span className="block text-status text-muted lg:sr-only">platform fees</span>
        </span>
        <ChevronDown
          size={20}
          aria-hidden
          className={`col-start-3 row-start-1 text-muted transition-transform lg:col-start-auto lg:row-start-auto ${expanded ? 'rotate-180' : ''}`}
        />
      </button>
      {expanded ? (
        <div id={detailId} className="border-t border-line bg-canvas px-4 pb-4 pt-3 sm:px-5">
          <ClubCard club={club} featured={featured} supportSession={supportSession} run={run} />
        </div>
      ) : null}
    </li>
  )
}

const visibilityCopy: Record<ClubVisibilityAction, { title: string; confirm: string; done: string; explain: string }> = {
  hide: {
    title: 'Hide from public lists',
    confirm: 'Hide club',
    done: 'is now hidden from public lists',
    explain:
      'Players will not find it in Find a court, featured clubs, Rent a coach, tournaments or open play. Its members and anyone with its link can still use it.',
  },
  unhide: {
    title: 'Show in public lists again',
    confirm: 'Unhide club',
    done: 'is listed publicly again',
    explain: 'Players will find it in the public lists again.',
  },
  close: {
    title: 'Close club',
    confirm: 'Close club',
    done: 'is now closed',
    explain:
      'Nobody can book, join or sign up there, and it leaves the public lists. Existing bookings, members and unpaid platform-fee bills stay as they are; the club handles its upcoming bookings.',
  },
  reopen: {
    title: 'Reopen club',
    confirm: 'Reopen club',
    done: 'is open again',
    explain: 'Members and players can use the club again. If it was hidden before, it stays hidden.',
  },
}

/**
 * Hide or close a club, with a required reason and a confirmation step.
 * Nothing is deleted, and existing bookings and fee bills are left alone.
 */
function ClubVisibilityPanel({
  club,
  run,
}: {
  club: PlatformClub
  run: Run
}) {
  const [visibility, setVisibility] = useState<ClubVisibility | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [pending, setPending] = useState<ClubVisibilityAction | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const isDefault = club.slug === DEFAULT_CLUB_SLUG

  const loadVisibility = useCallback(async () => {
    try {
      const rows = await api.platformClubVisibility()
      setVisibility(rows.find((row) => row.club_id === club.club_id) ?? null)
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    }
  }, [club.club_id])

  useEffect(() => {
    void loadVisibility()
  }, [loadVisibility, club.status])

  const hidden = Boolean(visibility?.is_hidden)
  const closed = club.status === 'suspended'
  const actions: ClubVisibilityAction[] = closed
    ? ['reopen']
    : [hidden ? 'unhide' : 'hide', ...(club.status === 'active' ? (['close'] as ClubVisibilityAction[]) : [])]

  function start(action: ClubVisibilityAction) {
    setPending(action)
    setReason('')
    setError(null)
  }

  async function confirm(event: FormEvent) {
    event.preventDefault()
    if (!pending) return
    const clean = reason.trim()
    if (clean.length < 3) {
      setError('Enter a reason of at least 3 characters.')
      return
    }
    setBusy(true)
    const failure = await run(
      () => api.setClubVisibility(club.club_id, pending, clean),
      club.name + ' ' + visibilityCopy[pending].done + '.',
      { inline: true },
    )
    setBusy(false)
    if (failure) {
      setError(failure)
      return
    }
    setPending(null)
    setReason('')
    await loadVisibility()
  }

  const upcoming = visibility?.upcoming_bookings ?? 0
  const unpaid = visibility?.unpaid_fee_bills ?? 0

  return (
    <div className="space-y-3 border-t border-slate-100 pt-3" aria-label={'Visibility of ' + club.name}>
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-60 text-body text-slate-600">
          <span className="block font-semibold text-slate-800">Public listing</span>
          {closed
            ? 'Closed' + (visibility?.closed_reason ? ': ' + visibility.closed_reason : '.')
            : hidden
              ? 'Hidden from public lists' + (visibility?.hidden_reason ? ': ' + visibility.hidden_reason : '.') + ' Members and its link still work.'
              : club.status === 'active'
                ? 'Listed publicly.'
                : 'Not listed while in setup.'}
          {loadFailed ? ' (Could not load the hide/close details.)' : null}
        </p>
        {!pending ? (
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <button key={action} type="button" className="btn-compact" disabled={busy} onClick={() => start(action)}>
                {action === 'hide' ? 'Hide' : action === 'unhide' ? 'Unhide' : action === 'close' ? 'Close club' : 'Reopen club'}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {pending ? (
        <form
          className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3"
          aria-label={visibilityCopy[pending].title + ': ' + club.name}
          onSubmit={(event) => void confirm(event)}
        >
          <p className="text-body font-semibold text-slate-800">
            {visibilityCopy[pending].title}: {club.name}
          </p>
          <p className="text-body text-slate-700">{visibilityCopy[pending].explain}</p>
          {pending === 'close' || pending === 'hide' ? (
            <ul className="list-disc space-y-1 pl-5 text-body text-slate-700">
              <li>
                {upcoming === 1 ? '1 upcoming booking stays' : upcoming + ' upcoming bookings stay'} as {upcoming === 1 ? 'it is' : 'they are'}.
                {upcoming > 0 ? ' The club should tell those players what happens.' : ''}
              </li>
              <li>
                {unpaid === 1 ? '1 unpaid platform-fee bill stays' : unpaid + ' unpaid platform-fee bills stay'} collectible.
              </li>
            </ul>
          ) : null}
          {isDefault && (pending === 'close' || pending === 'hide') ? (
            <p className="text-body font-semibold text-amber-900">
              This is the default sign-up club.
              {pending === 'close'
                ? ' New sign-ups without a club link will get an account with no club until it is reopened.'
                : ' New sign-ups without a club link still join it.'}
            </p>
          ) : null}
          <label className="block text-body font-semibold text-slate-800">
            Reason (required)
            <textarea
              className="input mt-1 w-full"
              rows={2}
              maxLength={300}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              required
            />
          </label>
          {error ? (
            <p role="alert" className="text-body font-semibold text-red-700">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={pending === 'close' ? 'btn-compact' : 'btn-primary'} disabled={busy}>
              {busy ? 'Saving…' : 'Confirm: ' + visibilityCopy[pending].confirm}
            </button>
            <button
              type="button"
              className="btn-compact"
              disabled={busy}
              onClick={() => {
                setPending(null)
                setError(null)
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

function ClubCard({
  club,
  featured,
  supportSession,
  run,
}: {
  club: PlatformClub
  featured: string[] | null
  supportSession: SupportSession | null
  run: Run
}) {
  const [showSupport, setShowSupport] = useState(false)
  const [fee, setFee] = useState(String(club.booking_fee))
  // A reload can bring a fee another superadmin saved; show it instead of the old value.
  const [shownFee, setShownFee] = useState(club.booking_fee)
  if (shownFee !== club.booking_fee) {
    setShownFee(club.booking_fee)
    setFee(String(club.booking_fee))
  }
  const [adminEmail, setAdminEmail] = useState('')
  const [admins, setAdmins] = useState<PlatformClubAdmin[] | null>(null)
  const [invites, setInvites] = useState<ClubOwnerInvite[]>([])
  const [busy, setBusy] = useState(false)
  // A club in setup with no admin opens its admin section, since adding one is the next step.
  const [adminsStartOpen] = useState(() => club.status === 'provisioning' && club.admin_count === 0)
  const isDefault = club.slug === DEFAULT_CLUB_SLUG
  const featuredPlace = featured ? featured.indexOf(club.club_id) + 1 : 0
  const isFeatured = featuredPlace > 0
  const featuredFull = !isFeatured && (featured?.length ?? 0) >= MAX_FEATURED_CLUBS

  const loadAdmins = useCallback(async () => {
    const [adminRows, inviteRows] = await Promise.all([
      api.platformClubAdmins(club.club_id).catch(() => [] as PlatformClubAdmin[]),
      api.clubOwnerInvites(club.club_id).catch(() => [] as ClubOwnerInvite[]),
    ])
    setAdmins(adminRows)
    setInvites(inviteRows)
  }, [club.club_id])

  useEffect(() => {
    if (adminsStartOpen) void loadAdmins()
  }, [adminsStartOpen, loadAdmins])

  async function act<T>(action: () => Promise<T>, success: string | ((result: T) => string)) {
    setBusy(true)
    const ok = (await run(action, success)) === null
    setBusy(false)
    if (ok && admins !== null) await loadAdmins()
    return ok
  }

  // Closing and reopening need a reason, so they use the hide/close panel below.
  const statusActions: { label: string; next: ClubStatus }[] =
    club.status === 'provisioning' ? [{ label: 'Activate', next: 'active' }] : []

  return (
    // The row above already shows the name, so the detail starts with what the row leaves out.
    <article className="space-y-3" aria-label={club.name}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72 space-y-1">
          {isDefault ? <p className="text-body font-semibold text-slate-700">Default sign-up club</p> : null}
          <p className="text-body text-slate-600">
            Join link <span className="break-all font-mono text-slate-800">{joinLink(club.slug)}</span>
          </p>
          {club.contact_email || club.contact_phone ? (
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-body text-slate-600">
              {club.contact_email ? (
                <span className="inline-flex min-w-0 items-center gap-1.5 break-all">
                  <Mail size={15} aria-hidden className="shrink-0 text-muted" />
                  {club.contact_email}
                </span>
              ) : null}
              {club.contact_phone ? (
                <span className="inline-flex items-center gap-1.5">
                  <Phone size={15} aria-hidden className="shrink-0 text-muted" />
                  {club.contact_phone}
                </span>
              ) : null}
            </p>
          ) : null}
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-body text-slate-600">
            <Figure label="Venues" value={club.venue_count} />
            <Figure label="Courts" value={club.court_count} />
            <Figure label="Members" value={club.member_count} />
            <Figure label="Admins" value={club.admin_count} />
          </dl>
          {club.status === 'provisioning' ? (
            <p className="text-body font-semibold text-slate-700">
              {club.admin_count > 0 ? 'Has an admin. Ready to activate.' : 'Needs an admin before it can be activated.'}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {statusActions.map(({ label, next }) => (
            <button
              key={label}
              type="button"
              className={next === 'suspended' ? 'btn-compact' : 'btn-primary'}
              disabled={busy}
              onClick={() => void act(() => api.setClubStatus(club.club_id, next), `${club.name} is now ${statusLabel[next].toLowerCase()}.`)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <ClubVisibilityPanel club={club} run={run} />

      <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
        <ClubBadge name={club.name} size="large" logoUrl={club.logo_url} />
        <p className="min-w-0 flex-1 text-body font-semibold text-slate-800">Club logo</p>
        <div className="flex flex-wrap gap-2">
          <PickPhotos
            label="Upload logo"
            disabled={busy}
            onPick={(files) => void act(() => api.platformSetClubLogo(club.club_id, files[0]), `${club.name} logo saved.`)}
          />
          <button
            type="button"
            className="btn-compact"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Remove the logo of ${club.name}? Players will see its initials instead.`)) return
              void act(() => api.platformSetClubLogo(club.club_id, null), `${club.name} logo removed.`)
            }}
          >
            Remove logo
          </button>
        </div>
      </div>

      {featured ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
          <p className="min-w-0 flex-1 basis-60 text-body text-slate-600">
            <span className="block font-semibold text-slate-800">Featured club</span>
            {isFeatured
              ? `Featured, number ${featuredPlace} of ${featured.length}.`
              : club.status !== 'active'
                ? 'Activate this club before featuring it.'
                : featuredFull
                  ? `${MAX_FEATURED_CLUBS} clubs are featured already. Remove one first.`
                  : 'Not featured. Players see it in the full list.'}
          </p>
          {isFeatured ? (
            <button
              type="button"
              className="btn-compact"
              disabled={busy}
              onClick={() => void act(() => api.setClubFeatured(club.club_id, false), `${club.name} is no longer featured.`)}
            >
              Remove from featured
            </button>
          ) : (
            <button
              type="button"
              className="btn-compact"
              disabled={busy || featuredFull || club.status !== 'active'}
              onClick={() => void act(() => api.setClubFeatured(club.club_id, true), `${club.name} is now featured.`)}
            >
              <Star size={18} aria-hidden /> Feature this club
            </button>
          )}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
        <form
          className="action-row"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            void act(() => api.setBookingFee(club.club_id, Number(fee)), `${club.name} fee per online booking set to ${peso(Number(fee))}.`)
          }}
        >
          <label className="flex flex-wrap items-center gap-2">
            <span className="text-body font-semibold text-slate-800">Fee per online booking (₱)</span>
            <input
              className="input min-h-12 max-w-28"
              type="number"
              inputMode="decimal"
              min={0}
              max={10000}
              step="0.01"
              value={fee}
              onChange={(event) => setFee(event.target.value)}
              required
            />
          </label>
          <button type="submit" className="btn-compact" disabled={busy}>
            Save fee
          </button>
        </form>
        <section
          aria-label={`${club.name} support view`}
          className={supportSession ? 'w-full border-t border-slate-100 pt-3' : undefined}
          tabIndex={-1}
          data-return-focus
        >
          {supportSession ? (
            <SupportPanel
              session={supportSession}
              onEnd={() => run(() => api.endSupportSession(supportSession.id), `Support view of ${club.name} closed.`)}
            />
          ) : (
            <button type="button" className="btn-compact" onClick={() => setShowSupport(true)}>
              <LifeBuoy size={18} aria-hidden /> Open support view
            </button>
          )}
        </section>
      </div>

      <details
        className="border-t border-slate-100 pt-1"
        open={adminsStartOpen}
        onToggle={(event) => {
          if (event.currentTarget.open && admins === null) void loadAdmins()
        }}
      >
        <summary className="disclosure-summary text-body font-semibold text-slate-800">
          Admins and invites
        </summary>
      <section aria-label={`${club.name} admins`} className="space-y-3 pb-1 pt-2">
        {admins === null ? (
          <p className="text-body text-slate-600">Loading admins…</p>
        ) : admins.length === 0 ? (
          <p className="text-body text-slate-600">No admins yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {admins.map((admin) => (
              <li key={admin.user_id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span className="text-body text-slate-800">
                  <span className="font-semibold">{admin.full_name}</span> · {admin.email}
                </span>
                <button
                  type="button"
                  className="btn-compact"
                  disabled={busy}
                  onClick={() => void act(() => api.revokeClubAdmin(club.club_id, admin.user_id), `${admin.full_name} is no longer an admin of ${club.name}.`)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {invites.length > 0 ? (
          <ul aria-label={`${club.name} owner invites`} className="divide-y divide-amber-100 rounded-xl border border-amber-200 bg-amber-50">
            {invites.map((invite) => (
              <li key={invite.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <span className="text-body text-slate-800">
                  <span className="font-semibold">{invite.email}</span> · invited {fmtDate(invite.created_at)}, waiting for sign-up
                </span>
                <button
                  type="button"
                  className="btn-compact"
                  disabled={busy}
                  onClick={() => void act(() => api.cancelClubOwnerInvite(invite.id), `The invite for ${invite.email} is cancelled.`)}
                >
                  Cancel invite
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (event: FormEvent) => {
            event.preventDefault()
            const email = adminEmail.trim()
            const ok = await act(
              () => api.inviteClubOwner(club.club_id, email),
              (result) =>
                result === 'assigned'
                  ? `${email} is now an admin of ${club.name}.`
                  : `${email} is invited. They become an admin of ${club.name} after signing up with that email and confirming it.`,
            )
            if (ok) {
              setAdminEmail('')
              await loadAdmins()
            }
          }}
        >
          <label className="block min-w-0 flex-auto basis-60">
            <span className="label">Add an admin by email</span>
            <input
              className="input min-h-12 w-full"
              type="email"
              autoComplete="off"
              value={adminEmail}
              onChange={(event) => setAdminEmail(event.target.value)}
              placeholder="name@example.com"
              aria-describedby={`admin-hint-${club.club_id}`}
              required
            />
          </label>
          <button type="submit" className="btn-primary max-sm:w-full" disabled={busy}>
            Add admin
          </button>
          <p id={`admin-hint-${club.club_id}`} className="w-full text-status text-muted">
            No account yet? They are invited, and become an admin once they sign up with this email and confirm it.
          </p>
        </form>
      </section>
      </details>

      {showSupport ? (
        <SupportDialog
          clubName={club.name}
          onClose={() => setShowSupport(false)}
          onStart={async (reason, minutes) => {
            const error = await run(
              () => api.startSupportSession(club.club_id, reason, minutes),
              `Support view of ${club.name} is open for ${minutes} minutes.`,
              { inline: true },
            )
            if (!error) setShowSupport(false)
            return error
          }}
        />
      ) : null}
    </article>
  )
}

const focusableInDialog =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

/**
 * Keyboard behaviour for the dialogs on this page: focus the first field, keep
 * Tab inside the dialog, close on Escape, and hand focus back to the button
 * that opened it. If that button is gone, focus moves to its nearest
 * `data-return-focus` area instead.
 */
function useModal<T extends HTMLElement>(onClose: () => void) {
  const dialog = useRef<HTMLDivElement>(null)
  const firstField = useRef<T>(null)
  const close = useRef(onClose)

  useEffect(() => {
    close.current = onClose
  }, [onClose])

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fallback = opener?.closest<HTMLElement>('[data-return-focus]') ?? null
    firstField.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close.current()
        return
      }
      const box = dialog.current
      if (event.key !== 'Tab' || !box) return
      const items = [...box.querySelectorAll<HTMLElement>(focusableInDialog)]
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const inside = box.contains(document.activeElement)
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (opener?.isConnected) opener.focus()
      else if (fallback?.isConnected) fallback.focus()
    }
  }, [])

  return { dialog, firstField }
}

/** A dialog's title with a close button that stays in reach while a long form scrolls under it. */
function DialogHeading({ id, onClose, children }: { id: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="sticky -top-4 z-10 -mx-4 -mt-4 flex items-center justify-between gap-2 rounded-t-[12px] border-b border-line bg-white py-1 pl-4 pr-2">
      <h2 id={id} className="min-w-0 text-heading-3 font-semibold text-ink">
        {children}
      </h2>
      <button type="button" className="grid size-12 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-ink" aria-label="Close" onClick={onClose}>
        <X size={22} aria-hidden />
      </button>
    </div>
  )
}

/** A dialog's own error line, scrolled into view because long dialogs scroll on phones. */
function DialogError({ text }: { text: string | null }) {
  const line = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (text) line.current?.scrollIntoView?.({ block: 'nearest' })
  }, [text])
  if (!text) return null
  return (
    <p ref={line} role="alert" className="rounded-xl bg-red-50 p-3 text-base font-semibold text-red-800">
      {text}
    </p>
  )
}

const supportDurations = [15, 30, 60, 120]

/** Asks why a support view is needed and for how long before opening it. */
function SupportDialog({
  clubName,
  onClose,
  onStart,
}: {
  clubName: string
  onClose: () => void
  onStart: (reason: string, minutes: number) => Promise<string | null>
}) {
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState(30)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { dialog, firstField: reasonField } = useModal<HTMLTextAreaElement>(onClose)

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 sm:items-center">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="support-title" className="card max-h-[90dvh] w-full max-w-[480px] overflow-y-auto px-4 py-4">
        <DialogHeading id="support-title" onClose={onClose}>Support view of {clubName}</DialogHeading>
        <p className="mt-3 text-body text-slate-600">
          Read-only, for a limited time. Every view is logged, and no member contact details are shown.
        </p>
        <form
          className="mt-4 space-y-3"
          onSubmit={async (event: FormEvent) => {
            event.preventDefault()
            setSaving(true)
            setError(null)
            setError(await onStart(reason, minutes))
            setSaving(false)
          }}
        >
          <label className="block">
            <span className="label">Reason</span>
            <textarea
              ref={reasonField}
              className="input min-h-24 w-full"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              minLength={10}
              maxLength={500}
              required
            />
          </label>
          <label className="block">
            <span className="label">How long</span>
            <select className="input min-h-12 w-full" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
              {supportDurations.map((value) => (
                <option key={value} value={value}>
                  {value < 60 ? `${value} minutes` : value === 60 ? '1 hour' : '2 hours'}
                </option>
              ))}
            </select>
          </label>
          <DialogError text={error} />
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary max-sm:w-full" disabled={saving} aria-busy={saving}>
              {saving ? 'Opening…' : 'Open support view'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

/** The read-only club snapshot shown while a support session is open. */
function SupportPanel({ session, onEnd }: { session: SupportSession; onEnd: () => Promise<unknown> }) {
  const [snapshot, setSnapshot] = useState<SupportSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)

  const look = useCallback(async () => {
    setError(null)
    try {
      setSnapshot(await api.supportSnapshot(session.id))
    } catch (err) {
      setError(errorText(err, 'Could not load the support view.'))
    }
  }, [session.id])

  useEffect(() => {
    void look()
  }, [look])

  return (
    <div className="space-y-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-base font-bold text-amber-950">Support view open until {fmtTime(session.expires_at)}</p>
          <p className="text-body text-amber-900">Reason: {session.reason}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary" onClick={() => void look()}>
            Refresh
          </button>
          <button type="button" className="btn-primary" onClick={() => void onEnd()}>
            End support view
          </button>
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-base font-semibold text-red-800">
          {error}
        </p>
      ) : null}
      {snapshot ? (
        <div className="space-y-3 text-body text-slate-800">
          <p>
            Members: {snapshot.members.total} ({snapshot.members.active} active, {snapshot.members.expired} expired) · Staff and
            admins: {snapshot.staff_count}
          </p>
          <p>Venues: {snapshot.venues.map((venue) => `${venue.name} (${venue.courts} courts)`).join(', ') || 'None yet'}</p>
          <div>
            <h3 className="font-bold text-slate-900">Today</h3>
            {snapshot.today.length === 0 ? (
              <p>Nothing scheduled today.</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {snapshot.today.map((block) => (
                  <li key={`${block.kind}-${block.court_name}-${block.start_at}`}>
                    {fmtTime(block.start_at)}–{fmtTime(block.end_at)} · {block.court_name} · {block.kind.replace('_', ' ')} ({block.status})
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="font-bold text-slate-900">Open inquiries</h3>
            {snapshot.open_inquiries.length === 0 ? (
              <p>No open inquiries.</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {snapshot.open_inquiries.map((inquiry) => (
                  <li key={`${inquiry.created_at}-${inquiry.subject}`}>
                    {inquiry.subject} · {inquiry.category} · {inquiry.status === 'in_progress' ? 'In progress' : 'Open'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Figure({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="order-2">{(value === 1 ? label.replace(/s$/, '') : label).toLowerCase()}</dt>
      <dd className="font-bold text-slate-900">{value}</dd>
    </div>
  )
}

function Ledger({
  clubs,
  rows,
  clubFilter,
  onFilter,
}: {
  clubs: PlatformClub[]
  rows: PlatformCommission[]
  clubFilter: string
  onFilter: (clubId: string) => void
}) {
  return (
    <div className="enter-rise space-y-4">
      <RecordedNote />
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <label className="block w-full max-w-xs">
          <span className="label">Club</span>
          <select className="input min-h-12 w-full" value={clubFilter} onChange={(event) => onFilter(event.target.value)}>
            <option value="">All clubs</option>
            {clubs.map((club) => (
              <option key={club.club_id} value={club.club_id}>
                {club.name}
              </option>
            ))}
          </select>
        </label>
        <Link to="/superadmin/fees" className="text-link inline-flex min-h-12 items-center">
          Weekly fee bills
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="card p-4 text-body text-slate-600">No platform fees recorded yet.</p>
      ) : (
        <ul className="card divide-y divide-line">
          {rows.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 px-[14px] py-[10px] text-body sm:px-[18px] lg:grid-cols-[minmax(0,1fr)_11.5rem_10.5rem_11.5rem]"
            >
              <p className="text-subtitle font-semibold text-ink wrap-anywhere">{row.club_name}</p>
              <p className="whitespace-nowrap text-right font-bold tabular-nums text-ink">Platform fee {peso(row.commission_amount)}</p>
              <p className="col-span-2 text-slate-700 wrap-anywhere lg:col-span-1 lg:col-start-1 lg:row-start-2">{row.description}</p>
              <p className="col-span-2 text-muted lg:col-span-3 lg:col-start-2 lg:row-start-2 lg:text-right">
                {fmtDateTime(row.created_at)} ·{' '}
                {row.verification_status === 'verified' ? 'Verified' : 'Recorded, not verified'}
              </p>
              <div className="col-span-2 flex flex-wrap gap-x-4 tabular-nums text-slate-700 lg:contents">
                <p className="whitespace-nowrap lg:col-start-3 lg:row-start-1 lg:text-right">Charge {peso(row.gross_amount)}</p>
                <p className="whitespace-nowrap lg:col-start-4 lg:row-start-1 lg:text-right">Club keeps {peso(row.club_net_amount)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const emptySetup: ProvisionClubInput = {
  name: '',
  slug: '',
  city: '',
  address: '',
  contact_email: '',
  contact_phone: '',
  booking_fee: DEFAULT_BOOKING_FEE,
  court_count: 2,
}

function toLinkName(name: string) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
}

/** What the set-up dialog starts with: empty, or filled in from an owner's request. */
type SetupDraft = { input: ProvisionClubInput; ownerEmail: string }
type OwnerSetupResult = 'assigned' | 'invited' | { failed: string } | null

function emptyDraft(): SetupDraft {
  return { input: emptySetup, ownerEmail: '' }
}

function draftFromRequest(request: OwnerCallRequest): SetupDraft {
  return {
    input: {
      ...emptySetup,
      name: request.club_name,
      slug: toLinkName(request.club_name),
      city: request.city,
      contact_email: request.email ?? '',
      contact_phone: request.phone ?? '',
      court_count: Math.min(Math.max(request.court_count, 1), 12),
    },
    ownerEmail: request.email ?? '',
  }
}

function setupMessage(name: string, email: string, result: OwnerSetupResult, feeError: string | null = null) {
  const main = ownerSetupMessage(name, email, result)
  return feeError ? `${main} The fee per online booking was not saved (${feeError}). Set it on the club card.` : main
}

function ownerSetupMessage(name: string, email: string, result: OwnerSetupResult) {
  if (result === 'assigned') return `${name} is set up and ${email} is its admin. Activate it when the owner is ready.`
  if (result === 'invited') {
    return `${name} is set up. ${email} becomes its admin after signing up with that email and confirming it. Then activate the club.`
  }
  if (result) return `${name} is set up, but the owner invite did not work: ${result.failed} Add the owner from the club card.`
  return `${name} is set up. Assign an admin, then activate it.`
}

const ownerEmailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function SetUpClubDialog({
  initial,
  onClose,
  onSubmit,
}: {
  initial: SetupDraft
  onClose: () => void
  onSubmit: (input: ProvisionClubInput, ownerEmail: string) => Promise<string | null>
}) {
  const [form, setForm] = useState<ProvisionClubInput>(initial.input)
  // Kept as typed, so clearing the box does not snap back to 0.
  const [feeText, setFeeText] = useState(String(initial.input.booking_fee))
  const [ownerEmail, setOwnerEmail] = useState(initial.ownerEmail)
  const [linkTouched, setLinkTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { dialog, firstField } = useModal<HTMLInputElement>(onClose)

  function update<K extends keyof ProvisionClubInput>(key: K, value: ProvisionClubInput[K]) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-4 sm:items-center">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-club-title"
        className="card max-h-[90dvh] w-full max-w-[560px] overflow-y-auto px-4 py-4"
      >
        <DialogHeading id="setup-club-title" onClose={onClose}>Set up a club</DialogHeading>
        <p className="mt-3 text-body text-slate-600">
          It starts in setup with one venue and its courts. Add an admin, then activate it.
        </p>
        <form
          className="mt-4 space-y-3"
          onSubmit={async (event: FormEvent) => {
            event.preventDefault()
            if (ownerEmail.trim() && !ownerEmailPattern.test(ownerEmail.trim())) {
              setError('Enter the owner’s email like name@example.com')
              return
            }
            setSaving(true)
            setError(null)
            if (feeText.trim() === '') {
              setError('Enter the fee per online booking in pesos. Use 0 for no fee.')
              setSaving(false)
              return
            }
            setError(await onSubmit({ ...form, booking_fee: Number(feeText), slug: form.slug || toLinkName(form.name) }, ownerEmail))
            setSaving(false)
          }}
        >
          <SetupGroup title="Club">
            <Field label="Club name">
              <input
                ref={firstField}
                className="input min-h-12 w-full"
                value={form.name}
                onChange={(event) => {
                  update('name', event.target.value)
                  if (!linkTouched) update('slug', toLinkName(event.target.value))
                }}
                required
              />
            </Field>
            <Field label="Link name" hint={`Players join at ${joinLink(form.slug || 'link-name')}`}>
              <input
                className="input min-h-12 w-full"
                value={form.slug}
                onChange={(event) => {
                  setLinkTouched(true)
                  update('slug', event.target.value.toLowerCase())
                }}
                // Browsers read this with the v flag, where a bare "-" inside [ ] is an error.
                pattern="[a-z0-9][a-z0-9\-]{1,48}[a-z0-9]"
                title="3 to 50 lowercase letters, numbers or dashes"
                required
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="City">
                <input className="input min-h-12 w-full" value={form.city} onChange={(event) => update('city', event.target.value)} />
              </Field>
              <Field label="Address">
                <input className="input min-h-12 w-full" value={form.address} onChange={(event) => update('address', event.target.value)} />
              </Field>
            </div>
          </SetupGroup>
          <SetupGroup title="Booking">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Fee per online booking (₱)">
                <input
                  className="input min-h-12 w-full"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={10000}
                  step="0.01"
                  value={feeText}
                  onChange={(event) => setFeeText(event.target.value)}
                  required
                />
              </Field>
              <Field label="Courts">
                <input
                  className="input min-h-12 w-full"
                  type="number"
                  min={1}
                  max={12}
                  value={form.court_count}
                  onChange={(event) => update('court_count', Number(event.target.value))}
                  required
                />
              </Field>
            </div>
          </SetupGroup>
          <SetupGroup title="Contact">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Contact email">
                <input
                  className="input min-h-12 w-full"
                  type="email"
                  value={form.contact_email}
                  onChange={(event) => update('contact_email', event.target.value)}
                />
              </Field>
              <Field label="Contact phone">
                <input
                  className="input min-h-12 w-full"
                  type="tel"
                  value={form.contact_phone}
                  onChange={(event) => update('contact_phone', event.target.value)}
                />
              </Field>
            </div>
            <Field
              label="Owner’s email (optional)"
              hint="They become the club’s admin once they sign up with this email and confirm it. If they already have an account, they become admin now."
            >
              <input
                className="input min-h-12 w-full"
                type="email"
                autoComplete="off"
                value={ownerEmail}
                onChange={(event) => setOwnerEmail(event.target.value)}
              />
            </Field>
          </SetupGroup>
          <DialogError text={error} />
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary max-sm:w-full" disabled={saving} aria-busy={saving}>
              {saving ? 'Setting up…' : 'Set up club'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function SetupGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <legend className="float-left mb-2 w-full text-title font-semibold text-ink">{title}</legend>
      <div className="clear-both space-y-3">{children}</div>
    </fieldset>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  // The hint sits outside the label so the field's accessible name stays short.
  return (
    <div>
      <label className="block">
        <span className="label">{label}</span>
        {children}
      </label>
      {hint ? <p className="mt-1 text-status text-muted wrap-anywhere">{hint}</p> : null}
    </div>
  )
}

const requestFilters: { value: OwnerCallStatus | 'all'; label: string }[] = [
  { value: 'new', label: 'New' },
  { value: 'called', label: 'Called' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
]

const requestStatusLabel: Record<OwnerCallStatus, string> = { new: 'New', called: 'Called', closed: 'Closed' }
const requestStatusStyle: Record<OwnerCallStatus, string> = {
  new: 'pill-warn',
  called: 'pill-brand',
  closed: 'pill-muted',
}

/** Court owners who asked for a call. Contact details stay on this screen; the audit log keeps ids only. */
function OwnerRequests({
  rows,
  run,
  onSetUp,
}: {
  rows: OwnerCallRequest[] | null
  run: Run
  onSetUp: (request: OwnerCallRequest) => void
}) {
  const [filter, setFilter] = useState<OwnerCallStatus | 'all'>('new')
  if (rows === null) {
    return (
      <p role="alert" className="rounded-2xl bg-red-50 p-4 text-base font-semibold text-red-800">
        Owner requests could not load. Try Refresh.
      </p>
    )
  }
  const shown = rows.filter((row) => filter === 'all' || row.status === filter)
  const count = (value: OwnerCallStatus | 'all') => (value === 'all' ? rows.length : rows.filter((row) => row.status === value).length)
  return (
    <div className="enter-rise space-y-4">
      <p className="text-body text-slate-600">
        Court owners who asked us to call about listing their club. Call them, then set up their club from here.
      </p>
      <div role="group" aria-label="Show requests" className="segmented">
        {requestFilters.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={filter === option.value}
            onClick={() => setFilter(option.value)}
          >
            {option.label} ({count(option.value)})
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="text-body text-slate-600">{filter === 'new' ? 'No new requests.' : 'No requests here.'}</p>
      ) : (
        <ul className="space-y-3">
          {shown.map((request) => (
            <OwnerRequestCard key={request.id} request={request} run={run} onSetUp={onSetUp} />
          ))}
        </ul>
      )}
    </div>
  )
}

function OwnerRequestCard({
  request,
  run,
  onSetUp,
}: {
  request: OwnerCallRequest
  run: Run
  onSetUp: (request: OwnerCallRequest) => void
}) {
  const [busy, setBusy] = useState(false)

  async function setStatus(status: OwnerCallStatus, success: string) {
    setBusy(true)
    await run(() => api.setOwnerCallStatus(request.id, status), success)
    setBusy(false)
  }

  const handled = request.handled_at
    ? ` · ${requestStatusLabel[request.status]} ${fmtDateTime(request.handled_at)}${request.handled_by_email ? ` by ${request.handled_by_email}` : ''}`
    : ''

  return (
    <li className="card px-[14px] py-[12px] sm:px-[18px]">
      <article aria-labelledby={`request-${request.id}`} className="space-y-2">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id={`request-${request.id}`} className="text-subtitle font-bold text-slate-900">
              {request.club_name}
            </h2>
            <p className="text-body text-slate-600">
              {request.city} · {request.court_count === 1 ? '1 court' : `${request.court_count} courts`}
            </p>
          </div>
          <span className={`pill ${requestStatusStyle[request.status]}`}>
            {requestStatusLabel[request.status]}
          </span>
        </header>
        <dl className="grid grid-cols-1 gap-2 text-body sm:grid-cols-2">
          <div>
            <dt className="font-semibold text-slate-600">Owner</dt>
            <dd className="text-slate-900">{request.full_name}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-600">Call on</dt>
            <dd className="text-slate-900">
              {callDayLabel(request.preferred_date)}, {ownerCallTimeLabel(request.preferred_time).toLowerCase()}
            </dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-2">
          {request.phone ? (
            <a href={`tel:${request.phone.replace(/[^\d+]/g, '')}`} className="btn-secondary">
              <Phone size={18} aria-hidden /> {request.phone}
            </a>
          ) : null}
          {request.email ? (
            <a href={`mailto:${request.email}`} className="btn-secondary break-all">
              <Mail size={18} aria-hidden /> {request.email}
            </a>
          ) : null}
        </div>
        {request.message ? (
          <p className="whitespace-pre-line rounded-xl bg-slate-50 p-3 text-body text-slate-700">{request.message}</p>
        ) : null}
        <p className="text-body text-muted">
          Received {fmtDateTime(request.created_at)}
          {handled}
        </p>
        <div className="flex flex-wrap gap-2">
          {request.status === 'new' ? (
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void setStatus('called', `Marked ${request.club_name} as called.`)}
            >
              Mark as called
            </button>
          ) : null}
          <button type="button" className="btn-secondary" onClick={() => onSetUp(request)}>
            <Plus size={18} aria-hidden /> Set up this club
          </button>
          {request.status === 'closed' ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void setStatus('new', `Reopened the request from ${request.club_name}.`)}
            >
              Reopen
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void setStatus('closed', `Closed the request from ${request.club_name}.`)}
            >
              Close
            </button>
          )}
        </div>
      </article>
    </li>
  )
}
