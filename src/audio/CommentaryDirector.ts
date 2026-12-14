import { PODIUM } from '../sim/podium.ts'
import type { RaceSim } from '../sim/raceSim.ts'
import {
  COASTER, FIRE_RAMP, HAZARDS, RING_STATIONS, TRACK_SEGMENTS, WATER_END, WATER_START, sampleHazard, type HazardSample,
} from '../sim/track.ts'
import type { Phase } from '../sim/types.ts'
import type { AudioEngine } from './AudioEngine.ts'

export type Host = 'akai' | 'xiaoli'
type Section = 'start' | 's2_enter' | 's2_invert' | 's2_launch' | 's3_enter' | 's3_rings' | 's3_land'
  | 's4_enter' | 's5_water' | 's5_exit' | 's6_enter'
type LiveEvent = 's4_dodge' | 'thunder' | 's6_close' | 'hit' | 'overtake_up' | 'overtake_down'
  | 'boost' | 'parry' | 'sabotage'
type Trigger = Section | LiveEvent | 'banter' | 'fourth_podium'
interface Pair { id: string; trigger: Trigger; first: Host }

// Only casting and cue IDs reach the game. The recording scripts stay in art-src.
export const COMMENTARY_PAIRS = [
  { id: 'start_01', trigger: 'start', first: 'akai' },
  { id: 'start_02', trigger: 'start', first: 'xiaoli' },
  { id: 'loop_01', trigger: 's2_enter', first: 'akai' },
  { id: 'loop_02', trigger: 's2_invert', first: 'xiaoli' },
  { id: 'loop_03', trigger: 's2_launch', first: 'akai' },
  { id: 'ring_01', trigger: 's3_enter', first: 'akai' },
  { id: 'ring_02', trigger: 's3_rings', first: 'xiaoli' },
  { id: 'ring_03', trigger: 's3_land', first: 'akai' },
  { id: 'storm_01', trigger: 's4_enter', first: 'xiaoli' },
  { id: 'storm_02', trigger: 's4_dodge', first: 'akai' },
  { id: 'storm_03', trigger: 'thunder', first: 'akai' },
  { id: 'water_01', trigger: 's5_water', first: 'xiaoli' },
  { id: 'water_02', trigger: 's5_exit', first: 'akai' },
  { id: 'final_01', trigger: 's6_enter', first: 'akai' },
  { id: 'final_02', trigger: 's6_close', first: 'xiaoli' },
  { id: 'hit_01', trigger: 'hit', first: 'akai' },
  { id: 'hit_02', trigger: 'hit', first: 'xiaoli' },
  { id: 'overtake_01', trigger: 'overtake_up', first: 'akai' },
  { id: 'overtake_02', trigger: 'overtake_down', first: 'xiaoli' },
  { id: 'drift_01', trigger: 'boost', first: 'akai' },
  { id: 'parry_01', trigger: 'parry', first: 'xiaoli' },
  { id: 'sabotage_01', trigger: 'sabotage', first: 'akai' },
  { id: 'banter_01', trigger: 'banter', first: 'akai' },
  { id: 'banter_02', trigger: 'banter', first: 'xiaoli' },
  { id: 'banter_03', trigger: 'banter', first: 'akai' },
  { id: 'fourth_01', trigger: 'fourth_podium', first: 'akai' },
] as const satisfies readonly Pair[]

const CAST = new Map<Trigger, Pair[]>()
for (const pair of COMMENTARY_PAIRS) {
  const variants = CAST.get(pair.trigger)
  if (variants) variants.push(pair)
  else CAST.set(pair.trigger, [pair])
}
const S4 = TRACK_SEGMENTS[3]
const S6 = TRACK_SEGMENTS[5]
const HAMMERS = HAZARDS.filter(hazard => hazard.type === 'hammer')
const ROUTE_BEATS: readonly (readonly [Section, number])[] = [
  ['s2_enter', COASTER.entry], ['s2_invert', COASTER.first], ['s2_launch', COASTER.takeoff],
  ['s3_enter', COASTER.end], ['s3_rings', RING_STATIONS[0]], ['s3_land', FIRE_RAMP.landing],
  ['s4_enter', S4.start], ['s5_water', WATER_START], ['s5_exit', WATER_END], ['s6_enter', S6.start],
]
// A parry also emits a boost. Give the actual defensive move the call.
const LIVE_EVENTS: readonly LiveEvent[] = ['parry', 'sabotage', 'hit', 's4_dodge', 's6_close', 'overtake_up',
  'overtake_down', 'thunder', 'boost']
