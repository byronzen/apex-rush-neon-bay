import type { LookdevStep } from './render/world/lookdev'
import type { NeonBayGame } from './main'
import { VOICE_ENVELOPE_HZ, type AudioEngine, type VoiceMeta } from './audio/AudioEngine.ts'
import { HANDOFF_GAP, type Host } from './audio/CommentaryDirector.ts'
import { COUNTDOWN_DURATION, RaceSim, TICKS_PER_SECOND } from './sim/raceSim.ts'
import { PODIUM } from './sim/podium.ts'
import { COASTER, FIRE_RAMP, RING_STATIONS, trackAt } from './sim/track.ts'
import { EMPTY_INPUT, type HeroId, type Quality, type RacerId } from './sim/types.ts'

type SceneName = 'garage-linyu' | 'garage-susa' | 's1-start' | 's2-scurve' | 's3-jump'
  | 's2-coaster-wide' | 's2-inverted' | 's2-sky-launch' | 's3-rings-approach' | 's3-rings-flight'
  | 's4-storm-high' | 's4-storm-low' | 's4-hazards' | 's4-lookdev' | 's5-water' | 's6-storm' | 'victory-susa' | 'victory-rival' | 'desktop'
  | 'commentary-active' | 'podium-rank3' | 'podium-rank2' | 'podium-rank1' | 'podium-group'

interface SceneOptions {
  lookdevStep?: LookdevStep
  seed?: number
  quality?: Quality
  live?: boolean
  benchmark?: boolean
  speaker?: Host
  podiumTime?: number
}

const DEFAULT_SEED = 0x4e454f4e
const BUTTON_BOOST = { ...EMPTY_INPUT, boost: true }

function steps(sim: RaceSim, count: number) {
  for (let i = 0; i < count; i++) sim.step()
}

function grid(sim: RaceSim, distances: readonly number[], lanes: readonly number[], speed: number) {
  for (let i = 0; i < sim.racers.length; i++) {
    const driver = sim.racers[i]
    const distance = distances[i]
    const path = trackAt(distance)
    driver.s = distance
    driver.lane = lanes[i]
    driver.y = path.y
    driver.pitch = -Math.atan(path.grade)
    driver.speed = speed + i * .16
    driver.surface = path.surface
    driver.hydrofoil = path.surface === 'water' ? 1 : 0
  }
  sim.refreshRankings()
}

function notice(sim: RaceSim, text: string, tone: 'info' | 'boost' | 'danger' | 'success') {
  sim.notice.text = text
  sim.notice.tone = tone
  sim.notice.until = sim.tick / TICKS_PER_SECOND + 2.6
}

function stageVictory(sim: RaceSim, winner: RacerId, time: number) {
  if (!Number.isFinite(time) || time < 0 || time > PODIUM.duration) throw new RangeError('无效的颁奖时间')
  grid(sim, [5551, 5583, 5570, 5565], [.95, -3.1, 3.35, -2.5], 26.8)
  const champion = sim.racers.find((driver) => driver.id === winner)
  if (!champion) throw new Error('验收场景缺少指定夺冠者')
  champion.s = 5599.9
  champion.y = trackAt(champion.s).y
  sim.elapsed = 216
  sim.step()
  if (sim.champion !== winner) throw new Error('验收场景的冲线结果不符合预期')
  steps(sim, Math.round(time * TICKS_PER_SECOND))
}

function stageFlight(sim: RaceSim, takeoff: number, target: number) {
  grid(sim,[takeoff-6,takeoff-45,takeoff-72,takeoff-105],[.20,-3.4,3.5,-.8],28.7)
  sim.elapsed=takeoff===COASTER.takeoff ? 54 : 68
  sim.step(BUTTON_BOOST)
  for (let i=0;i<480 && sim.player.s<target;i++) sim.step()
  if (!sim.player.airborne || sim.player.s<target) throw new Error('验收车未到达指定飞行位置')
}

