import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Building2, Coins, Landmark, MapPin, PhoneCall, ReceiptText, Trophy } from 'lucide-react'
import { LoadingShapes, SkeletonBlock } from '../components/Skeleton'
import {
  BarChart,
  DownloadCsvButton,
  FactList,
  FigureGrid,
  FigureGridLoading,
  Meter,
  PeriodNotice,
  PeriodSwitch,
  Section,
  SortableTable,
  StackedBar,
  StatCard,
  type Tone,
} from '../components/dashboard'
import { api } from '../lib/api'
import {
  formatPhShortTime,
  parseAnalyticsSelection,
  periodDescription,
  rangeLabel,
  selectionToSearchParams,
  type PlatformAnalytics,
} from '../lib/analytics'
import { platformAnalyticsCsv, platformAnalyticsFilename } from '../lib/analyticsCsv'
import { downloadCsv } from '../lib/csv'
import { useFeeLoad } from '../lib/useFeeLoad'
import type { ClubStatus, OwnerCallStatus } from '../types'
import { peso } from '../types'

const clubStatusLabel: Record<ClubStatus, string> = { active: 'Active', provisioning: 'In setup', suspended: 'Suspended' }
const clubStatusTone: Record<ClubStatus, Tone> = { active: 'ok', provisioning: 'warn', suspended: 'muted' }
const requestStatusLabel: Record<OwnerCallStatus, string> = { new: 'Waiting for a call', called: 'Called', closed: 'Closed' }
const requestStatusTone: Record<OwnerCallStatus, Tone> = { new: 'warn', called: 'brand', closed: 'muted' }

function shortDay(day: string) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function count(n: number) {
  return n.toLocaleString('en-PH')
}

function Loading() {
  return (
    <LoadingShapes label="Loading platform analytics…">
      <div className="space-y-4" aria-hidden>
        <FigureGridLoading cards={[true, true, false, false]} chart />
        <SkeletonBlock className="h-64 w-full rounded-[12px]!" />
      </div>
    </LoadingShapes>
  )
}

/**
 * Platform-wide figures over a period. Built only from the audited platform
 * functions, and only from totals: no member, player or contact details.
 */
export function PlatformAnalyticsView({ refreshKey = 0 }: { refreshKey?: number }) {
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
  const read = useCallback(() => api.platformAnalytics(selection), [selection])
  const load = useFeeLoad(read, refreshKey)
  const { data, loading } = load

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PeriodSwitch
          value={selection}
          onChange={(next) => setParams((current) => selectionToSearchParams(next, current), { replace: true })}
          rangeText={data ? rangeLabel(data.period) : undefined}
          comparisonText={data ? `Compared with ${rangeLabel(data.previous_period)}` : undefined}
        />
        <DownloadCsvButton
          disabled={!data || loading}
          onDownload={() => {
            if (data) downloadCsv(platformAnalyticsFilename(data), platformAnalyticsCsv(data))
          }}
        />
      </div>
      <PeriodNotice load={load} periodLabel={periodDescription(selection)} />
      {!data ? (
        loading ? <Loading /> : null
      ) : (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          <Figures data={data} />
        </div>
      )}
    </div>
  )
}

