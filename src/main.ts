import { Scene, Vector3 } from 'three'
import { AudioEngine, type VoiceMeta } from './audio/AudioEngine'
import { CommentaryDirector, type Host } from './audio/CommentaryDirector'
import { captureCommentary, installCapture } from './capture'
import { AssetManager } from './render/AssetManager'
import { CameraDirector, type SceneView, type StageAnchor } from './render/CameraDirector'
import { place } from './render/world/geometry'
import { checkedStep, lookdev, type LookdevStep } from './render/world/lookdev'
import { FramePace } from './render/framePace'
import { RacerActor, type Pose } from './render/RacerActor'
import { RenderPipeline } from './render/RenderPipeline'
import { TrackWorld, stagePose } from './render/TrackWorld'
import { VehicleActor, VehicleEffects } from './render/VehicleActor'
import { FIXED_STEP, RACE_LIMIT, RaceSim } from './sim/raceSim'
import { PODIUM, PODIUM_PLACES, PODIUM_RANKS, podiumPoseTime, podiumVoiceId } from './sim/podium'
import { loadBest, loadSettings, recordBest, saveSettings, type Settings } from './sim/storage'
import { HAZARDS, sampleHazard, sampleTrack, trackAt, type HazardSample } from './sim/track'
import {
  DriveInputBuffer, EMPTY_INPUT, RACERS, type DriveControl, type Assist, type HeroId, type Phase, type Quality, type RaceInput, type RaceMode, type RacerId, type RacerState,
} from './sim/types'
import { HudController } from './ui/HudController'
import { Overlays } from './ui/Overlays'
import './styles/app.css'

const RIVALS = ['luchen', 'aye', 'xiaoman'] as const
const PODIUM_CARS = {
  1: { x: 0, z: -5.85, yaw: 0 },
  2: { x: -4.6, z: -3.35, yaw: -.24 },
  3: { x: 4.6, z: -3.35, yaw: .24 },
} as const
const ACTIVE = new Set<Phase>(['countdown', 'racing', 'victory'])
const KEY_GROUP: Readonly<Record<string, DriveControl>> = {
  KeyA: 'steer-left', ArrowLeft: 'steer-left', KeyD: 'steer-right', ArrowRight: 'steer-right',
  ShiftLeft: 'drift', ShiftRight: 'drift', Space: 'boost', KeyQ: 'sabotage', KeyE: 'sabotage',
}
const AUDIO_KEYS = {
  music: 'musicMuted', engine: 'engineMuted', effects: 'effectsMuted', voice: 'voiceMuted',
} as const

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error('找不到游戏界面 · ' + id)
  return node as T
}