export function createCaptureFixture(name: SceneName, hero: HeroId, seed: number, benchmark: boolean, podiumTime?: number) {
  if (name === 'garage-linyu' || name === 'garage-susa') return null

  const sim = new RaceSim({ hero, seed, assist: 'casual', mode: 'race' })
  if (name === 's1-start') {
    steps(sim, 221)
    return sim
  }
  steps(sim, COUNTDOWN_DURATION * TICKS_PER_SECOND)
  switch (name) {
    case 'commentary-active':
      grid(sim, [350, 337, 329, 310], [.6, -3.1, 3.35, -2.5], 27)
      sim.elapsed = 14
      break
    case 's2-scurve':
    case 's2-inverted':
    case 's2-coaster-wide': {
      const s=name==='s2-scurve' ? COASTER.first+28 : (COASTER.first+COASTER.second)/2
      grid(sim,[s,name==='s2-scurve' ? s+53 : s-46,s-94,s-136],[.35,-3.6,3.5,-2.8],27)
      sim.elapsed=35
      if (name==='s2-scurve') sim.step(BUTTON_BOOST)
      sim.notice.text=''
      break
    }
    case 's2-sky-launch':
      stageFlight(sim,COASTER.takeoff,COASTER.takeoff+23)
      break
    case 's3-rings-approach': {
      const s=FIRE_RAMP.takeoff-12
      grid(sim,[s,s-42,s-73,s-102],[.05,-3.1,3.5,-2.1],28.5)
      sim.elapsed=68
      sim.step(BUTTON_BOOST)
      sim.notice.text=''
      break
    }
    case 's3-jump':
    case 's3-rings-flight':
      stageFlight(sim,FIRE_RAMP.takeoff,name==='s3-jump' ? RING_STATIONS[0]+16 : RING_STATIONS[2]+2)
      break
    case 's4-storm-high':
    case 's4-storm-low':
    case 's4-hazards':
    case 's4-lookdev':
    case 'desktop': {
      const s = benchmark ? 2502 : name === 'desktop' ? 2740 : 2687
      if (benchmark) {
        grid(sim, [s, s + 6, s + 13, s + 20], [.28, -2.9, 3.35, -.65], 25.5)
      } else {
        grid(sim, [s, s - 2.6, s + 12.4, s - 1.1], [0, -4.8, 2.2, 4.8], 25.5)
        // The countdown snapshot can retain launch boosts on AI cars. This is a cruising formation.
        for (const car of sim.racers) {
          car.boostKind = null
          car.boostTime = car.drift = car.yaw = car.damageFlash = car.shield = car.lock = 0
          car.lockSource = car.lockGadget = null
          car.lockHazard = -1
        }
      }
      sim.elapsed = benchmark ? 90 : name==='s4-lookdev' || name.startsWith('s4-storm-') ? 65.70 : 63.63
      if (!benchmark) {
        sim.player.nitro = 2
        sim.player.gadget = 'mine'
        if (name !== 's4-lookdev') {
          sim.player.lock = 1.13
          sim.player.lockSource = 'aye'
          sim.player.lockGadget = 'emp'
        }
        notice(sim, '工业试验场 · 留意地面预警', 'danger')
      }
      break
    }
    case 's5-water':
      grid(sim, [4318, 4327.5, 4317.15, 4316.2], [.28, -.8, 2.5, -1.93], 27.6)
      sim.elapsed = 163
      sim.player.nitro = 1
      sim.player.boostKind = 'nitro'
      sim.player.boostTime = 1.05
      notice(sim, '水翼展开 · 水面滑航', 'success')
      break
    case 's6-storm':
      grid(sim, [5238, 5245, 5234, 5229], [.55, -2.6, 2.9, -1.1], 32)
      sim.elapsed = 180.15 // First flash of the nineteenth storm cycle.
      sim.player.nitro = 1
      sim.player.boostKind = 'nitro'
      sim.player.boostTime = 1.2
      notice(sim, '暴雨跨海桥 · 终段冲刺', 'boost')
      break
    case 'victory-susa':
      stageVictory(sim, 'susa', podiumTime ?? PODIUM.rank1At + 2)
      break
    case 'victory-rival':
      stageVictory(sim, 'luchen', podiumTime ?? PODIUM.groupAt + 1.8)
      break
    case 'podium-rank3':
      stageVictory(sim, 'aye', podiumTime ?? PODIUM.rank3At + 1.8)
      break
    case 'podium-rank2':
      stageVictory(sim, 'aye', podiumTime ?? PODIUM.rank2At + 1.8)
      break
    case 'podium-rank1':
      stageVictory(sim, 'aye', podiumTime ?? PODIUM.rank1At + 2.3)
      break
    case 'podium-group':
      stageVictory(sim, 'aye', podiumTime ?? PODIUM.groupAt + 1.9)
      break
  }
  return sim
}

