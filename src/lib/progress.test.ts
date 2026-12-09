import { describe, expect, it } from 'vitest'
import { episodeKey, type Episode, type Show, type Watched } from '../db'
import { isFinished, isInProduction, nextSeasonNote, progressFor } from './progress'

const now = new Date('2026-10-09T12:00:00Z')
let id = 1
const ep = (season: number, number: number | null, daysFromNow: number): Episode => ({
  id: id++,
  tmdb_show_id: 7,
  season,
  number,
  name: `S${season}E${number}`,
  airstamp: new Date(now.getTime() + daysFromNow * 86_400_000).toISOString(),
  has_time: true,
})
const seen = (season: number, number: number, at = '2026-10-01T00:00:00Z'): Watched => ({
  id: episodeKey(7, season, number),
  tmdb_show_id: 7,
  season,
  number,
  watched_at: at,
})

// Deliberately out of order, with a special and a future episode.
const episodes = [ep(2, 1, -10), ep(1, 2, -40), ep(1, 1, -50), ep(1, null, -45), ep(2, 2, 5)]

describe('progressFor', () => {
  it('treats a show with no ticks as not started, next = first aired episode', () => {
    const p = progressFor(episodes, [], now)
    expect(p).toMatchObject({ aired: 3, watched: 0, left: 3, started: false, caughtUp: false })
    expect(p.next?.name).toBe('S1E1')
  })

  it('finds the first unwatched episode in season order, ignoring air order', () => {
    const p = progressFor(episodes, [seen(1, 1, '2026-10-02T00:00:00Z'), seen(1, 2, '2026-10-05T00:00:00Z')], now)
    expect(p).toMatchObject({ watched: 2, left: 1, started: true, caughtUp: false, lastWatchedAt: '2026-10-05T00:00:00Z' })
    expect(p.next?.name).toBe('S2E1')
  })

  it('counts from the furthest ticked episode, ignoring skipped ones before it', () => {
    // Watching live: only S2E1 ticked. Season 1 shouldn't come back as "next".
    const p = progressFor(episodes, [seen(2, 1)], now)
    expect(p).toMatchObject({ watched: 1, left: 0, next: null, caughtUp: true })
  })

  it('is caught up when every aired episode is ticked, even with future ones scheduled', () => {
    const p = progressFor(episodes, [seen(1, 1), seen(1, 2), seen(2, 1)], now)
    expect(p).toMatchObject({ left: 0, next: null, caughtUp: true })
  })
})

const base: Show = {
  tmdb_id: 7,
  tvmaze_id: 1,
  imdb_id: null,
  name: 'X',
  poster_path: null,
  overview: '',
  status: 'Returning Series',
  network: null,
  streaming: [],
  first_air_year: null,
  followed: true,
  followed_at: null,
  last_refreshed_at: null,
}

describe('isFinished', () => {
  const caughtUp = progressFor(episodes, [seen(1, 1), seen(1, 2), seen(2, 1)], now)
  const behind = progressFor(episodes, [seen(1, 1)], now)
  it('needs both: the show is over and every episode is ticked', () => {
    expect(isFinished({ ...base, status: 'Ended' }, caughtUp)).toBe(true)
    expect(isFinished({ ...base, status: 'Canceled' }, caughtUp)).toBe(true)
    expect(isFinished({ ...base, status: 'Ended' }, behind)).toBe(false)
    expect(isFinished(base, caughtUp)).toBe(false)
  })
})

describe('isInProduction', () => {
  it('is true when TMDB says so, or a new season is listed', () => {
    expect(isInProduction({ ...base, in_production: true })).toBe(true)
    expect(isInProduction({ ...base, status: 'Planned' })).toBe(true)
    expect(isInProduction({ ...base, latest_season: 3, last_aired_season: 2 })).toBe(true)
    expect(isInProduction(base)).toBe(false)
  })

  it('is never true for an ended show', () => {
    expect(isInProduction({ ...base, status: 'Ended', in_production: true })).toBe(false)
  })
})

describe('nextSeasonNote', () => {
  it('uses the announced premiere date when TMDB has one', () => {
    expect(nextSeasonNote({ ...base, next_air: { date: '2027-03-12', season: 6, number: 1 } }, now)).toMatch(/^Season 6 starts /)
    expect(nextSeasonNote({ ...base, next_air: { date: '2027-03-12', season: 5, number: 4 } }, now)).toMatch(/^Next episode /)
  })

  it('ignores a premiere date that has already passed', () => {
    const stale = { ...base, next_air: { date: '2026-01-01', season: 2, number: 1 }, latest_season: 3, last_aired_season: 2 }
    expect(nextSeasonNote(stale, now)).toBe('Season 3 announced, no date yet')
  })

  it('spots a season that is listed but not dated', () => {
    expect(nextSeasonNote({ ...base, latest_season: 6, last_aired_season: 5 })).toBe('Season 6 announced, no date yet')
  })

  it('falls back on production and status', () => {
    expect(nextSeasonNote({ ...base, in_production: true })).toBe('In production, no date yet')
    expect(nextSeasonNote(base)).toBe('Returning, no date yet')
    expect(nextSeasonNote({ ...base, status: 'Ended' })).toBe('Ended')
    expect(nextSeasonNote({ ...base, status: 'Canceled' })).toBe('Cancelled')
  })
})

describe('time watched', () => {
  const timed = (season: number, number: number, runtime: number | null): Episode => ({ ...ep(season, number, -30), runtime })

  it('adds up runtimes of ticked episodes, and of the ones still to watch', () => {
    const eps = [timed(1, 1, 60), timed(1, 2, 55), timed(1, 3, 50)]
    const p = progressFor(eps, [seen(1, 1)], now)
    expect(p.minutesWatched).toBe(60)
    expect(p.minutesLeft).toBe(105)
  })

  it("uses the show's average length for episodes with no runtime", () => {
    const eps = [timed(1, 1, 60), timed(1, 2, null), timed(1, 3, 40)]
    expect(progressFor(eps, [seen(1, 1), seen(1, 2)], now).minutesWatched).toBe(110)
  })

  it('is unknown when no episode has a runtime', () => {
    expect(progressFor(episodes, [seen(1, 1)], now).minutesWatched).toBeNull()
  })
})

describe('specials (season 0)', () => {
  // Series 1 aired; the Christmas special came later. A minor special went out between episodes.
  const s1 = [ep(1, 1, -60), ep(1, 2, -50)]
  const christmas = ep(0, 2, -5)
  const midSeason = ep(0, 1, -55)

  it('comes up next after the finale once it has aired', () => {
    const p = progressFor([...s1, midSeason, christmas], [seen(1, 1), seen(1, 2)], now)
    expect(p.next?.id).toBe(christmas.id)
    expect(p.left).toBe(1) // the mid-season special was before where you're up to, so it doesn't count
  })

  it("doesn't count as up next before it airs", () => {
    const p = progressFor([...s1, ep(0, 3, 10)], [seen(1, 1), seen(1, 2)], now)
    expect(p).toMatchObject({ next: null, caughtUp: true })
  })
})