const LIVE_COOLDOWN = 6.5
const SILENCE_LIMIT = 9.5
export const HANDOFF_GAP = .18
type VoiceQueue = Pick<AudioEngine, 'enqueueVoice' | 'clearVoiceQueue' | 'isVoiceBusy'>

function deliveryTempo(trigger: Trigger, sim: RaceSim): number {
  if (trigger === 's5_exit' || trigger === 's6_enter') {
    // The camera goes to the champion even when the player trails. Budget for
    // both remaining calls at the exit and just the final call on the bridge.
    const leader = sim.rankings[0]
    const secondsLeft = (S6.end - leader.s) / Math.max(1, leader.speed)
    const remainingSpeech = trigger === 's5_exit' ? 24 : 12.5
    return secondsLeft < remainingSpeech / 1.35 + 1 ? 1.65 : 1.35
  }
  if (!trigger.startsWith('s2_') && !trigger.startsWith('s3_')) return 1
  const beat = ROUTE_BEATS.findIndex(([section]) => section === trigger)
  const nextStation = ROUTE_BEATS[beat + 1][1]
  const eta = (nextStation - sim.player.s) / Math.max(1, sim.player.speed)
  // The six stunt recordings average 12.3 s per pair, plus the handoff.
  // Three reusable pitch-preserved tempos cover short hops and any queued beat.
  const requiredTempo = 12.3 / Math.max(.1, eta - HANDOFF_GAP)
  if (requiredTempo > 1.5) return 1.65
  return requiredTempo > 1.35 ? 1.5 : 1.35
}

export class CommentaryDirector {
  private readonly audio: VoiceQueue
  private readonly used = new Set<string>()
  private readonly seenSections = new Set<Section>()
  private readonly pendingSections: Section[] = []
  private readonly observed = new Map<LiveEvent, number>()
  private readonly hazard: HazardSample = { phase: 'idle', progress: 0, lane: 0 }
  private phase: Phase | null = null
  private previousS: number | null = null
  private rank = 0
  private quietSince = 0
  private lastPair = -Infinity

  constructor(audio: VoiceQueue) { this.audio = audio }

  reset() {
    this.audio.clearVoiceQueue()
    this.used.clear()
    this.seenSections.clear()
    this.pendingSections.length = 0
    this.observed.clear()
    this.phase = null
    this.previousS = null
    this.rank = 0
    this.quietSince = 0
    this.lastPair = -Infinity
  }

  private section(trigger: Section) {
    if (this.seenSections.has(trigger)) return
    this.seenSections.add(trigger)
    this.pendingSections.push(trigger)
  }

  private say(trigger: Trigger, sim: RaceSim): boolean {
    const variants = CAST.get(trigger)!
    const seed = sim.options.seed >>> 0
    for (let i = 0; i < variants.length; i++) {
      const pair = variants[(seed + i) % variants.length]
      if (this.used.has(pair.id)) continue
      this.used.add(pair.id)
      this.lastPair = this.quietSince = sim.elapsed
      const prefix = 'voice/comm_' + pair.id
      const tempo = deliveryTempo(trigger, sim)
      this.audio.enqueueVoice(prefix + '_a', { speaker: pair.first, tempo })
      this.audio.enqueueVoice(prefix + '_b', {
        speaker: pair.first === 'akai' ? 'xiaoli' : 'akai', gapBefore: HANDOFF_GAP, tempo,
      })
      return true
    }
    return false
  }