// The silent, frozen fixture repeats a short PCM excerpt for a stable shot at any capture latency.
// The live fixture uses both full-length turns on the normal audio queue.
export async function captureCommentary(audio: AudioEngine, first: Host, live: boolean) {
  const prefix = first === 'akai' ? 'voice/comm_banter_01' : 'voice/comm_banter_02'
  const other: Host = first === 'akai' ? 'xiaoli' : 'akai'
  const a = prefix + '_a', b = prefix + '_b'
  if (live) {
    audio.enqueueVoice(a, { speaker: first })
    audio.enqueueVoice(b, { speaker: other, gapBefore: HANDOFF_GAP })
    return null
  }
  const levels = await audio.loadVoiceEnvelope(a)
  const onset = Math.max(0, levels.findIndex(level => level >= .20))
  const length = Math.min(levels.length - onset, VOICE_ENVELOPE_HZ * 2)
  const started = performance.now()
  return (): VoiceMeta => {
    const frame = Math.floor((performance.now() - started) * VOICE_ENVELOPE_HZ / 1000)
    return { speaker: first, clipId: a, level: levels[onset + frame % length] }
  }
}

export function installCapture(game: NeonBayGame) {
  const hook = {
    ready: game.ready,
    async scene(name: SceneName, options: SceneOptions = {}) {
      const lookdevStep = options.lookdevStep ?? 8
      const seed = (options.seed ?? DEFAULT_SEED) >>> 0
      const hero = name === 'garage-susa' || name === 'victory-susa' ? 'susa' : 'linyu'
      const benchmark = options.benchmark === true && name === 's4-hazards'
      const sim = createCaptureFixture(name, hero, seed, benchmark, options.podiumTime)
      await game.captureScene({
        hero, seed, sim, benchmark, lookdevStep, inspectionPlate: name === 's4-lookdev', coasterWide: name === 's2-coaster-wide',
        commentaryHost: name === 'commentary-active' ? options.speaker ?? 'akai' : undefined,
        quality: options.quality ?? (name === 's4-storm-low' ? 'low' : 'high'),
        time: name === 'garage-susa' ? 1.34 : .86, live: options.live === true,
      })
      return game.captureState()
    },
    setLookdevStep(step: LookdevStep) {
      game.setLookdevStep(step)
      return game.captureState()
    },
    advance(ticks = 1) {
      if (!Number.isInteger(ticks) || ticks < 0 || ticks > 18_000) throw new RangeError('无效的固定帧数')
      game.advanceCapture(ticks)
      return game.captureState()
    },
    live(enabled: boolean) {
      game.setCaptureLive(enabled)
    },
    state: () => game.captureState(),
    samplePixels: () => game.samplePixels(),
    benchmark(reset = false) {
      game.pipeline.checkError()
      const stats = game.framePace.benchmark(reset)
      stats.glError ||= game.pipeline.stats.glError
      return stats
    },
  }
  window.__NEON_BAY__ = hook
}

declare global {
  interface Window {
    __NEON_BAY__: {
      ready: Promise<void>
      scene(name: SceneName, options?: SceneOptions): Promise<ReturnType<NeonBayGame['captureState']>>
      setLookdevStep(step: LookdevStep): ReturnType<NeonBayGame['captureState']>
      advance(ticks?: number): ReturnType<NeonBayGame['captureState']>
      live(enabled: boolean): void
      state(): ReturnType<NeonBayGame['captureState']>
      samplePixels(): ReturnType<NeonBayGame['samplePixels']>
      benchmark(reset?: boolean): ReturnType<NeonBayGame['framePace']['benchmark']>
    }
  }
}