function Figures({ data }: { data: PlatformAnalytics }) {
  const { current: cur, previous: prev, by_day: days } = data
  const isHourly = data.period.kind === '24h' && Array.isArray(data.by_hour) && data.by_hour.length > 0
  const series = <K extends 'commission' | 'gross' | 'new_clubs' | 'requests'>(key: K) =>
    isHourly ? data.by_hour!.map((hour) => hour[key]) : days.map((day) => day[key])
  const points = (key: 'commission' | 'gross') =>
    isHourly
      ? data.by_hour!.map((hour) => ({ key: hour.hour_start, label: formatPhShortTime(hour.hour_start), value: hour[key] }))
      : days.map((day) => ({ key: day.day, label: shortDay(day.day), value: day[key] }))
  const topGross = data.top_clubs[0]?.gross ?? 0
  const incompleteNotes = data.incomplete_notes?.length
    ? data.incomplete_notes
    : data.ledger_capped
      ? ['Showing the latest 1,000 ledger lines, so the earliest days of this period may be missing.']
      : []

  return (
    <>
      <p className="text-body text-slate-600">
        Figures come from charges the clubs recorded. Players pay the clubs directly, so this is not collected money.
      </p>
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
          label="Platform fees recorded"
          wide
          value={peso(cur.commission)}
          icon={Landmark}
          tone="ok"
          current={cur.commission}
          previous={prev.commission}
          series={series('commission')}
        />
        <StatCard
          label="Court charges recorded"
          wide
          value={peso(cur.gross)}
          icon={Coins}
          current={cur.gross}
          previous={prev.gross}
          series={series('gross')}
        />
        <StatCard
          label="New clubs"
          value={count(cur.new_clubs)}
          icon={Building2}
          tone="ink"
          current={cur.new_clubs}
          previous={prev.new_clubs}
          series={series('new_clubs')}
        />
        <StatCard
          label="Owner requests"
          value={count(cur.requests)}
          icon={PhoneCall}
          tone="warn"
          current={cur.requests}
          previous={prev.requests}
          series={series('requests')}
        />
      </FigureGrid>

      <Section title={isHourly ? 'Platform fees per hour' : 'Platform fees per day'} icon={Landmark} id="commission-per-day">
        <BarChart
          label={isHourly ? 'Platform fees per hour' : 'Platform fees per day'}
          points={points('commission')}
          format={peso}
          tone="ok"
        />
      </Section>

      <Section title={isHourly ? 'Court charges per hour' : 'Court charges per day'} icon={ReceiptText} id="charges-per-day">
        <BarChart
          label={isHourly ? 'Court charges per hour' : 'Court charges per day'}
          points={points('gross')}
          format={peso}
        />
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Top clubs" description="By court charges recorded in this period." icon={Trophy} id="top-clubs">
          {data.top_clubs.length === 0 ? (
            <p className="text-body text-muted">No charges recorded in this period.</p>
          ) : (
            <div className="space-y-4">
              {data.top_clubs.slice(0, 8).map((club) => (
                <Meter
                  key={club.club_id}
                  label={club.name}
                  value={club.gross}
                  max={topGross || 1}
                  detail={`${peso(club.gross)} · fees ${peso(club.commission)}`}
                />
              ))}
            </div>
          )}
        </Section>

        <Section title="Clubs" icon={Building2} id="clubs-by-status">
          <StackedBar
            label="Clubs by status"
            segments={data.clubs_by_status.map((row) => ({
              key: row.status,
              label: clubStatusLabel[row.status],
              value: row.count,
              tone: clubStatusTone[row.status],
            }))}
            format={count}
          />
        </Section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Owner requests" description="Requests received in this period, by where they stand now." icon={PhoneCall} id="request-funnel">
          <StackedBar
            label="Owner requests by status"
            segments={data.requests_by_status.map((row) => ({
              key: row.status,
              label: requestStatusLabel[row.status],
              value: row.count,
              tone: requestStatusTone[row.status],
            }))}
            format={count}
          />
        </Section>

        <Section title="Where requests come from" icon={MapPin} id="request-cities">
          {data.requests_by_city.length === 0 ? (
            <p className="text-body text-muted">No owner requests in this period.</p>
          ) : (
            <FactList facts={data.requests_by_city.slice(0, 10).map((row) => ({ label: row.city, value: count(row.count) }))} />
          )}
        </Section>
      </div>

      {data.top_clubs.length > 0 ? (
        <Section title="Every club this period" icon={Coins} id="club-table">
          <SortableTable
            caption="Court charges and platform fees per club in this period"
            rows={data.top_clubs}
            rowKey={(club) => club.club_id}
            initialSort={{ key: 'gross', dir: 'desc' }}
            columns={[
              { key: 'name', header: 'Club', render: (club) => <span className="font-semibold text-ink">{club.name}</span>, sortValue: (club) => club.name },
              { key: 'lines', header: 'Charges', align: 'right', render: (club) => count(club.lines), sortValue: (club) => club.lines },
              { key: 'gross', header: 'Court charges', align: 'right', render: (club) => peso(club.gross), sortValue: (club) => club.gross },
              { key: 'commission', header: 'Platform fees', align: 'right', render: (club) => peso(club.commission), sortValue: (club) => club.commission },
            ]}
          />
        </Section>
      ) : null}
    </>
  )
}