  private observe(sim: RaceSim) {
    const { player, elapsed } = sim
    const rank = sim.rankings.indexOf(player) + 1
    if (this.rank && rank !== this.rank) this.observed.set(rank < this.rank ? 'overtake_up' : 'overtake_down', elapsed)
    this.rank = rank
    for (const event of sim.events) {
      if (event.racer !== player.id) continue
      switch (event.kind) {
        case 'start': this.section('start'); break
        case 'stunt':
          if (event.stunt) this.section(event.stunt === 's3_ring' ? 's3_rings' : event.stunt)
          break
        case 'surface':
          if (event.surface === 'water') this.section('s5_water')
          break
        case 'launch':
          if (event.ramp === 'marine') this.section('s5_exit')
          break
        case 'sabotage': case 'parry': case 'hit': case 'thunder': case 'boost':
          this.observed.set(event.kind, elapsed)
          break
      }
    }

    const before = this.previousS
    const s = player.s
    const crossed = (station: number, end: number) =>
      s >= station && (before === null ? s < end : before < station)
    if (crossed(S4.start, S4.end)) this.section('s4_enter')
    if (crossed(WATER_START, WATER_END)) this.section('s5_water')
    if (crossed(WATER_END, S6.start)) this.section('s5_exit')
    if (crossed(S6.start, S6.end)) this.section('s6_enter')
    if (s >= S4.start && s < S4.end && before !== null && !player.airborne && player.damageFlash <= 0) {
      for (const hammer of HAMMERS) {
        const exit = hammer.s + hammer.length
        if (before >= exit || s < exit) continue
        const state = sampleHazard(hammer, elapsed, this.hazard)
        const clearance = Math.abs(player.lane - state.lane) - hammer.width
        if (state.phase === 'active' && clearance > 0 && clearance <= 2.5) this.observed.set('s4_dodge', elapsed)
      }
    }
    if (s >= S6.start && sim.options.mode === 'race') {
      const rival = sim.rankings[rank === 1 ? 1 : 0]
      if (rival && Math.abs(s - rival.s) <= 18) this.observed.set('s6_close', elapsed)
    }
    this.previousS = s
  }

  private sayObserved(sim: RaceSim, maxAge: number): boolean {
    for (const event of LIVE_EVENTS) {
      const time = this.observed.get(event)
      if (time === undefined || sim.elapsed - time > maxAge) continue
      this.observed.delete(event)
      if (this.say(event, sim)) return true
    }
    return false
  }

  private secondsToSection(sim: RaceSim) {
    const { s, speed } = sim.player
    for (const [section, station] of ROUTE_BEATS) {
      if (station <= s || this.seenSections.has(section)) continue
      return (station - s) / Math.max(1, speed)
    }
    return Infinity
  }

  private idle(sim: RaceSim) {
    if (this.say('banter', sim) || this.sayObserved(sim, 18)) return
    // An earlier unsaid call can still describe ongoing action after all three
    // interludes: a storm, a sustained drift, or the same final-straight duel.
    const { player } = sim
    if (player.s >= S4.start && this.observed.has('thunder') && this.say('thunder', sim)) return
    if ((player.boostTime > 0 || player.drift > .3) && this.observed.has('boost') && this.say('boost', sim)) return
    if (player.s >= S6.start && this.observed.has('s6_close')) {
      const rival = sim.rankings[this.rank === 1 ? 1 : 0]
      if (rival && Math.abs(player.s - rival.s) <= 18) this.say('s6_close', sim)
    }
  }

  /** Consume the events immediately after each fixed step, before podium speech dispatch. */
  update(sim: RaceSim, muted = false) {
    const entering = sim.phase !== this.phase
    this.phase = sim.phase
    if (muted && this.audio.isVoiceBusy()) this.audio.clearVoiceQueue()
    if (sim.phase === 'victory') {
      if (entering) {
        this.audio.clearVoiceQueue()
        this.pendingSections.length = 0
        this.observed.clear()
      }
      if (!muted && sim.phaseTime >= PODIUM.groupAt && sim.rankings.indexOf(sim.player) === 3) {
        this.say('fourth_podium', sim)
      }
      return
    }
    if (sim.phase !== 'racing') {
      // A fourth-place pair triggered on the group shot may finish once under the results photo.
      if (entering && (sim.phase !== 'results' || !this.used.has('fourth_01'))) this.audio.clearVoiceQueue()
      return
    }
    if (entering) {
      this.quietSince = sim.elapsed
      if (sim.options.mode === 'race' && sim.elapsed < .1) this.section('start')
    }
    this.observe(sim)
    if (muted) {
      this.pendingSections.length = 0
      this.observed.clear()
      this.quietSince = sim.elapsed
      return
    }
    if (this.audio.isVoiceBusy()) {
      this.quietSince = sim.elapsed
      return
    }
    const section = this.pendingSections.shift()
    if (section) {
      this.say(section, sim)
      return
    }
    if (sim.elapsed - this.lastPair < LIVE_COOLDOWN) return
    const silence = sim.elapsed - this.quietSince
    const eta = this.secondsToSection(sim)
    if (silence < 12 && (eta <= 5 || eta < 13 && silence + eta <= 12)) return
    if (this.sayObserved(sim, 2)) return
    // Between two close spectacles, book an interlude slightly earlier if the
    // natural 11–14 s recording fits now but would cover the next entrance later.
    if (silence >= SILENCE_LIMIT || eta >= 11 && eta <= 13 && silence + eta > 12) this.idle(sim)
  }
}
