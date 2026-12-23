import { useCallback, useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  BarChart3,
  CalendarClock,
  CalendarDays,
  CalendarX2,
  Coins,
  Flame,
  GraduationCap,
  Landmark,
  MapPin,
  PieChart,
  Receipt,
  Users,
} from 'lucide-react'
import { AppHeader, AppShell, SignOutButton } from '../components/Shell'
import { BackButton } from '../components/BackButton'
import { LoadingShapes, SkeletonBlock } from '../components/Skeleton'
import {
  BarChart,
  DownloadCsvButton,
  FactList,
  FigureGrid,
  FigureGridLoading,
  HeatGrid,
  Meter,
  PeriodNotice,
  PeriodSwitch,
  Section,
  StackedBar,
  StatCard,
  type Tone,
} from '../components/dashboard'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import {
  WEEKDAY_SHORT,
  bookingStatusLabel,
  formatPhShortTime,
  occupancyPct,
  parseAnalyticsSelection,
  periodDescription,
  rangeLabel,
  selectionToSearchParams,
  txTypeLabel,
  type ClubAnalytics,
} from '../lib/analytics'
import { clubAnalyticsCsv, clubAnalyticsFilename } from '../lib/analyticsCsv'
import { downloadCsv } from '../lib/csv'
import { useFeeLoad } from '../lib/useFeeLoad'
import { isDemoMode } from '../lib/supabase'
import type { BookingStatus, TxType } from '../types'
import { hourLabel, peso } from '../types'

const typeTone: Record<TxType, Tone> = {
  booking: 'brand',
  court_rental: 'ink',
  extension: 'muted',
  membership: 'ok',
  walk_in: 'warn',
  other: 'danger',
}

const statusTone: Record<BookingStatus, Tone> = {
  confirmed: 'brand',
  completed: 'ok',
  pending_payment: 'warn',
  cancelled: 'muted',
  no_show: 'danger',
}

/** "18 Nov" for chart labels. */
function shortDay(day: string) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function hours(n: number) {
  return n === 1 ? '1 hour' : `${n.toLocaleString('en-PH')} hours`
}

function AnalyticsLoading() {
  return (
    <LoadingShapes label="Loading analytics…">
      <div className="space-y-4" aria-hidden>
        <FigureGridLoading cards={[true, false, false, true, false, false, true]} chart />
        <SkeletonBlock className="h-64 w-full rounded-[12px]!" />
      </div>
    </LoadingShapes>
  )
}

export function AdminAnalytics() {
  const { activeClub } = useAuth()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const rawPeriod = params.get('period')
  const rawFrom = params.get('from')
  const rawTo = params.get('to')
  const selection = useMemo(() => {
    const query = new URLSearchParams()
    if (rawPeriod) query.set('period', rawPeriod)
    if (rawFrom) query.set('from', rawFrom)
    if (rawTo) query.set('to', rawTo)
    return parseAnalyticsSelection(query)
  }, [rawPeriod, rawFrom, rawTo])

  // Each selection is its own read, so a late answer or the old period's figures never show under a new one.
  const read = useCallback(() => api.clubAnalytics(selection), [selection])
  const load = useFeeLoad(read)
  const { data, loading } = load

  const chargesWord = isDemoMode ? 'Revenue' : 'Recorded charges'

  return (
    <AppShell role="admin">
      <AppHeader
        title="Analytics"
        subtitle={activeClub?.name}
        left={
          // Phones reach Analytics from Home; the desktop menu lists it, so Back is phone-only.
          <span className="md:hidden">
            <BackButton onClick={() => navigate('/admin')} />
          </span>
        }
        right={<SignOutButton />}
      />
      <main className="safe-bottom space-y-5 px-4 pt-4">
        <div className="enter-rise flex flex-wrap items-start justify-between gap-3">
          <PeriodSwitch
            value={selection}
            onChange={(next) => setParams((current) => selectionToSearchParams(next, current), { replace: true })}
            rangeText={data ? rangeLabel(data.period) : undefined}
            comparisonText={data ? `Compared with ${rangeLabel(data.previous_period)}` : undefined}
          />
          <DownloadCsvButton
            disabled={!data || loading}
            onDownload={() => {
              if (data) downloadCsv(clubAnalyticsFilename(data), clubAnalyticsCsv(data, activeClub?.name))
            }}
          />
        </div>

        <PeriodNotice load={load} periodLabel={periodDescription(selection)} />

        {!data ? (
          loading ? <AnalyticsLoading /> : null
        ) : (
          <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            <ClubFigures data={data} chargesWord={chargesWord} />
          </div>
        )}
      </main>
    </AppShell>
  )
}

