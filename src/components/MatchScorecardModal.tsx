import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, Printer, X } from 'lucide-react'
import { useModalDialog } from '../lib/useModalDialog'
import type { TournamentMatch } from '../types'

function teamText(match: TournamentMatch, side: 'a' | 'b'): string {
  const players = side === 'a' ? match.team_a_players : match.team_b_players
  const name = side === 'a' ? match.team_a_name : match.team_b_name
  if (name) return name
  if (players?.length) return players.map((p) => p.nickname || p.full_name).join(' / ')
  return side === 'a' ? 'Team A' : 'Team B'
}

/**
 * Printable and shareable tournament match scorecard modal.
 */
export function MatchScorecardModal({
  open,
  match,
  tournamentTitle,
  onClose,
}: {
  open: boolean
  match: TournamentMatch | null
  tournamentTitle?: string
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useModalDialog(open, {
    dialogRef,
    initialFocusRef: closeRef,
    onEscape: onClose,
    lockScroll: true,
  })

  if (!open || !match) return null

  const teamA = teamText(match, 'a')
  const teamB = teamText(match, 'b')
  const sets = match.set_scores ?? []
  const scoreSummary = sets.length > 0
    ? sets.map((s) => `${s.a}-${s.b}`).join(', ')
    : `${match.score_a ?? 0}-${match.score_b ?? 0}`

  async function copyResult() {
    const winner = match!.winner_side === 'a' ? teamA : match!.winner_side === 'b' ? teamB : 'In progress'
    const text = [
      tournamentTitle ? `${tournamentTitle} · ${match!.round_label}` : match!.round_label,
      `${teamA} vs ${teamB}`,
      `Score: ${scoreSummary}${match!.is_walkover ? ' (Walkover)' : ''}`,
      match!.winner_side ? `Winner: ${winner}` : 'Status: Playing',
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setCopied(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="scorecard-modal-title"
        tabIndex={-1}
        className="play-dialog rounded-t-3xl sm:rounded-2xl max-w-md"
      >
        <div className="play-dialog-head">
          <div>
            <h2 id="scorecard-modal-title" className="text-title font-bold text-ink">Match scorecard</h2>
            <p className="text-body text-muted">
              {tournamentTitle ? `${tournamentTitle} · ` : ''}{match.round_label}
              {match.court_name ? ` · ${match.court_name}` : ''}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close scorecard"
            className="control-feedback inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>

        <div className="play-dialog-body space-y-4">
          <div className="rounded-2xl border-2 border-line bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className={`text-subtitle ${match.winner_side === 'a' ? 'font-bold text-brand-800' : 'font-semibold text-ink'}`}>
                {match.team_a_seed != null ? `#${match.team_a_seed} ` : ''}{teamA}
              </span>
              <span className="text-heading-2 font-bold tabular-nums">{match.score_a ?? 0}</span>
            </div>
            <div className="border-t border-line pt-3 flex items-center justify-between gap-3">
              <span className={`text-subtitle ${match.winner_side === 'b' ? 'font-bold text-brand-800' : 'font-semibold text-ink'}`}>
                {match.team_b_seed != null ? `#${match.team_b_seed} ` : ''}{teamB}
              </span>
              <span className="text-heading-2 font-bold tabular-nums">{match.score_b ?? 0}</span>
            </div>
            {sets.length > 0 ? (
              <div className="border-t border-line pt-2 flex flex-wrap gap-2 text-body text-muted tabular-nums">
                {sets.map((s, idx) => (
                  <span key={idx} className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-ink">
                    Set {idx + 1}: {s.a}–{s.b}
                  </span>
                ))}
              </div>
            ) : null}
            {match.is_walkover ? (
              <span className="pill pill-warn">Walkover</span>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2 print:hidden">
            <button type="button" onClick={() => void copyResult()} className="btn-primary flex-1 min-h-12">
              {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
              {copied ? 'Copied' : 'Copy result'}
            </button>
            <button type="button" onClick={() => window.print()} className="btn-secondary min-h-12">
              <Printer size={16} aria-hidden /> Print
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