function localStore() {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function bodyRoll(driver: RacerState) {
  return -.14 * driver.drift * Math.sign(driver.yaw)
}

function interpolate(from: number, to: number, alpha: number) {
  return alpha === 1 ? to : from + (to - from) * alpha
}

function seedForRace() {
  return crypto.getRandomValues(new Uint32Array(1))[0]
}

interface CaptureSetup {
  hero: HeroId
  seed: number
  quality: Quality
  sim: RaceSim | null
  time: number
  live: boolean
  benchmark: boolean
  lookdevStep: LookdevStep
  coasterWide: boolean
  inspectionPlate: boolean
  commentaryHost?: Host
}

export class NeonBayGame {
  readonly canvas = element<HTMLCanvasElement>('race-view')
  readonly camera = new CameraDirector()
  readonly scene = new Scene()
  readonly pipeline = new RenderPipeline(this.canvas, this.scene, this.camera.camera)
  readonly framePace = new FramePace()
  readonly assets = new AssetManager(this.pipeline.renderer)
  readonly ready: Promise<void>
  settings: Settings
  sim: RaceSim | null = null
  paused = false
  pauseReason = ''
  view: SceneView = 'garage'
  seed = 0
  private readonly storage = localStore()
  private readonly app = element('app')
  private readonly effectsPanel = element('drive-effects')
  private readonly layerLabel = element<HTMLOutputElement>('render-layer')
  private readonly audio: AudioEngine
  private readonly commentary: CommentaryDirector
  private readonly hud: HudController
  private readonly overlays: Overlays
  private readonly cars = new Map<RacerId, VehicleActor>()
  private readonly people = new Map<RacerId, RacerActor>()
  private readonly effects = new VehicleEffects()
  private readonly controls = new DriveInputBuffer()
  private readonly input: RaceInput = { ...EMPTY_INPUT }
  private readonly previous = Array.from({ length: 4 }, () => ({
    s: 0, lane: 0, y: 0, yaw: 0, roll: 0, hydrofoil: 0,
  }))
  private readonly road = trackAt(0)
  private readonly stagePoint = new Vector3()
  private readonly stressHazard: HazardSample = { phase: 'idle', progress: 0, lane: 0 }
  private world: TrackWorld | null = null
  private garage: StageAnchor | null = null
  private podium: StageAnchor | null = null
  private best = loadBest(this.storage)
  private loading = '正在连接霓虹湾本地车库'
  private error = ''
  private captureSession = false
  private inspectionPlate = false
  private coasterWide = false
  private frozen = false
  private stress = false
  private portrait = false
  private contextLost = false
  private disposed = false
  private dirty = true
  private snapCamera = true
  private previousPhase: Phase | null = null
  private loadEpoch = 0
  private frameId = 0
  private lastFrame = 0
  private accumulator = 0
  private garageTime = 0
  private resultsElapsed = 0
  private captureMeter: (() => VoiceMeta | null) | null = null
  private visualTime = 0

  constructor() {
    this.settings = loadSettings(this.storage)
    this.audio = new AudioEngine(this.settings)
    this.commentary = new CommentaryDirector(this.audio)
    this.hud = new HudController(element('hud'), {
      pause: () => this.togglePause(),
      toggleVoice: () => this.setSettings({ voiceMuted: !this.settings.voiceMuted }),
      assist: () => this.setAssist(this.settings.assist === 'casual' ? 'pro' : 'casual'),
      view: () => {
        this.camera.changeView()
        this.snapCamera = true
        this.invalidate()
      },
    }, this.controls)
    this.overlays = new Overlays(element('overlays'), {
      start: () => { void this.start(this.settings.mode) },
      resume: () => this.resume(),
      restart: () => { void this.start(this.sim?.options.mode ?? this.settings.mode) },
      garage: () => this.openGarage(),
      freeRide: () => { void this.start('free') },
      skipVictory: () => this.skipVictory(),
      setHero: (hero) => { void this.selectHero(hero) },
      setMode: (mode) => this.setSettings({ mode }),
      setAssist: (assist) => this.setAssist(assist),
      setQuality: (quality) => this.setQuality(quality),
      setMuted: (muted) => this.setSettings({ muted }),
      setAudioMuted: (channel, muted) => this.setSettings({ [AUDIO_KEYS[channel]]: muted }),
      seekFreeRide: (distance) => this.seekFreeRide(distance),
    })
    this.pipeline.setQuality(this.settings.quality)
    if (this.pipeline.quality !== this.settings.quality) this.settings.quality = this.pipeline.quality
    this.app.dataset.quality = this.pipeline.quality
    this.resize()
    this.updateUi()

    // The scene itself is stationary. Moving actors still update their own transforms.
    this.scene.matrixAutoUpdate = false
    this.scene.add(this.effects.root)
    window.addEventListener('resize', this.resize)
    window.visualViewport?.addEventListener('resize', this.resize)
    window.addEventListener('keydown', this.keyDown)
    window.addEventListener('keyup', this.keyUp)
    window.addEventListener('blur', this.clearInput)
    window.addEventListener('pointerdown', this.unlock, { capture: true })
    window.addEventListener('pointerup', this.unlock, { capture: true })
    window.addEventListener('pagehide', this.pageHide)
    document.addEventListener('visibilitychange', this.visibility)
    this.canvas.addEventListener('webglcontextlost', this.loseContext)
    this.canvas.addEventListener('webglcontextrestored', this.restoreContext)

    // Paint the speed-line mask once behind the loading overlay. The first garage
    // draw clears it, keeping the browser's initial raster work out of the first boost.
    this.effectsPanel.classList.add('is-boosting')
    this.ready = this.loadInitial()
    // Keep the error accessible to verification while the player sees the recovery view.
    void this.ready.catch(() => {})
    this.frameId = requestAnimationFrame(this.frame)
  }

  private async loadInitial() {
    try {
      const [props, maps] = await Promise.all([this.assets.props(), this.assets.textures(), this.ensureDrivers([this.settings.hero])])
      if (this.disposed) return
      this.effects.bindTextures(maps)
      this.world = new TrackWorld(this.scene, props, maps, this.pipeline.renderer)
      this.garage = stagePose('garage')
      this.podium = stagePose('podium')
      this.loading = ''
      this.draw(0, true)
      this.updateUi()
    } catch (error) {
      this.fail(error)
      throw error
    }
  }

  async ensureDrivers(ids: readonly RacerId[]) {
    await this.assets.preloadDrivers(ids)
    if (this.disposed) return
    for (const id of ids) {
      if (!this.cars.has(id)) {
        const car = new VehicleActor(this.assets.car(id), id)
        this.cars.set(id, car)
        this.scene.add(car.root)
      }
      if (!this.people.has(id)) {
        const { model, clips } = this.assets.racer(id)
        const driver = new RacerActor(model, clips)
        this.people.set(id, driver)
      }
    }
  }

  private fail(error: unknown) {
    this.loading = ''
    this.error = error instanceof Error ? error.message : '霓虹湾加载失败'
    this.clearInput()
    this.updateUi()
  }

  private setSettings(values: Partial<Settings>) {
    Object.assign(this.settings, values)
    if (this.settings.voiceMuted || this.settings.muted) this.captureMeter = null
    if (!this.captureSession) saveSettings(this.storage, this.settings)
    this.audio.setSettings(this.settings)
    this.updateUi()
  }

  private setAssist(assist: Assist) {
    this.sim?.setAssist(assist)
    this.setSettings({ assist })
  }

  private setQuality(quality: Quality) {
    this.pipeline.setQuality(quality)
    this.app.dataset.quality = this.pipeline.quality
    this.setSettings({ quality: this.pipeline.quality })
    this.framePace.resetHealth()
    this.invalidate()
  }

  private async selectHero(hero: HeroId) {
    if (this.sim || this.settings.hero === hero || this.loading || this.error) return
    const epoch = ++this.loadEpoch
    this.loading = '正在驶入整备位'
    this.updateUi()
    try {
      await this.ensureDrivers([hero])
      if (epoch !== this.loadEpoch) return
      this.loading = ''
      this.garageTime = .7
      this.setSettings({ hero })
      this.snapCamera = true
      this.invalidate()
    } catch (error) {
      if (epoch === this.loadEpoch) this.fail(error)
    }
  }

  private async start(mode: RaceMode) {
    if (this.error || this.loading || this.sim?.phase === 'victory') return
    const epoch = ++this.loadEpoch
    this.loading = '正在编组四台战车'
    this.clearInput()
    this.updateUi()
    try {
      await this.ensureDrivers([this.settings.hero, ...RIVALS])
      if (epoch !== this.loadEpoch) return
      this.captureSession = false
      this.frozen = false
      this.stress = false
      this.loading = ''
      this.setSettings({ mode })
      this.seed = seedForRace()
      this.replaceSim(new RaceSim({
        hero: this.settings.hero, assist: this.settings.assist, mode, seed: this.seed,
      }))
      this.audio.setPaused(document.hidden)
      if (document.hidden) this.pause('页面已切换到后台')
    } catch (error) {
      if (epoch === this.loadEpoch) this.fail(error)
    }
  }

  private openGarage() {
    if (this.sim?.phase === 'victory') return
    this.loadEpoch += 1
    this.loading = ''
    this.frozen = false
    this.stress = false
    this.garageTime = .6
    this.replaceSim(null)
    this.audio.setPaused(document.hidden)
  }

  private seekFreeRide(distance: number) {
    if (!this.sim?.seekFreeRide(distance)) return
    this.previousPhase = this.sim.phase
    this.effectsPanel.classList.remove('is-hit')
    this.audio.newSession()
    this.commentary.reset()
    this.clearInput()
    this.rememberPositions()
    this.snapCamera = true
    this.invalidate()
    this.updateUi()
  }

  private replaceSim(sim: RaceSim | null) {
    this.sim = sim
    this.previousPhase = sim?.phase ?? null
    this.paused = false
    this.pauseReason = ''
    this.effectsPanel.classList.remove('is-hit')
    this.camera.reset()
    this.clearInput()
    this.rememberPositions()
    this.audio.newSession()
    this.commentary.reset()
    this.captureMeter = null
    this.resultsElapsed = 0
    this.snapCamera = true
    this.accumulator = 0
    this.lastFrame = 0
    this.framePace.resetHealth()
    this.updateUi()
    this.invalidate()
  }

  private active() {
    return !!this.sim && ACTIVE.has(this.sim.phase)
  }

  private skipVictory() {
    if (this.paused || !this.sim?.skipVictory()) return
    this.audio.clearVoiceQueue()
    this.previousPhase = 'results'
    this.clearInput()
    this.accumulator = 0
    this.snapCamera = true
    this.invalidate()
    this.updateUi()
  }

  private togglePause() {
    if (this.paused) this.resume()
    else this.pause('比赛暂停')
  }

  private pause(reason: string) {
    this.clearInput()
    if (!this.active() || this.paused) return
    this.paused = true
    this.pauseReason = reason
    this.accumulator = 0
    this.audio.setPaused(true)
    this.updateUi()
    this.invalidate()
  }

  private resume() {
    if (!this.paused || this.contextLost || this.error || document.hidden) return
    this.clearInput()
    this.paused = false
    this.pauseReason = ''
    this.accumulator = 0
    this.lastFrame = 0
    this.audio.setPaused(false)
    this.updateUi()
    this.invalidate()
  }

  private readonly unlock = (event: Event) => {
    if (event.isTrusted && !this.audio.isRunning) this.audio.unlock()
  }

  private readonly resize = () => {
    const width = this.app.clientWidth || window.innerWidth
    const height = this.app.clientHeight || window.innerHeight
    const portrait = height > width
    if (portrait !== this.portrait) {
      this.portrait = portrait
      this.pause('屏幕方向已改变')
      this.snapCamera = true
    }
    this.pipeline.resize(width, height, window.devicePixelRatio || 1)
    this.invalidate()
  }

  private readonly clearInput = () => {
    this.hud.clearInput()
  }

  private readonly keyDown = (event: KeyboardEvent) => {
    this.unlock(event)
    if (event.code === 'Escape' || event.code === 'KeyP') {
      if (!event.repeat && this.active()) {
        event.preventDefault()
        this.togglePause()
      }
      return
    }
    if (event.code === 'KeyL' && !event.repeat) {
      const layer = this.pipeline.cycleLayer()
      this.layerLabel.hidden = layer === null
      this.layerLabel.textContent = layer === null ? '' : layer
      this.invalidate()
      return
    }
    if (!this.active() || this.paused || (event.target as Element | null)?.closest('select, input, textarea')) return
    if (this.sim?.phase === 'victory' && (event.code === 'Space' || event.code === 'Enter' || event.code === 'NumpadEnter')) {
      event.preventDefault()
      if (!event.repeat) this.skipVictory()
      return
    }
    const control = KEY_GROUP[event.code]
    if (!control) return
    event.preventDefault()
    if (!event.repeat) this.controls.press(event.code, control)
  }

  private readonly keyUp = (event: KeyboardEvent) => {
    this.controls.release(event.code)
  }

  private readonly visibility = () => {
    this.clearInput()
    this.lastFrame = 0
    if (document.hidden) {
      this.pause('页面已切换到后台')
      this.audio.setPaused(true)
    } else if (!this.paused) {
      this.audio.setPaused(false)
    }
    this.invalidate()
  }

  private readonly loseContext = (event: Event) => {
    event.preventDefault()
    this.contextLost = true
    this.pause('三维画面暂时中断')
    this.fail(new Error('WebGL 上下文已中断。可刷新重试，或等待浏览器恢复。'))
  }

  private readonly restoreContext = () => {
    this.contextLost = false
    this.error = ''
    this.pipeline.resetAfterRestore()
    this.snapCamera = true
    this.resize()
    this.updateUi()
  }

  private readonly pageHide = (event: PageTransitionEvent) => {
    if (event.persisted) this.visibility()
    else this.dispose()
  }

  private rememberPositions() {
    if (!this.sim) return
    for (let i = 0; i < this.sim.racers.length; i++) {
      const driver = this.sim.racers[i]
      const previous = this.previous[i]
      previous.s = driver.s
      previous.lane = driver.lane
      previous.y = driver.y
      previous.yaw = driver.yaw
      previous.roll = bodyRoll(driver)
      previous.hydrofoil = driver.hydrofoil
    }
  }

  private dispatchEvents() {
    const sim = this.sim
    if (!sim) return
    const { events, player } = sim
    this.commentary.update(sim, this.frozen || this.settings.voiceMuted || this.settings.muted)
    for (const event of events) {
      if (!this.frozen && (event.kind !== 'thunder' || lookdev.uLookStep.value >= 7)) this.audio.event(event, player)
      if (event.kind === 'hit' && event.racer === player.id && lookdev.uLookStep.value === 8) {
        this.effectsPanel.classList.remove('is-hit')
        // Flush the previous keyframe before replaying it, including two hits between paints.
        void this.effectsPanel.offsetWidth
        this.effectsPanel.classList.add('is-hit')
      }
      if (event.kind === 'winner') this.audio.preparePodiumVoices(PODIUM_PLACES.map(rank => sim.rankings[rank - 1].id))
      if (!this.frozen && event.kind === 'podium' && event.rank) {
        const { start, end } = PODIUM_RANKS[event.rank]
        this.audio.enqueueVoice(podiumVoiceId(event.rank, event.racer), { speaker: event.racer, maxDuration: end - start })
      }
      if (event.kind === 'winner' && event.racer === player.id && !this.captureSession) {
        if (recordBest(this.storage, this.settings.hero, sim.raceTime)) {
          this.best = loadBest(this.storage)
        }
      }
    }
  }

  private stressDriver() {
    if (!this.sim) return EMPTY_INPUT
    const { player, elapsed } = this.sim
    let target = .5 * Math.sin(elapsed * .86)
    for (const hazard of HAZARDS) {
      if (hazard.s < player.s || hazard.s > player.s + 30 || hazard.type === 'laser') continue
      const state = sampleHazard(hazard, elapsed, this.stressHazard)
      if (state.phase === 'active' && Math.abs(target - state.lane) < hazard.width) target = -Math.sign(state.lane || 1) * 4.35
    }
    this.input.steer = Math.max(-1, Math.min(1, (target - player.lane) * .36))
    this.input.drift = player.lock > .25 && player.lock < .48
    this.input.boost = false
    this.input.sabotage = player.gadget !== null && this.sim.tick % 103 < 2
    return this.input
  }

  private step(input: Readonly<RaceInput>) {
    if (!this.sim) return
    this.rememberPositions()
    const start = performance.now()
    this.sim.step(input)
    this.framePace.recordStep(performance.now() - start)
    this.dispatchEvents()
    if (this.previousPhase !== this.sim.phase) {
      const greenLight = this.previousPhase === 'countdown' && this.sim.phase === 'racing'
      this.previousPhase = this.sim.phase
      if (!greenLight) {
        this.snapCamera = true
        this.clearInput()
      }
    }
  }

  private readonly frame = (now: number) => {
    if (this.disposed) return
    this.frameId = requestAnimationFrame(this.frame)
    if (this.contextLost || document.hidden || !this.world) return
    const interval = this.lastFrame ? now - this.lastFrame : 0
    this.lastFrame = now
    const dt = Math.min(.25, interval / 1000)
    if ((this.frozen || this.paused) && !this.dirty) {
      if (this.captureMeter && !this.paused) this.hud.updateCommentary(this.sim, this.settings, false, this.captureMeter())
      return
    }

    const start = performance.now()
    if (!this.paused && !this.frozen && !this.loading && !this.error) {
      if (this.active()) {
        this.accumulator += dt
        while (this.accumulator >= FIXED_STEP) {
          this.step(this.stress ? this.stressDriver() : this.controls.read())
          this.accumulator -= FIXED_STEP
        }
      } else if (!this.sim) {
        this.garageTime += dt
      } else if (this.sim.phase === 'results') {
        this.resultsElapsed += dt
      }
    }
    this.draw(dt)
    this.updateUi()
    this.audio.update(this.sim)
    const mayDowngrade = this.active() && !this.paused && !this.captureSession
      && this.pipeline.quality === 'high' && !this.pipeline.debugLayer
    if (this.framePace.recordFrame(interval, performance.now() - start, this.pipeline.stats, mayDowngrade)) {
      this.setQuality('low')
    }
  }

  private draw(dt: number, force = false) {
    if (!this.world || !this.garage || !this.podium || this.contextLost) return
    const sim = this.sim
    const phase = sim?.phase ?? null
    const phaseTime = phase === 'results' ? PODIUM.duration : sim?.phaseTime ?? 0
    const quality = this.pipeline.quality
    const high = quality === 'high'
    const alpha = this.frozen || this.paused || this.snapCamera || force ? 1 : Math.min(1, this.accumulator / FIXED_STEP)
    const visualTime = sim ? sim.tick * FIXED_STEP + this.resultsElapsed + (this.frozen || this.paused ? 0 : this.accumulator) : this.garageTime
    this.visualTime = visualTime
    let view: SceneView = 'garage'
    let anchor: StageAnchor | undefined
    let focusS = sim?.player.s ?? this.garage.s
    let cameraCar = this.cars.get(this.settings.hero)

    for (const car of this.cars.values()) car.root.visible = false
    for (const person of this.people.values()) person.root.visible = false
    if (!cameraCar) return

    if (!sim) {
      anchor = this.garage
      cameraCar.display(anchor.x, anchor.y, anchor.z, anchor.yaw - .65 + visualTime * .16, 0, high)
      this.placeRacer(this.settings.hero, anchor, 3, 0, .85, -.28, 'Idle', visualTime)
    } else if (sim.champion && (phase === 'results' || phase === 'victory' && phaseTime >= PODIUM.rank3At)) {
      view = phase === 'results' ? 'results' : 'victory'
      anchor = this.podium
      focusS = anchor.s
      cameraCar = this.cars.get(sim.champion) ?? cameraCar
      for (const rank of PODIUM_PLACES) {
        const id = sim.rankings[rank - 1].id
        const car = this.cars.get(id)!
        const bay = PODIUM_CARS[rank]
        const p = place(anchor, bay.x, 0, bay.z, this.stagePoint)
        car.display(p.x, p.y, p.z, anchor.yaw + bay.yaw, 0, high)
        const tier = this.world.podiumTiers[rank]
        const { pose, start } = PODIUM_RANKS[rank]
        const ready = phaseTime >= start
        this.placeRacer(id, anchor, tier.x, tier.y, tier.z, rank === 2 ? .10 : rank === 3 ? -.10 : 0,
          ready ? pose : 'Idle', ready ? podiumPoseTime(rank, phaseTime) : phaseTime)
      }
    } else {
      view = phase === 'victory' ? 'victory' : 'race'
      for (let i = 0; i < sim.racers.length; i++) {
        const driver = sim.racers[i]
        const car = this.cars.get(driver.id)
        if (!car) continue
        const previous = this.previous[i]
        const blend = Math.abs(previous.s - driver.s) > 6 ? 1 : alpha
        const s = interpolate(previous.s, driver.s, blend)
        const lane = interpolate(previous.lane, driver.lane, blend)
        const y = interpolate(previous.y, driver.y, blend)
        // A wheel at the next tick's steering angle can clip a neighbour before
        // the chassis has moved apart. Sample the whole silhouette at one instant.
        const yaw = interpolate(previous.yaw, driver.yaw, blend)
        const roll = interpolate(previous.roll, bodyRoll(driver), blend)
        const foil = interpolate(previous.hydrofoil, driver.hydrofoil, blend)
        sampleTrack(s, this.road)
        car.drive(this.road, lane, y, yaw, roll, foil, driver, high)
        if (driver.id === (sim.champion ?? sim.player.id)) {
          cameraCar = car
          focusS = s
          if (phase === 'victory') {
            const slowRoll = phaseTime * driver.speed * .24
            car.root.position.x += Math.sin(this.road.yaw) * slowRoll
            car.root.position.z += Math.cos(this.road.yaw) * slowRoll
          }
        }
      }
    }
    // Hidden rigs would still walk every bone on each render. Only stage visible drivers.
    for (const { root } of this.people.values()) {
      if (root.visible && !root.parent) this.scene.add(root)
      else if (!root.visible && root.parent) root.removeFromParent()
    }
    this.view = view
    this.camera.update(view, cameraCar, focusS, phase, phaseTime, visualTime, dt, this.snapCamera || force, anchor,
      this.captureSession && this.inspectionPlate, this.captureSession && this.coasterWide, this.world.podiumTiers,this.cars.values())
    lookdev.uViewportHeight.value = this.canvas.height
    this.world.update(sim, focusS, visualTime, quality, view, this.camera.camera.position, phaseTime + this.resultsElapsed,
      this.captureSession && this.inspectionPlate && this.frozen)
    const showWorldHud = view === 'race' && !(this.captureSession && this.inspectionPlate)
    this.effects.update(this.cars.values(), visualTime, quality, showWorldHud, focusS >= 2480)
    lookdev.fireTunnelIntensity.value = view === 'race' ? sim?.player.fireTunnelIntensity ?? 0 : 0
    this.pipeline.draw(dt, view === 'race' && (this.snapCamera || this.paused))
    this.snapCamera = false
    this.dirty = false

    const speedFx = lookdev.uLookStep.value === 8 && view === 'race' && (sim?.player.boostTime ?? 0) > 0
    this.effectsPanel.classList.toggle('is-boosting', speedFx)
    if (lookdev.uLookStep.value < 8 || view !== 'race' || !sim?.player.damageFlash) this.effectsPanel.classList.remove('is-hit')
  }

  private placeRacer(
    id: RacerId, anchor: StageAnchor, x: number, y: number, z: number, yaw: number, pose: Pose, time: number,
  ) {
    const racer = this.people.get(id)
    if (!racer) return
    place(anchor, x, y, z, racer.root.position)
    racer.root.rotation.y = anchor.yaw + yaw
    racer.root.visible = true
    racer.pose(pose, time)
  }

  private updateUi() {
    this.hud.update(this.sim, this.settings, this.paused || !!this.loading || !!this.error, this.speakingVoice())
    this.overlays.update({
      sim: this.sim, settings: this.settings, paused: this.paused, pauseReason: this.pauseReason,
      loading: this.loading, error: this.error, best: this.best[this.settings.hero],
    })
  }

  private speakingVoice() {
    return this.captureMeter && this.frozen ? this.captureMeter() : this.audio.activeVoiceMeta()
  }

  private invalidate() {
    this.dirty = true
    if (this.frozen) this.draw(0)
  }

  async captureScene(setup: CaptureSetup) {
    const lookdevStep = checkedStep(setup.lookdevStep)
    const epoch = ++this.loadEpoch
    this.frozen = true
    this.captureSession = true
    await this.ready
    const ids = setup.sim?.racers.map((racer) => racer.id) ?? [setup.hero]
    await this.ensureDrivers(ids)
    if (epoch !== this.loadEpoch || this.disposed) return
    this.stress = setup.benchmark
    this.inspectionPlate = setup.inspectionPlate
    this.coasterWide = setup.coasterWide
    this.framePace.stopBenchmark()
    this.loading = ''
    this.error = ''
    this.seed = setup.seed
    this.garageTime = setup.time
    this.settings.hero = setup.hero
    this.settings.mode = setup.sim?.options.mode ?? 'race'
    this.settings.assist = setup.sim?.options.assist ?? 'casual'
    lookdev.uLookStep.value = lookdevStep
    this.pipeline.resetLayers()
    this.layerLabel.hidden = true
    this.pipeline.setQuality(setup.quality)
    this.settings.quality = this.pipeline.quality
    this.app.dataset.quality = this.pipeline.quality
    const width = this.app.clientWidth || window.innerWidth
    const height = this.app.clientHeight || window.innerHeight
    this.portrait = height > width
    this.pipeline.resize(width, height, window.devicePixelRatio || 1)
    this.replaceSim(setup.sim)
    this.frozen = !setup.live
    this.audio.setPaused(!setup.live || document.hidden)
    this.draw(0, true)
    if (setup.commentaryHost && !this.settings.voiceMuted && !this.settings.muted) {
      const meter = await captureCommentary(this.audio, setup.commentaryHost, setup.live)
      if (epoch !== this.loadEpoch || this.disposed) return
      this.captureMeter = meter
    }
    this.updateUi()
  }

  setLookdevStep(step: LookdevStep) {
    lookdev.uLookStep.value = checkedStep(step)
    this.dirty = true
    this.draw(0)
  }

  advanceCapture(ticks: number) {
    if (this.paused || !this.sim) return
    this.frozen = true
    this.audio.setPaused(true)
    if (ticks > 0) this.audio.clearVoiceQueue()
    for (let i = 0; i < ticks; i++) this.step(EMPTY_INPUT)
    this.draw(0, true)
    this.updateUi()
  }

  setCaptureLive(live: boolean) {
    const preview = live && this.frozen ? this.captureMeter?.() : null
    this.frozen = !live
    this.lastFrame = 0
    this.accumulator = 0
    this.audio.setPaused(!live || this.paused || document.hidden)
    if (preview && (preview.speaker === 'akai' || preview.speaker === 'xiaoli')) {
      this.captureMeter = null
      if (this.sim?.phase === 'racing') void captureCommentary(this.audio, preview.speaker, true)
    }
    this.invalidate()
  }

  captureState() {
    const sim = this.sim, podium = this.podium, world = this.world
    const player = sim?.player
    const camera = this.camera.camera
    return {
      ready: this.world !== null && this.error === '', view: this.view, paused: this.paused,
      pauseReason: this.pauseReason, phase: this.sim?.phase ?? 'garage', phaseTime: this.sim?.phaseTime ?? 0,
      seed: this.seed, quality: this.pipeline.quality, champion: this.sim?.champion ?? null,
      skippable: !!this.sim?.canSkipVictory, distance: player?.s ?? 0, racerCount: this.sim?.racers.length ?? 0,
      voice: this.speakingVoice(), voiceMuted: this.settings.voiceMuted,
      voiceMeterSource: this.captureMeter && this.frozen ? 'capture-pcm' : 'web-audio',
      playerId: player?.id ?? null,
      rankings: this.sim?.rankings.map(({ id, s }) => ({ id, s, name: RACERS[id].name })) ?? [],
      elapsed: this.sim?.elapsed ?? 0, remaining: this.sim?.remaining ?? RACE_LIMIT,
      nitroCharge: player?.nitroCharge ?? 0, surface: player?.surface ?? 'land',
      stuntZone: player ? sampleTrack(player.s,this.road).stuntZone : 'none', inverted: !!player && this.road.inverted,
      loopProgress: player ? this.road.loopProgress : 0, ringIndex: player?.ringIndex ?? 0,
      fireTunnelIntensity: player?.fireTunnelIntensity ?? 0, cameraUp: camera.up.toArray(),
      airborne: player?.airborne ?? false, hydrofoil: player?.hydrofoil ?? 0,
      input: this.controls.peek(), ...this.pipeline.stats,
      composition: this.world?.captureComposition(camera),
      vehicles: Array.from(this.cars,([id,car])=>car.root.visible ? {id,...car.capturePose(camera)} : null).filter(car=>car!==null),
      podiumRacers: sim?.champion && podium && world ? PODIUM_PLACES.flatMap(rank => {
        const id = sim.rankings[rank - 1].id, actor = this.people.get(id)
        if (!actor?.root.visible) return []
        const marker = actor.root.localToWorld(new Vector3(0, 1, 0)).project(camera)
        return [{ id, rank, ...actor.capturePose(camera), tierY: podium.y + world.podiumTiers[rank].y,
          screen: [(marker.x + 1) / 2, (1 - marker.y) / 2] }]
      }) : [],
      camera: [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov],
      visualTime: this.visualTime, lookdevStep: lookdev.uLookStep.value,
      mistDensity: lookdev.uMist.value, rainIntensity: lookdev.uRain.value,
      drops: this.world?.drops ?? 0, splashes: this.world?.splashes ?? 0,
      lightningSegments: this.world?.lightningSegments ?? 0,
      postMode: lookdev.uLookStep.value < 8 ? 'display' : this.pipeline.quality === 'high' ? 'smaa-film' : 'fxaa',
      exposure: this.pipeline.renderer.toneMappingExposure,
      composer: this.pipeline.postProcessing, dpr: this.pipeline.renderer.getPixelRatio(),
      shadows: this.pipeline.renderer.shadowMap.enabled, rain: this.world?.raining ?? false,
      weatherFlash: this.world?.weatherFlash ?? 0, audioProblem: this.audio.problem,
    }
  }

  samplePixels() {
    this.draw(0, false)
    const gl = this.pipeline.renderer.getContext()
    const width = gl.drawingBufferWidth
    const height = gl.drawingBufferHeight
    const pixels = new Uint8Array(width * height * 4)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    const colors = new Set<number>()
    const modelTones = new Set<number>()
    let minimum = 255
    let maximum = 0
    let samples = 0
    for (let row = 1; row < 26; row++) {
      for (let col = 1; col < 38; col++) {
        const index = (Math.floor(row / 26 * height) * width + Math.floor(col / 38 * width)) * 4
        const rgb = (pixels[index] >> 3) << 10 | (pixels[index + 1] >> 3) << 5 | pixels[index + 2] >> 3
        const light = .2126 * pixels[index] + .7152 * pixels[index + 1] + .0722 * pixels[index + 2]
        modelTones.add(Math.round(light))
        colors.add(rgb)
        minimum = Math.min(minimum, light)
        maximum = Math.max(maximum, light)
        samples += 1
      }
    }
    const glError = this.pipeline.checkError()
    // Clay plates carry form in luminance. Five-bit RGB bins discard much of that relief.
    const varied = lookdev.uLookStep.value === 1 ? modelTones.size > 24 : colors.size > 24
    return { nonBlank: varied && maximum - minimum > 30, samples, unique: colors.size,
      luminanceLevels: modelTones.size, minimum, maximum, glError }
  }

  private dispose() {
    if (this.disposed) return
    this.disposed = true
    cancelAnimationFrame(this.frameId)
    window.removeEventListener('resize', this.resize)
    window.visualViewport?.removeEventListener('resize', this.resize)
    window.removeEventListener('keydown', this.keyDown)
    window.removeEventListener('keyup', this.keyUp)
    window.removeEventListener('blur', this.clearInput)
    window.removeEventListener('pointerdown', this.unlock, { capture: true })
    window.removeEventListener('pointerup', this.unlock, { capture: true })
    window.removeEventListener('pagehide', this.pageHide)
    document.removeEventListener('visibilitychange', this.visibility)
    this.canvas.removeEventListener('webglcontextlost', this.loseContext)
    this.canvas.removeEventListener('webglcontextrestored', this.restoreContext)
    this.clearInput()
    for (const driver of this.people.values()) driver.dispose()
    for (const car of this.cars.values()) car.dispose()
    this.world?.dispose()
    this.effects.dispose()
    this.assets.dispose()
    this.pipeline.dispose()
    this.audio.dispose()
  }
}

try {
  const game = new NeonBayGame()
  installCapture(game)
} catch {
  const fallback = document.createElement('section')
  fallback.className = 'boot-failure'
  const title = document.createElement('h1')
  title.textContent = '无法启动霓虹湾'
  const detail = document.createElement('p')
  detail.textContent = '需要可用的 WebGL 2。请启用浏览器硬件加速后刷新。'
  const retry = document.createElement('button')
  retry.className = 'wing-button'
  retry.textContent = '重新加载'
  retry.addEventListener('click', () => location.reload())
  fallback.append(title, detail, retry)
  element('overlays').append(fallback)
}