function ClubFigures({ data, chargesWord }: { data: ClubAnalytics; chargesWord: string }) {
  const { current: cur, previous: prev, by_day: days } = data
  const isHourly = data.period.kind === '24h' && Array.isArray(data.by_hour) && data.by_hour.length > 0
  const occupancy = occupancyPct(cur.hours, cur.open_hours)
  const previousOccupancy = occupancyPct(prev.hours, prev.open_hours)
  const series = <K extends 'charges' | 'hours' | 'bookings' | 'new_members' | 'cancellations'>(key: K) =>
    isHourly ? data.by_hour!.map((hour) => hour[key]) : days.map((day) => day[key])
  const chartPoints = isHourly
    ? data.by_hour!.map((hour) => ({ key: hour.hour_start, label: formatPhShortTime(hour.hour_start), value: hour.charges }))
    : days.map((day) => ({ key: day.day, label: shortDay(day.day), value: day.charges }))
  const totalSplit = data.payment_split.online + data.payment_split.desk
  const incompleteNotes = data.incomplete_notes ?? []

  return (
    <>
      {!isDemoMode ? (
        <p className="text-body text-slate-600">
          Figures come from charges and bookings the club recorded. Players pay the club directly; the platform collects no
          money.
          {data.source === 'browser' ? ' Added up on this device from the latest records.' : ''}
        </p>
      ) : null}

      {incompleteNotes.length > 0 ? (
        <div role="status" className="rounded-2xl bg-amber-50 p-4 text-body font-semibold text-amber-900">
          <p>This report is built on incomplete data:</p>
          <ul className="mt-1 list-disc pl-5 font-normal">
            {incompleteNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <FigureGrid label="Period figures">
        <StatCard
          label={chargesWord}
          wide
          value={peso(cur.charges)}
          icon={Coins}
          tone="ok"
          current={cur.charges}
          previous={prev.charges}
          series={series('charges')}
        />
        <StatCard
          label="Court hours booked"
          value={cur.hours.toLocaleString('en-PH')}
          icon={CalendarDays}
          current={cur.hours}
          previous={prev.hours}
          series={series('hours')}
          sub={cur.open_hours > 0 ? `${occupancy}% of open court hours (was ${previousOccupancy}%)` : undefined}
        />
        <StatCard
          label="Bookings"
          value={cur.bookings.toLocaleString('en-PH')}
          icon={BarChart3}
          current={cur.bookings}
          previous={prev.bookings}
          series={series('bookings')}
        />
        <StatCard
          label="Average booking"
          wide
          value={peso(cur.avg_booking)}
          icon={Receipt}
          tone="ink"
          current={cur.avg_booking}
          previous={prev.avg_booking}
        />
        <StatCard
          label="New members"
          value={cur.new_members.toLocaleString('en-PH')}
          icon={Users}
          tone="ok"
          current={cur.new_members}
          previous={prev.new_members}
          series={series('new_members')}
          sub={`${cur.new_players.toLocaleString('en-PH')} new players without a membership`}
        />
        <StatCard
          label="Cancelled and no-shows"
          value={cur.cancellations.toLocaleString('en-PH')}
          icon={CalendarX2}
          tone="danger"
          current={cur.cancellations}
          previous={prev.cancellations}
          goodWhen="down"
          series={series('cancellations')}
        />
        <StatCard
          label="Platform fees recorded"
          wide
          value={peso(cur.commission)}
          icon={Landmark}
          tone="muted"
          current={cur.commission}
          previous={prev.commission}
          sub="The fee per online booking, recorded with each charge"
        />
        {data.coaching ? (
          <StatCard
            label="Coach requests"
            wide
            value={data.coaching.requests.toLocaleString('en-PH')}
            icon={GraduationCap}
            tone="brand"
            current={data.coaching.requests}
            previous={data.coaching.previous_requests}
            sub={`${data.coaching.accepted.toLocaleString('en-PH')} accepted`}
          />
        ) : null}
      </FigureGrid>

      <Section title={isHourly ? `${chargesWord} per hour` : `${chargesWord} per day`} icon={Coins} id="charges-per-day">
        <BarChart
          label={isHourly ? `${chargesWord} per hour` : `${chargesWord} per day`}
          points={chartPoints}
          format={peso}
          tone="ok"
        />
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title={`${chargesWord} by type`} icon={PieChart} id="charges-by-type">
          <StackedBar
            label={`${chargesWord} by type`}
            segments={data.charges_by_type.map((row) => ({ key: row.type, label: txTypeLabel[row.type], value: row.amount, tone: typeTone[row.type] }))}
            format={peso}
          />
          {data.charges_by_venue.length > 1 ? (
            <div className="mt-5">
              <h3 className="mb-1 flex items-center gap-2 text-body font-semibold text-slate-600">
                <MapPin size={16} aria-hidden /> By location
              </h3>
              <FactList facts={data.charges_by_venue.map((row) => ({ label: row.name, value: peso(row.amount) }))} />
            </div>
          ) : null}
        </Section>

        <Section title="Bookings" icon={CalendarClock} id="booking-mix">
          <StackedBar
            label="Bookings by status"
            segments={data.bookings_by_status.map((row) => ({
              key: row.status,
              label: bookingStatusLabel[row.status],
              value: row.count,
              tone: statusTone[row.status],
            }))}
            format={(n) => n.toLocaleString('en-PH')}
          />
          <div className="mt-5">
            <FactList
              facts={[
                { label: 'Paid online', value: data.payment_split.online, strong: true },
                { label: 'Booked at the desk', value: data.payment_split.desk, strong: true },
                {
                  label: 'Share paid online',
                  value: totalSplit ? `${Math.round((data.payment_split.online / totalSplit) * 100)}%` : '—',
                  indent: true,
                },
              ]}
            />
          </div>
        </Section>
      </div>

      <Section
        title="Busiest hours"
        description="Booked court hours by day of the week and time of day, Philippine time."
        icon={Flame}
        id="busiest-hours"
      >
        <HeatGrid
          label="Busiest hours"
          grid={data.busy_hours}
          rowLabels={[...WEEKDAY_SHORT]}
          colLabels={Array.from({ length: 24 }, (_, hour) => hourLabel(hour).replace(':00', ''))}
          format={(n) => (n === 1 ? '1 booking' : `${n} bookings`)}
        />
      </Section>

      <Section
        title="Court use"
        description="Booked hours against the hours each court was open in this period."
        icon={BarChart3}
        id="court-use"
      >
        {data.courts.length === 0 ? (
          <p className="text-body text-muted">No courts yet.</p>
        ) : (
          <div className="space-y-4">
            {data.courts.map((court) => (
              <Meter
                key={court.court_id}
                label={court.venue_name ? `${court.name} · ${court.venue_name}` : court.name}
                value={court.hours}
                max={court.open_hours || 1}
                detail={court.open_hours ? `${hours(court.hours)} · ${occupancyPct(court.hours, court.open_hours)}%` : 'Out of service'}
                tone={court.open_hours ? 'brand' : 'muted'}
              />
            ))}
          </div>
        )}
      </Section>
    </>
  )
}
