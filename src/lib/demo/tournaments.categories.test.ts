import { beforeEach, describe, expect, it } from 'vitest'
import { setActiveClubId, setPlatformScopeClubId } from '../clubContext'
import { demoStore } from '../demoStore'

describe('nested tournament categories, guardrails, audited reset, and idempotent progression', () => {
  beforeEach(() => {
    demoStore.reset()
    setActiveClubId(null)
    setPlatformScopeClubId(null)
    demoStore.login('admin@brinely.info', 'admin123')
  })

  it('creates nested categories -> divisions and filters public views by published divisions', () => {
    const created = demoStore.createTournamentEvent({
      title: 'City Championship 2027',
      divisions: [
        {
          category_name: "Men's Doubles",
          category_description: '2v2 men brackets by skill tier',
          division_label: '3.0 Beginner',
          format: 'pools_knockout',
          team_size: 2,
          team_mode: 'fixed',
          pool_count: 2,
          qualifiers_per_pool: 2,
          has_third_place: true,
          is_published: true,
        },
        {
          category_name: "Men's Doubles",
          division_label: '4.0+ Open',
          format: 'single_elimination',
          team_size: 2,
          team_mode: 'fixed',
          is_published: true,
        },
        {
          category_name: 'Mixed Doubles',
          division_label: 'Draft 3.5',
          format: 'round_robin',
          team_size: 2,
          team_mode: 'fixed',
          is_published: false,
        },
      ],
    })

    expect(created.event.category_count).toBe(2)
    expect(created.categories).toHaveLength(2)
    expect(created.categories?.[0].name).toBe("Men's Doubles")
    expect(created.categories?.[0].divisions).toHaveLength(2)
    expect(created.categories?.[1].name).toBe('Mixed Doubles')
    expect(created.categories?.[1].divisions).toHaveLength(1)

    // Public view shows published category/divisions and omits unpublished-only category
    const pub = demoStore.publicTournamentEvent(created.club!.slug, created.event.id)
    expect(pub).not.toBeNull()
    expect(pub!.categories).toHaveLength(1)
    expect(pub!.categories![0].name).toBe("Men's Doubles")
    expect(pub!.categories![0].divisions).toHaveLength(2)
    expect(pub!.event.category_count).toBe(1)
  })

  it('enforces category CRUD guardrails (duplicate name, non-empty delete)', () => {
    const created = demoStore.createTournamentEvent({
      title: 'Category Guardrail Open',
      divisions: [
        { category_name: "Men's Doubles", division_label: 'Open', format: 'single_elimination', team_size: 2 },
      ],
    })
    const eventId = created.event.id
    const mdId = created.categories![0].id

    expect(() => demoStore.createEventCategory({ event_id: eventId, name: "men's doubles" })).toThrow(/already exists/i)
    expect(() => demoStore.deleteEventCategory(mdId)).toThrow(/Move or remove all divisions/i)

    const withWd = demoStore.createEventCategory({
      event_id: eventId,
      name: "Women's Doubles",
      description: '2v2 women',
    })
    const wdId = withWd.categories!.find((c) => c.name === "Women's Doubles")!.id

    const renamed = demoStore.updateEventCategory({ category_id: wdId, name: "Women's Open" })
    expect(renamed.categories!.some((c) => c.name === "Women's Open")).toBe(true)

    const deleted = demoStore.deleteEventCategory(wdId)
    expect(deleted.categories).toHaveLength(1)
  })

  it('blocks structure edits once matches have results, supports explicit audited reset without data loss, and advances stages idempotently', () => {
    const created = demoStore.createTournamentEvent({
      title: 'Progression Guardrail Cup',
      divisions: [
        {
          category_name: "Men's Doubles",
          division_label: '3.5 Intermediate',
          format: 'pools_knockout',
          team_size: 2,
          team_mode: 'fixed',
          pool_count: 2,
          qualifiers_per_pool: 2,
          has_third_place: false,
        },
      ],
    })
    const divId = created.divisions[0].id

    // Setup-time structure edit allowed
    const edited = demoStore.updateEventDivision({
      tournament_id: divId,
      has_third_place: true,
    })
    expect(edited.tournament.has_third_place).toBe(true)

    // Add 8 players -> 4 fixed teams -> start -> score 1 pool match
    let withPlayers = edited
    for (let i = 1; i <= 8; i++) {
      withPlayers = demoStore.addTournamentGuest(divId, `Player ${i}`)
    }
    const entries = withPlayers.entries ?? []
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: entries[0].entry_id, entry_2_id: entries[1].entry_id, team_name: 'Alpha' })
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: entries[2].entry_id, entry_2_id: entries[3].entry_id, team_name: 'Bravo' })
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: entries[4].entry_id, entry_2_id: entries[5].entry_id, team_name: 'Charlie' })
    demoStore.upsertTournamentTeam({ tournament_id: divId, entry_1_id: entries[6].entry_id, entry_2_id: entries[7].entry_id, team_name: 'Delta' })

    const started = demoStore.startTournament(divId)
    const firstPoolMatch = started.matches.find((m) => m.stage === 'pool' && m.status === 'ready')!
    demoStore.scoreTournamentMatch({
      tournament_id: divId,
      match_id: firstPoolMatch.id,
      winner_side: 'a',
      score_a: 11,
      score_b: 4,
    })

    // Structure edit & deletion blocked after match results
    expect(() => demoStore.updateEventDivision({ tournament_id: divId, format: 'single_elimination' }))
      .toThrow(/Cannot edit bracket structure/i)
    expect(() => demoStore.deleteEventDivision(divId))
      .toThrow(/Cannot delete a division/i)

    // Reset requires valid audit reason
    expect(() => demoStore.resetTournamentBracket({ tournament_id: divId, reason: 'x' }))
      .toThrow(/reason/i)

    // Explicit audited reset preserves all 8 entries and 4 teams and unlocks editing
    const afterReset = demoStore.resetTournamentBracket({
      tournament_id: divId,
      reason: 'Switch off bronze match before play resumes',
    })
    expect(afterReset.tournament.status).toBe('setup')
    expect(afterReset.entries).toHaveLength(8)
    expect(afterReset.teams).toHaveLength(4)
    expect(afterReset.matches).toHaveLength(0)

    const unlockedEdit = demoStore.updateEventDivision({ tournament_id: divId, has_third_place: false })
    expect(unlockedEdit.tournament.has_third_place).toBe(false)

    // Restart, finish all pool matches, then advance deterministically & idempotently
    const restarted = demoStore.startTournament(divId)
    for (const m of restarted.matches.filter((row) => row.stage === 'pool' && row.status === 'ready')) {
      demoStore.scoreTournamentMatch({
        tournament_id: divId,
        match_id: m.id,
        winner_side: 'a',
        score_a: 11,
        score_b: 6,
      })
    }

    const adv1 = demoStore.advanceTournamentStage(divId)
    const adv2 = demoStore.advanceTournamentStage(divId)
    const ko1 = adv1.matches.filter((m) => m.stage === 'main')
    const ko2 = adv2.matches.filter((m) => m.stage === 'main')
    expect(ko1.length).toBeGreaterThanOrEqual(3)
    expect(ko2.length).toBe(ko1.length)

    // Score knockout matches to completion -> automatic advancement & champion
    let current = adv2
    for (let guard = 0; guard < 10; guard++) {
      const next = current.matches.find((m) => m.stage === 'main' && m.status === 'ready')
      if (!next) break
      current = demoStore.scoreTournamentMatch({
        tournament_id: divId,
        match_id: next.id,
        winner_side: 'a',
        score_a: 11,
        score_b: 7,
      })
    }
    expect(current.tournament.status).toBe('completed')
    expect(current.tournament.champion_label).toBeTruthy()
  })

  it('preserves backward compatibility for legacy single-level events without category_name', () => {
    const legacy = demoStore.createTournamentEvent({
      title: 'Legacy Flat Event',
      divisions: [
        { division_label: 'Open Doubles', format: 'single_elimination', team_size: 2 },
      ],
    })
    expect(legacy.categories).toHaveLength(1)
    expect(legacy.categories![0].name).toBe('General')
    expect(legacy.divisions[0].category_name).toBe('General')
  })
})
