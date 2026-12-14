import { HAZARDS } from '../sim/track.ts'
import { PODIUM_RANKS, podiumVoiceId } from '../sim/podium.ts'
import type { RaceSim } from '../sim/raceSim'
import type { Settings } from '../sim/storage'
import { RACERS, type HazardType, type RaceEvent, type RacerId, type RacerState } from '../sim/types.ts'
import type { Host } from './CommentaryDirector.ts'

type Channel = 'music' | 'engine' | 'effects' | 'voice'
type Format = 'ogg' | 'mp3'

interface Cue {
  files: Record<Format, string>
  gain: number
  levels: Record<Format, { true_peak_dbtp: number }>
}

interface LoadedCue {
  buffer: AudioBuffer
  gain: number
}

interface ActiveCue {
  source: AudioBufferSourceNode
  level: GainNode
}

export interface VoiceOptions {
  speaker: Host | RacerId
  gapBefore?: number
  maxDuration?: number
  tempo?: number
}
export interface VoiceMeta {
  speaker: VoiceOptions['speaker']
  clipId: string
  level: number
}
interface QueuedVoice extends VoiceOptions { clipId: string }
interface ScheduledVoice extends QueuedVoice { cue: ActiveCue; start: number; end: number }

export const VOICE_ENVELOPE_HZ = 30
const VOICE_GAIN = .92
const ROOT = './assets/audio/'
const LOCK_ALERT = 'sfx_lock_alert'
const PICKUP_CONFIRM = 'sfx_pickup_confirm'
const UNLOCK_PENDING = '游戏音频暂未解锁'
const AUDIO_UNAVAILABLE = '当前浏览器无法启用游戏音频'
const HAZARD_SFX: Record<HazardType, string> = {
  fireball: 'sfx_fireball_boom', hammer: 'sfx_hammer_smash',
  flame: 'sfx_flame_jet', laser: 'sfx_emp_pulse',
}
const RANK_WINDOWS = new Map<string, number>()
for (const rank of [3, 2, 1] as const) {
  const { start, end } = PODIUM_RANKS[rank]
  for (const id of Object.keys(RACERS) as RacerId[]) RANK_WINDOWS.set(podiumVoiceId(rank, id), end - start)
}

function normalizedRms(samples: Float32Array, from = 0, to = samples.length, gain = 1): number {
  let energy = 0
  for (let i = from; i < to; i++) energy += samples[i] * samples[i]
  return Math.min(1, 5.5 * gain * Math.sqrt(energy / Math.max(1, to - from)))
}

