import type { ReactNode } from 'react'
import { formatPointRatio } from '../types'

export interface StandingsTableRow {
  key: string
  rank: number
  label: ReactNode
  wins: number
  losses: number
  pointsFor: number
  pointsAgainst: number
  scoreDiff: number
  pointRatio?: number | null
  highlighted?: boolean
  onSelect?: () => void
  selectLabel?: string
  trailingCells?: ReactNode
}

function rankBadgeClass(rank: number, dark: boolean) {
  if (rank === 1) return dark ? 'bg-amber-400 text-amber-950' : 'bg-amber-100 text-amber-900'
  if (rank === 2) return dark ? 'bg-slate-200 text-slate-900' : 'bg-slate-200 text-slate-800'
  if (rank === 3) return dark ? 'bg-orange-300 text-orange-950' : 'bg-orange-100 text-orange-900'
  return dark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-slate-700'
}

function signed(value: number) {
  return value > 0 ? `+${value}` : String(value)
}

/**
 * Shared running ranking summary table with the exact client-confirmed column sequence:
 * Rank | Player/Team | Wins | Losses | Scored | Allowed | Diff | Ratio
 * Plus optional trailing columns (e.g. Streak / Status on Rally Runner).
 */
export function StandingsTable({
  rows,
  entityHeader = 'Player',
  tone = 'light',
  caption,
  trailingHeaders,
  emptyMessage = 'No rankings yet.',
}: {
  rows: StandingsTableRow[]
  entityHeader?: string
  tone?: 'light' | 'dark'
  caption?: string
  trailingHeaders?: ReactNode
  emptyMessage?: string
}) {
  const dark = tone === 'dark'

  if (rows.length === 0) {
    return (
      <p className={`p-4 text-body ${dark ? 'text-slate-300' : 'text-muted'}`}>
        {emptyMessage}
      </p>
    )
  }

  const headText = dark ? 'text-slate-300' : 'text-muted'
  const divider = dark ? 'divide-slate-800' : 'divide-line'
  const border = dark ? 'border-slate-800' : 'border-line'
  const cellText = dark ? 'text-slate-200' : 'text-ink'

  return (
    <div className="overflow-x-auto">
      <table className={`w-full border-collapse text-left text-body ${dark ? 'text-white' : 'text-ink'}`}>
        {caption ? <caption className="sr-only">{caption}</caption> : null}
        <thead>
          <tr className={`border-b ${border} ${headText}`}>
            <th scope="col" className="py-2.5 pl-3 pr-2 font-semibold whitespace-nowrap">#</th>
            <th scope="col" className="py-2.5 px-2 font-semibold whitespace-nowrap min-w-[140px]">{entityHeader}</th>
            <th scope="col" className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Wins</th>
            <th scope="col" className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Losses</th>
            <th scope="col" className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Scored</th>
            <th scope="col" className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Allowed</th>
            <th scope="col" className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">Diff</th>
            <th scope="col" className={`py-2.5 pl-2 font-semibold text-right whitespace-nowrap ${trailingHeaders ? 'pr-2' : 'pr-3'}`}>Ratio</th>
            {trailingHeaders}
          </tr>
        </thead>
        <tbody className={`divide-y ${divider}`}>
          {rows.map((row) => {
            const rowBg = row.highlighted
              ? (dark ? 'bg-slate-800/80' : 'bg-brand-50')
              : ''
            const ratioText = formatPointRatio(row.pointsFor, row.pointsAgainst, row.pointRatio)
            return (
              <tr key={row.key} className={rowBg}>
                <td className="py-2.5 pl-3 pr-2 align-middle whitespace-nowrap">
                  <span className={`play-rank inline-block ${rankBadgeClass(row.rank, dark)}`}>
                    #{row.rank}
                  </span>
                </td>
                <td className="py-2.5 px-2 align-middle">
                  {row.onSelect ? (
                    <button
                      type="button"
                      onClick={row.onSelect}
                      aria-label={row.selectLabel}
                      className={`control-feedback flex min-h-12 w-full items-center gap-2 rounded-lg text-left ${dark ? 'text-white hover:bg-slate-800/60' : 'text-ink hover:bg-slate-50'}`}
                    >
                      {row.label}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">{row.label}</div>
                  )}
                </td>
                <td className={`py-2.5 px-2 text-right align-middle font-bold tabular-nums whitespace-nowrap ${cellText}`}>
                  {row.wins}
                </td>
                <td className={`py-2.5 px-2 text-right align-middle tabular-nums whitespace-nowrap ${headText}`}>
                  {row.losses}
                </td>
                <td className={`py-2.5 px-2 text-right align-middle tabular-nums whitespace-nowrap ${cellText}`}>
                  {row.pointsFor}
                </td>
                <td className={`py-2.5 px-2 text-right align-middle tabular-nums whitespace-nowrap ${headText}`}>
                  {row.pointsAgainst}
                </td>
                <td className={`py-2.5 px-2 text-right align-middle font-semibold tabular-nums whitespace-nowrap ${
                  row.scoreDiff > 0
                    ? (dark ? 'text-emerald-300' : 'text-ok')
                    : cellText
                }`}>
                  {signed(row.scoreDiff)}
                </td>
                <td className={`py-2.5 pl-2 text-right align-middle font-bold tabular-nums whitespace-nowrap ${
                  trailingHeaders ? 'pr-2' : 'pr-3'
                } ${dark ? 'text-brand-200' : 'text-brand-800'}`}>
                  {ratioText}
                </td>
                {row.trailingCells}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
