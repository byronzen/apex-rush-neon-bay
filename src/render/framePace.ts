const FRAME_SAMPLES = 4096
const STEP_SAMPLES = 8192

class Samples {
  private readonly values: Float64Array
  private cursor = 0
  private count = 0

  constructor(capacity: number) {
    this.values = new Float64Array(capacity)
  }

  clear() {
    this.cursor = 0
    this.count = 0
  }

  add(value: number) {
    this.values[this.cursor] = value
    this.cursor = (this.cursor + 1) % this.values.length
    this.count = Math.min(this.count + 1, this.values.length)
  }

  summary() {
    if (!this.count) return { samples: 0, p50: 0, p95: 0, p99: 0, max: 0 }

    const sorted = this.values.slice(0, this.count).sort()
    const percentile = (fraction: number) => sorted[Math.ceil(sorted.length * fraction) - 1]
    return {
      samples: sorted.length, p50: percentile(0.5), p95: percentile(0.95),
      p99: percentile(0.99), max: sorted[sorted.length - 1],
    }
  }
}

export interface RenderStats {
  drawCalls: number
  triangles: number
  glError: number
}

export class FramePace {
  private readonly frameSamples = new Samples(FRAME_SAMPLES)
  private readonly stepSamples = new Samples(STEP_SAMPLES)
  private readonly workSamples = new Samples(FRAME_SAMPLES)
  private readonly health = new Samples(150)
  private healthFrames = 0
  private regressions = 0
  private collecting = false
  private frames = 0
  private peakDraws = 0
  private peakTriangles = 0
  private firstError = 0

  resetHealth() {
    this.health.clear()
    this.healthFrames = 0
    this.regressions = 0
  }

  recordStep(ms: number) {
    if (this.collecting) this.stepSamples.add(ms)
  }

  recordFrame(intervalMs: number, workMs: number, stats: RenderStats, mayDowngrade: boolean) {
    if (this.collecting) {
      if (this.frames && intervalMs > 0) this.frameSamples.add(intervalMs)
      this.workSamples.add(workMs)
      this.frames += 1
      this.peakDraws = Math.max(this.peakDraws, stats.drawCalls)
      this.peakTriangles = Math.max(this.peakTriangles, stats.triangles)
      this.firstError ||= stats.glError
    }
    if (!mayDowngrade || intervalMs <= 0 || intervalMs > 250) return false

    this.health.add(intervalMs)
    this.healthFrames += 1
    if (this.healthFrames < 150) return false

    const { p50, p95 } = this.health.summary()
    this.health.clear()
    this.healthFrames = 0
    this.regressions = p95 > 24 && p50 > 17.5 ? this.regressions + 1 : 0
    return this.regressions >= 2
  }

  benchmark(reset: boolean) {
    if (reset) {
      this.collecting = true
      this.frames = 0
      this.peakDraws = 0
      this.peakTriangles = 0
      this.firstError = 0
      this.frameSamples.clear()
      this.stepSamples.clear()
      this.workSamples.clear()
    }
    return {
      frames: this.frames,
      frameMs: this.frameSamples.summary(),
      simStepMs: this.stepSamples.summary(),
      workMs: this.workSamples.summary(),
      drawCalls: this.peakDraws,
      triangles: this.peakTriangles,
      glError: this.firstError,
    }
  }

  stopBenchmark() {
    this.collecting = false
  }
}