// Waveform-similarity overlap-add fits a complete line to its time slot.
// Grains are copied at the original sample rate to retain the speaker's pitch.
async function fitSpeech(context: BaseAudioContext, cue: LoadedCue, duration: number): Promise<LoadedCue> {
  const input = cue.buffer
  const target = Math.floor(duration * input.sampleRate)
  if (input.length <= target) return cue
  const hop = Math.min(Math.round(input.sampleRate * .020), Math.floor(target / 3))
  if (hop < 1) throw new Error('领奖台语音时窗过短')
  const grain = hop * 2
  const output = context.createBuffer(input.numberOfChannels, target, input.sampleRate)
  const channels = Array.from({ length: input.numberOfChannels }, (_, ch) => ({
    from: input.getChannelData(ch), to: output.getChannelData(ch),
  }))
  for (const { from, to } of channels) to.set(from.subarray(0, grain))
  const lastIn = input.length - grain
  const lastOut = target - grain
  const search = Math.round(input.sampleRate * .008)
  const { from: refIn, to: refOut } = channels[0]
  let sliceStart = performance.now()
  let written = grain
  while (written < target) {
    const at = Math.min(written - hop, lastOut)
    const overlap = written - at
    const expected = Math.round(lastIn * at / lastOut)
    let aligned = expected
    if (at < lastOut) {
      let best = -Infinity
      const until = Math.min(lastIn, expected + search)
      for (let i = Math.max(0, expected - search); i <= until; i += 4) {
        let correlation = 0, energy = 1e-8
        for (let j = 0; j < overlap; j += 8) {
          const sample = refIn[i + j]
          correlation += sample * refOut[at + j]
          energy += sample * sample
        }
        const score = correlation / Math.sqrt(energy)
        if (score > best) { best = score; aligned = i }
      }
    }
    for (const { from, to } of channels) {
      for (let j = 0; j < overlap; j++) {
        const mix = j / overlap
        to[at + j] += (from[aligned + j] - to[at + j]) * mix
      }
      to.set(from.subarray(aligned + overlap, aligned + grain), at + overlap)
    }
    written = at + grain
    if (performance.now() - sliceStart >= 3 && written < target) {
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }
  return { buffer: output, gain: cue.gain }
}

function feedbackCue(context: AudioContext, notes: readonly [number, number], spacing: number): LoadedCue {
  const sampleRate = context.sampleRate
  const noteSamples = Math.round(.072 * sampleRate)
  const spacingSamples = Math.round(spacing * sampleRate)
  const buffer = context.createBuffer(1, noteSamples + spacingSamples, sampleRate)
  const samples = buffer.getChannelData(0)

  for (let note = 0; note < notes.length; note++) {
    const angularStep = 2 * Math.PI * notes[note] / sampleRate
    for (let index = 0; index < noteSamples; index++) {
      const attack = Math.min(1, index / (.004 * sampleRate))
      const decay = (1 - index / noteSamples) ** 2
      const phase = angularStep * index
      samples[note * spacingSamples + index] +=
        .5 * attack * decay * (Math.sin(phase) + .18 * Math.sin(2 * phase))
    }
  }
  return { buffer, gain: 1 }
}

class TurboSynth {
  private readonly context: AudioContext
  private readonly motor: OscillatorNode
  private readonly harmonics: OscillatorNode
  private readonly turbine: OscillatorNode
  private readonly turbineLevel: GainNode
  private readonly drive: BiquadFilterNode
  private readonly road: BiquadFilterNode
  private readonly roadLevel: GainNode
  private readonly motorLevel: GainNode

  constructor(context: AudioContext, bus: GainNode) {
    this.context = context
    this.drive = context.createBiquadFilter()
    this.drive.type = 'lowpass'
    this.drive.Q.value = .85
    this.motorLevel = context.createGain()
    this.motorLevel.gain.value = 0
    this.drive.connect(this.motorLevel).connect(bus)

    this.motor = context.createOscillator()
    this.motor.type = 'sawtooth'
    const harmonicLevel = context.createGain()
    harmonicLevel.gain.value = .24
    this.harmonics = context.createOscillator()
    this.harmonics.type = 'triangle'
    this.motor.connect(this.drive)
    this.harmonics.connect(harmonicLevel).connect(this.drive)
    this.motor.start()
    this.harmonics.start()

    this.turbine = context.createOscillator()
    this.turbine.type = 'sine'
    this.turbineLevel = context.createGain()
    this.turbineLevel.gain.value = 0
    this.turbine.connect(this.turbineLevel).connect(bus)
    this.turbine.start()

    const texture = context.createBuffer(1, context.sampleRate, context.sampleRate)
    const noise = texture.getChannelData(0)
    let seed = 91549
    let rolling = 0
    for (let i = 0; i < noise.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      rolling = .72 * rolling + .28 * (seed / 0x80000000 - 1)
      noise[i] = rolling
    }
    const tyre = context.createBufferSource()
    tyre.buffer = texture
    tyre.loop = true
    this.road = context.createBiquadFilter()
    this.road.type = 'bandpass'
    this.road.Q.value = 1.4
    this.roadLevel = context.createGain()
    this.roadLevel.gain.value = 0
    tyre.connect(this.road).connect(this.roadLevel).connect(bus)
    tyre.start()
  }

  update(driver: RacerState | null, coast: boolean) {
    const t = this.context.currentTime
    const speed = (driver?.speed ?? 0) * (coast ? .5 : 1)
    const gear = Math.min(5, Math.floor(speed / 7.6))
    const rpm = 35 + speed * 5.15 - gear * 18.3
    const boost = driver && driver.boostTime > 0 ? 1 : 0
    const water = driver?.surface === 'water'
    this.motor.frequency.setTargetAtTime(rpm, t, .09)
    this.harmonics.frequency.setTargetAtTime(rpm * 1.51, t, .09)
    this.drive.frequency.setTargetAtTime(water ? 230 + 8 * speed : 390 + 36 * speed, t, .15)
    this.motorLevel.gain.setTargetAtTime(driver ? .045 + Math.min(.10, speed * .0038) : 0, t, .12)
    this.turbine.frequency.setTargetAtTime(290 + speed * 15 + boost * 230, t, .08)
    this.turbineLevel.gain.setTargetAtTime(driver ? .010 + boost * .034 : 0, t, .1)
    this.road.frequency.setTargetAtTime(water ? 630 : 1260 + speed * 14, t, .18)
    this.roadLevel.gain.setTargetAtTime(driver ? Math.max(
      driver.airborne ? .015 : 0,
      water ? Math.min(.24, speed * .0085) : driver.drift * .20,
    ) : 0, t, .13)
  }
}

export class AudioEngine {
  private context: AudioContext | null = null
  private previewDecoder: OfflineAudioContext | null = null
  private master: GainNode | null = null
  private buses: Record<Channel, GainNode> | null = null
  private musicDuck: GainNode | null = null
  private engineDuck: GainNode | null = null
  private synth: TurboSynth | null = null
  private manifest: Promise<Record<string, Cue>> | null = null
  private readonly buffers = new Map<string, Promise<LoadedCue>>()
  private readonly lastCues = new Map<string, number>()
  private readonly hazardCycles = new Int32Array(HAZARDS.length).fill(-1)
  private readonly effects = new Set<ActiveCue>()
  private music: ActiveCue | null = null
  private readonly voiceQueue: QueuedVoice[] = []
  private readonly scheduled = new Set<ScheduledVoice>()
  private preparing: QueuedVoice | null = null
  private tailTime = 0
  private analyser: AnalyserNode | null = null
  private readonly samples = new Float32Array(1024)
  private meter = 0
  private meterTime = -Infinity
  private ducked = false
  private desiredMusic = 'music/bgm_lobby_garage'
  private playingMusic = ''
  private format: Format = 'ogg'
  private phase = ''
  private session = 0
  private hold = false
  private inFlightEffects = 0
  private lastSynth = -Infinity
  private settings: Settings
  problem = ''

  constructor(settings: Settings) {
    this.settings = settings
  }

  get isRunning() {
    return this.context?.state === 'running'
  }

  unlock() {
    if (!this.context) {
      let context: AudioContext | undefined
      try {
        context = new AudioContext({ latencyHint: 'interactive' })
        const master = context.createGain()
        this.master = master
        const limiter = context.createDynamicsCompressor()
        limiter.threshold.value = -9
        limiter.knee.value = 6
        limiter.ratio.value = 12
        limiter.attack.value = .003
        limiter.release.value = .2
        limiter.connect(master).connect(context.destination)
        this.buses = {
          music: context.createGain(), engine: context.createGain(),
          effects: context.createGain(), voice: context.createGain(),
        }
        this.musicDuck = context.createGain()
        this.engineDuck = context.createGain()
        this.buses.music.connect(this.musicDuck).connect(limiter)
        this.buses.engine.connect(this.engineDuck).connect(limiter)
        this.buses.effects.connect(limiter)
        this.analyser = context.createAnalyser()
        this.analyser.fftSize = this.samples.length
        this.buses.voice.connect(this.analyser).connect(limiter)
        this.synth = new TurboSynth(context, this.buses.engine)
        this.buffers.set('sfx/' + LOCK_ALERT, Promise.resolve(feedbackCue(context, [1480, 1480], .102)))
        this.buffers.set('sfx/' + PICKUP_CONFIRM, Promise.resolve(feedbackCue(context, [784, 1175], .062)))

        const probe = document.createElement('audio')
        this.format = probe.canPlayType('audio/ogg; codecs=vorbis') ? 'ogg' : 'mp3'
        this.context = context
        this.setSettings(this.settings)
        void this.prime()
      } catch {
        this.context = null
        void context?.close().catch(() => {})
        this.problem = AUDIO_UNAVAILABLE
        return
      }
    }
    this.setPaused(this.hold)
  }

  private async prime() {
    try {
      const manifest = await this.cues()
      // Live event clips load as a pair on demand. Pre-fit every possible podium
      // voice while still in the garage/race, with at most two background decodes.
      const ids = Object.keys(manifest).filter(id => !id.startsWith('voice/') ||
        id.startsWith('voice/comm_start_') || RANK_WINDOWS.has(id))
      for (let i = 0; i < ids.length; i += 2) {
        if (!this.context || this.context.state === 'closed') return
        const loaded = await Promise.allSettled(ids.slice(i, i + 2).map(id => this.voiceBuffer(id, RANK_WINDOWS.get(id))))
        if (loaded.some((entry) => entry.status === 'rejected')) this.problem ||= '部分本地音频无法解码'
      }
    } catch {
      this.problem = '本地音频清单无法读取'
    }
  }

  private cues() {
    return this.manifest ??= fetch(ROOT + 'sounds.json').then(async (response) => {
      if (!response.ok) throw new Error('本地音频清单无法读取')
      const data = await response.json() as { sounds: Record<string, Cue> }
      return data.sounds
    })
  }

  private buffer(id: string, decoder: BaseAudioContext | null = this.context) {
    const current = this.buffers.get(id)
    if (current) return current
    const work = this.cues().then(async (sounds) => {
      const cue = sounds[id]
      if (!cue || !decoder) throw new Error('声音资源未就绪 · ' + id)
      try {
        return await this.decode(decoder, cue, this.format)
      } catch {
        return this.decode(decoder, cue, this.format === 'ogg' ? 'mp3' : 'ogg')
      }
    }).catch((error: unknown) => {
      this.buffers.delete(id)
      throw error
    })
    this.buffers.set(id, work)
    return work
  }

  private async decode(context: BaseAudioContext, cue: Cue, format: Format) {
    const response = await fetch(ROOT + cue.files[format])
    if (!response.ok) throw new Error('本地音频资源无法读取')
    const buffer = await context.decodeAudioData(await response.arrayBuffer())
    const headroom = 10 ** ((-1 - cue.levels[format].true_peak_dbtp) / 20)
    return { buffer, gain: Math.min(cue.gain, headroom) }
  }

  private voiceBuffer(id: string, maxDuration?: number, tempo = 1) {
    const context = this.context
    if ((!maxDuration && tempo === 1) || !context) return this.buffer(id)
    const key = id + '@' + (maxDuration ? Math.round(maxDuration * 1000) : '') + '/' + tempo
    const cached = this.buffers.get(key)
    if (cached) return cached
    const work = this.buffer(id).then(cue =>
      fitSpeech(context, cue, Math.min(maxDuration ?? Infinity, cue.buffer.duration / tempo))).catch((error: unknown) => {
      this.buffers.delete(key)
      throw error
    })
    this.buffers.set(key, work)
    return work
  }

  preparePodiumVoices(top3: readonly RacerId[]) {
    if (!this.context) return
    for (const rank of [3, 2, 1] as const) {
      const racer = top3[rank - 1]
      if (!racer) continue
      const id = podiumVoiceId(rank, racer)
      void this.voiceBuffer(id, RANK_WINDOWS.get(id)).catch(() => { this.problem ||= '领奖台语音无法解码' })
    }
  }

  /** A frozen capture can sample the very same recording without unlocking the device's speakers. */
  async loadVoiceEnvelope(clipId: string): Promise<readonly number[]> {
    const decoder = this.context ?? (this.previewDecoder ??= new OfflineAudioContext(1, 1, 48000))
    const cue = await this.buffer(clipId, decoder)
    const data = cue.buffer.getChannelData(0)
    const hop = cue.buffer.sampleRate / VOICE_ENVELOPE_HZ
    return Array.from({ length: Math.ceil(data.length / hop) }, (_, i) =>
      normalizedRms(data, Math.floor(i * hop), Math.min(data.length, Math.floor((i + 1) * hop)), cue.gain * VOICE_GAIN * .86))
  }

  setSettings(settings: Settings) {
    this.settings = settings
    if (settings.voiceMuted || settings.muted) this.clearVoiceQueue()
    if (!this.context || !this.master || !this.buses) return
    const now = this.context.currentTime
    this.master.gain.setTargetAtTime(settings.muted ? 0 : .82, now, .025)
    this.buses.music.gain.setTargetAtTime(settings.musicMuted ? 0 : .48, now, .032)
    this.buses.engine.gain.setTargetAtTime(settings.engineMuted ? 0 : .92, now, .032)
    this.buses.effects.gain.setTargetAtTime(settings.effectsMuted ? 0 : .60, now, .032)
    this.buses.voice.gain.setTargetAtTime(settings.voiceMuted ? 0 : .86, now, .032)
  }

  setPaused(paused: boolean) {
    this.hold = paused
    const context = this.context
    if (!context || context.state === 'closed') return
    const task = paused ? context.suspend() : context.resume()
    void task.then(() => {
      if (this.context !== context || this.hold || !this.isRunning) return
      if (this.problem === UNLOCK_PENDING || this.problem === AUDIO_UNAVAILABLE) this.problem = ''
      this.syncMusic()
      this.scheduleVoices()
    }).catch(() => {
      if (this.context === context && !paused && !this.hold && !this.isRunning) this.problem ||= UNLOCK_PENDING
    })
  }

  newSession() {
    this.session += 1
    this.phase = ''
    this.hazardCycles.fill(-1)
    this.lastCues.clear()
    for (const effect of this.effects) this.stop(effect, .06)
    this.clearVoiceQueue()
  }

  private stop(cue: ActiveCue, seconds: number) {
    if (!this.context) return
    const now = this.context.currentTime
    cue.level.gain.cancelScheduledValues(now)
    cue.level.gain.setTargetAtTime(0, now, seconds / 4)
    cue.source.stop(now + seconds)
  }

  private start(cue: LoadedCue, channel: Channel, level: number, rate = 1, fade = 0, when = 0): ActiveCue | null {
    const context = this.context
    const bus = this.buses?.[channel]
    if (!context || !bus || this.hold || context.state !== 'running') return null
    const source = context.createBufferSource()
    const gain = context.createGain()
    source.buffer = cue.buffer
    source.playbackRate.value = rate
    source.loop = channel === 'music'
    gain.gain.value = fade ? 0 : cue.gain * level
    if (fade) gain.gain.setTargetAtTime(cue.gain * level, context.currentTime, fade / 4)
    source.connect(gain).connect(bus)
    source.onended = () => {
      source.disconnect()
      gain.disconnect()
    }
    source.start(when)
    return { source, level: gain }
  }

  private syncMusic() {
    const id = this.desiredMusic
    if (this.playingMusic === id || this.hold || this.context?.state !== 'running') return
    this.playingMusic = id
    void this.buffer(id).then((cue) => {
      if (this.desiredMusic !== id || this.playingMusic !== id) return
      const next = this.start(cue, 'music', 1, 1, .35)
      if (!next) {
        this.playingMusic = ''
        return
      }
      if (this.music) this.stop(this.music, .38)
      this.music = next
    }).catch(() => {
      this.problem ||= '游戏配乐无法播放'
    })
  }

  private play(id: string, level = 1, rate = 1, throttle = .085) {
    const context = this.context
    if (!context || context.state !== 'running' || this.hold) return
    if (this.inFlightEffects >= 8 && id !== 'sfx_victory_fanfare') return
    const now = context.currentTime
    if (now - (this.lastCues.get(id) ?? -Infinity) < throttle) return
    this.lastCues.set(id, now)
    const session = this.session
    this.inFlightEffects += 1
    void this.buffer('sfx/' + id).then((cue) => {
      const playing = session === this.session ? this.start(cue, 'effects', level, rate) : null
      if (!playing) {
        this.inFlightEffects -= 1
        return
      }
      this.effects.add(playing)
      playing.source.addEventListener('ended', () => {
        this.inFlightEffects -= 1
        this.effects.delete(playing)
      }, { once: true })
    }).catch(() => {
      this.inFlightEffects -= 1
      this.problem ||= '本地音效无法播放'
    })
  }

  enqueueVoice(clipId: string, meta: VoiceOptions): void {
    if (this.settings.voiceMuted || this.settings.muted) return
    this.voiceQueue.push({ ...meta, clipId })
    this.scheduleVoices()
  }

  clearVoiceQueue(): void {
    this.preparing = null
    this.voiceQueue.length = 0
    for (const voice of this.scheduled) {
      // Stop future starts as well as the speaker currently on the microphone.
      voice.cue.source.stop()
    }
    this.scheduled.clear()
    this.tailTime = 0
    this.meter = 0
    this.meterTime = -Infinity
    this.setDucking(false)
  }

  isVoiceBusy(): boolean {
    return this.voiceQueue.length > 0 || this.scheduled.size > 0
  }

  private currentVoice(): ScheduledVoice | null {
    const context = this.context
    if (!context || context.state !== 'running' || this.hold || this.settings.voiceMuted || this.settings.muted) return null
    const now = context.currentTime
    for (const voice of this.scheduled) {
      if (now >= voice.start && now < voice.end) return voice
    }
    return null
  }

  private readMeter() {
    const now = this.context!.currentTime
    if (now === this.meterTime) return this.meter
    this.analyser!.getFloatTimeDomainData(this.samples)
    const rms = normalizedRms(this.samples)
    const dt = Math.min(.1, now - this.meterTime)
    this.meter += (rms - this.meter) * (1 - Math.exp(-dt / (rms > this.meter ? .025 : .11)))
    this.meterTime = now
    return this.meter
  }

  voiceLevel(): number {
    return this.currentVoice() ? this.readMeter() : 0
  }

  activeVoiceMeta(): VoiceMeta | null {
    const voice = this.currentVoice()
    return voice ? { speaker: voice.speaker, clipId: voice.clipId, level: this.readMeter() } : null
  }

  private setDucking(active: boolean) {
    if (this.ducked === active || !this.context) return
    this.ducked = active
    const t = this.context.currentTime
    this.musicDuck?.gain.setTargetAtTime(active ? .30 : 1, t, active ? .035 : .20)
    this.engineDuck?.gain.setTargetAtTime(active ? .35 : 1, t, active ? .035 : .20)
  }

  private scheduleVoices() {
    const context = this.context
    const entry = this.voiceQueue[0]
    if (!entry || this.preparing || !context || context.state !== 'running' || this.hold) return
    this.preparing = entry
    void this.voiceBuffer(entry.clipId, entry.maxDuration, entry.tempo).then(loaded => {
      // A mute, skip or session change invalidates even an in-flight decode.
      if (this.preparing !== entry || this.hold || context.state !== 'running') return
      const start = Math.max(context.currentTime, this.tailTime + (entry.gapBefore ?? 0))
      const cue = this.start(loaded, 'voice', VOICE_GAIN, 1, 0, start)
      if (!cue) return
      this.voiceQueue.shift()
      this.tailTime = start + loaded.buffer.duration
      const voice = { ...entry, cue, start, end: this.tailTime }
      this.scheduled.add(voice)
      this.setDucking(true)
      cue.source.addEventListener('ended', () => {
        this.scheduled.delete(voice)
        if (!this.isVoiceBusy()) this.setDucking(false)
      }, { once: true })
    }).catch(() => {
      if (this.preparing === entry) {
        this.voiceQueue.shift()
        this.problem ||= '本地语音无法播放'
      }
    }).finally(() => {
      if (this.preparing !== entry) return
      this.preparing = null
      this.scheduleVoices()
      if (!this.isVoiceBusy()) this.setDucking(false)
    })
  }

  playThunder(): void {
    this.play('sfx_thunder', .60, 1, 6)
  }

  event(event: RaceEvent, player: RacerState) {
    const mine = event.racer === player.id
    const rate = 1 + Math.sin(player.s * .11 + player.speed) * .055
    if (event.kind === 'countdown') this.play('sfx_countdown_beep', .72, rate, .26)
    if (event.kind === 'start') this.play('sfx_countdown_beep', .9, 1.43, 0)
    if (event.kind === 'boost' && mine) {
      this.play(event.boost === 'nitro' || event.boost === 'air' ? 'sfx_nitro_burst' : 'sfx_mini_boost', .92, rate)
    }
    if (event.kind === 'stunt' && event.stunt === 's3_ring' && mine) {
      this.play('sfx_flame_jet',.5, .90+(event.value ?? 1)*.055);
      this.play('sfx_mini_boost',.6,1+(event.value ?? 1)*.08);
    }
    if (event.kind === 'surface' && mine && event.surface === 'water') this.play('sfx_splash_water', .8, rate)
    if (event.kind === 'lock' && mine) this.play(LOCK_ALERT, .92, 1, .29)
    if (event.kind === 'pickup' && mine) this.play(PICKUP_CONFIRM, .72, 1, .18)
    if ((event.kind === 'parry' || event.kind === 'absorb') && mine) this.play('sfx_parry_deflect')
    if (event.kind === 'sabotage' && (mine || event.source === player.id)) this.play('sfx_emp_pulse', .82, rate)
    if (event.kind === 'thunder') this.playThunder()
    if (event.kind === 'hit') {
      const heavy = event.hazard === 'hammer' || event.hazard === 'fireball' || event.reason === 'shunt'
      if (heavy && (mine || event.source === player.id)) this.play('sfx_car_wreck', mine ? .76 : .45, rate, .35)
      else if (mine) this.play(event.hazard ? HAZARD_SFX[event.hazard] : 'sfx_emp_pulse', .65, rate)
    }
  }

  update(sim: RaceSim | null) {
    const context = this.context
    if (!context || context.state !== 'running' || this.hold) return
    const phase = sim?.phase ?? 'garage'
    this.desiredMusic = phase === 'garage' || phase === 'timeout' ? 'music/bgm_lobby_garage' : 'music/bgm_neon_race'
    this.syncMusic()

    if (phase !== this.phase) {
      if (phase === 'garage' || phase === 'timeout') this.clearVoiceQueue()
      this.phase = phase
      if (phase === 'countdown') this.play('sfx_countdown_beep', .70, 1, .3)
      if (phase === 'victory') this.play('sfx_victory_fanfare', .8)
    }

    const now = context.currentTime
    if (now - this.lastSynth < .048) return
    this.lastSynth = now
    const driving = phase === 'racing' || phase === 'countdown' || phase === 'victory' && (sim?.phaseTime ?? 0) < PODIUM_RANKS[3].start
    this.synth?.update(driving ? sim?.player ?? null : null, phase !== 'racing')
    if (sim && phase === 'racing') this.nearbyHazards(sim.player.s, sim.elapsed)
  }

  private nearbyHazards(distance: number, elapsed: number) {
    if (distance < 2470 || distance > 3900) return
    for (const hazard of HAZARDS) {
      const delta = Math.abs(hazard.s - distance)
      if (delta > 52) continue
      const age = elapsed + hazard.offset
      const cycle = Math.floor(age / hazard.period)
      if (age % hazard.period < hazard.warn || age % hazard.period > hazard.warn + hazard.active
        || this.hazardCycles[hazard.id] === cycle) continue
      this.hazardCycles[hazard.id] = cycle
      this.play(HAZARD_SFX[hazard.type], .46 * (1 - delta / 65), .93 + delta * .0017, .20)
    }
  }

  dispose() {
    this.clearVoiceQueue()
    if (this.context?.state !== 'closed') void this.context?.close()
    this.context = null
    this.previewDecoder = null
    this.buffers.clear()
    this.effects.clear()
  }
}
