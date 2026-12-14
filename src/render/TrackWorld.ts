import { BufferGeometry, DirectionalLight, Group, InstancedMesh, Material, Object3D, PerspectiveCamera, PointLight, Scene, Vector3, WebGLRenderer } from 'three'
import type { SharedTextures } from './AssetManager'
import type { RaceSim } from '../sim/raceSim'
import { PODIUM } from '../sim/podium'
import { COASTER, FIRE_RAMP, RING_STATIONS, TRACK_HALF_WIDTH, WATER_START, sampleTrack, trackAt } from '../sim/track'
import type { Quality } from '../sim/types'
import { Atmosphere } from './world/Atmosphere'
import { Deck } from './world/Deck'
import { Mechanisms, WorldView } from './world/Mechanisms'
import { PodiumHarbor } from './world/PodiumHarbor'
import { AMBER, MAGENTA, SIGNAL, Scenery, stagePose } from './world/Scenery'
import { lookdev } from './world/lookdev'
import { fixtures, makeKitPbrMaterial, place } from './world/geometry'

export { STAGES, stagePose } from './world/Scenery'

const stages = { garage: stagePose('garage'), podium: stagePose('podium') }

function stageKey(group: Group, stage: ReturnType<typeof stagePose>, color: number,
  intensity: number, lane: number, height: number, forward: number): void {
  const light = new DirectionalLight(color, intensity)
  place(stage, lane, height, forward, light.position)
  place(stage, 0, 1.04, 0, light.target.position)
  light.layers.enableAll()
  group.add(light, light.target)
}

export class TrackWorld {
  private readonly root = new Group()
  private readonly circuit = new Group()
  private readonly garageLighting = new Group()
  private readonly podiumLighting = new Group()
  private readonly deck: Deck
  private readonly scenery: Scenery
  private readonly weather: Atmosphere
  private readonly mechanisms: Mechanisms
  private readonly harbor: PodiumHarbor
  private readonly trackPose = trackAt(0)
  private readonly signalPose = trackAt(0)
  private readonly reflectionPoint = new Vector3()
  private reflectionStation = -1
  private podiumReflection = false

  constructor(scene: Scene, props: ReadonlyMap<string, Object3D>, maps: SharedTextures, renderer?: WebGLRenderer) {
    this.root.name = 'Neon Bay Circuit'
    scene.add(this.root)
    this.root.add(this.circuit)
    this.weather = new Atmosphere(scene, this.root, maps, renderer)
    this.deck = new Deck(this.circuit)
    const kitPbr = makeKitPbrMaterial(lookdev, maps)
    this.scenery = new Scenery(this.circuit, props, kitPbr, maps)
    this.mechanisms = new Mechanisms(this.circuit, props, kitPbr, maps)
    // Circuit positions are baked into vertices and instance buffers. The moving lights,
    // weather and podium are siblings, and keep their automatic matrix updates.
    this.root.matrixAutoUpdate = false
    this.circuit.traverse(node => {
      node.updateMatrix()
      node.matrixAutoUpdate = false
    })
    this.harbor = new PodiumHarbor(this.root, stages.podium, props, kitPbr, maps)
    stageKey(this.garageLighting, stages.garage, 0xe1edff, 2.15, 1.9, 4, 5.1)
    stageKey(this.podiumLighting, stages.podium, 0xffebd9, 2.8, -1.4, 3.7, 4.8)
    const cyanRim = new PointLight(0x49c6e1, 10, 6.8)
    const amberRim = new PointLight(0xffa04c, 13, 8.5)
    place(stages.podium, -4.6, 2.35, -2.15, cyanRim.position)
    place(stages.podium, 3.55, 2.6, -1.8, amberRim.position)
    cyanRim.layers.enableAll()
    amberRim.layers.enableAll()
    this.podiumLighting.add(cyanRim, amberRim)
    this.garageLighting.visible = false
    this.podiumLighting.visible = false
    this.root.add(this.garageLighting, this.podiumLighting)
  }

  update(sim: RaceSim | null, focusS: number, time: number, quality: Quality, view: WorldView, eye: Vector3,
    ceremonyTime = view === 'results' ? PODIUM.duration : sim?.phaseTime ?? 0, inspectionPlate = false): void {
    const isGarage = view === 'garage'
    const isPodium = view === 'results' || view === 'victory' && (sim?.phaseTime ?? 0) >= PODIUM.rank3At
    const stage = isGarage ? stages.garage : isPodium ? stages.podium : null
    const pose = stage ?? sampleTrack(focusS, this.trackPose)
    this.circuit.visible = !isPodium
    if (!isPodium) {
      this.deck.update(focusS)
      this.scenery.update(focusS, quality, isGarage)
    }
    // Preserve the submitted fireball and hammer from the original locked plate across the storm exposure.
    this.mechanisms.update(sim, focusS, time, quality, view, inspectionPlate ? 3818/60 : sim?.elapsed ?? 0)
    this.weather.update(pose, focusS, time, quality, this.mechanisms.flash, !!stage, eye,
      isGarage ? .61 : 1, sim?.elapsed ?? 0)
    this.weather.accent(this.mechanisms.key, this.mechanisms.keyColor, this.mechanisms.intensity)
    this.garageLighting.visible = isGarage && lookdev.uLookStep.value >= 5
    this.podiumLighting.visible = isPodium && lookdev.uLookStep.value >= 5
    this.harbor.update(isPodium, ceremonyTime, quality)
    this.reflectSignals(focusS, isPodium)
  }

  get podiumTiers() { return this.harbor.tiers }

  get weatherFlash() {
    return this.mechanisms.flash
  }

  get raining() {
    return this.weather.raining
  }

  get drops() { return this.weather.drops }
  get splashes() { return this.weather.impacts }
  get lightningSegments() { return this.weather.lightningSegments }

  captureComposition(camera: PerspectiveCamera) {
    return {
      subjects: this.circuit.visible ? {...this.scenery.captureSubjects(camera),...this.mechanisms.captureSubjects(camera)} : {},
      hazardPose: this.mechanisms.capturePose(), bolt: this.weather.lightningProjection(camera),
      podium: this.harbor.captureState(camera),
    }
  }

  private reflectSignals(focusS: number, isPodium: boolean): void {
    const ringBay=focusS>=FIRE_RAMP.start-170 && focusS<FIRE_RAMP.landing+60
    this.weather.ringReflections(ringBay)
    if (ringBay) {
      if (this.reflectionStation!==FIRE_RAMP.takeoff) {
        for (const [i,station] of RING_STATIONS.entries()) {
          const p=sampleTrack(station,this.signalPose)
          this.weather.reflect(i,this.reflectionPoint.set(p.x,p.y+1.05,p.z),0xff7a23,2.65)
        }
        const lantern=fixtures.landingLantern
        const end=sampleTrack(lantern.station,this.signalPose)
        this.weather.reflect(5,place(end,TRACK_HALF_WIDTH+.75-2.12*lantern.reach,5.18*lantern.rise,0,this.reflectionPoint),0xffa24e,1.15)
        this.reflectionStation=FIRE_RAMP.takeoff
      }
      return
    }
    if (focusS >= COASTER.entry && focusS < 2460) {
      const firstLamp = COASTER.landing+4
      const row = Math.max(0, Math.round((focusS-firstLamp)/24)-1)
      const station = firstLamp+24*row
      if (this.reflectionStation === station) return
      this.reflectionStation = station
      for (let i=0; i<6; i++) {
        const source = sampleTrack(station+24*Math.floor(i/2),this.signalPose)
        const side = i%2 ? 1 : -1
        this.weather.reflect(i,place(source,side*(TRACK_HALF_WIDTH+.75-2.12),5.18,0,this.reflectionPoint),0xff9c47,1.12)
      }
      return
    }
    const inChannel = focusS >= WATER_START - 20 && focusS < 4690
    const station = inChannel ? WATER_START + 10 + Math.round((focusS - WATER_START - 10) / 18) * 18 :
      Math.floor(focusS / 16) * 16
    if (station === this.reflectionStation && isPodium === this.podiumReflection) return
    this.reflectionStation = station
    this.podiumReflection = isPodium
    for (let i = 0; i < 6; i++) {
      const side = i % 2 ? 1 : -1
      const row = Math.floor(i / 2) * (inChannel ? 18 : 16)
      const source = isPodium ? stages.podium : sampleTrack(station + row, this.signalPose)
      if (isPodium) {
        const lamp = i < 2 || i >= 4
        place(source, side*(i<2 ? 6.15 : i<4 ? 6.82 : 10.7), i<2 ? 7.55 : i<4 ? 5.4 : 11.4,
          i<4 ? -6.8 : -10.7, this.reflectionPoint)
        this.weather.reflect(i,this.reflectionPoint,lamp ? AMBER : SIGNAL,1.15)
      } else {
        const lane = side*(TRACK_HALF_WIDTH + (inChannel ? 1.35 : .09))
        place(source,lane,inChannel ? .94 : .86,0,this.reflectionPoint)
        this.weather.reflect(i,this.reflectionPoint,side<0 ? SIGNAL : MAGENTA,inChannel ? 1.15 : .78)
      }
    }
  }

  dispose(): void {
    this.weather.dispose()
    this.scenery.dispose()
    this.harbor.dispose()
    const geometries = new Set<BufferGeometry>()
    const materials = new Set<Material>()
    this.root.traverse((object) => {
      if (object instanceof InstancedMesh) object.dispose()
      const mesh = object as Object3D & { geometry?: BufferGeometry; material?: Material | Material[] }
      if (mesh.geometry) geometries.add(mesh.geometry)
      if (Array.isArray(mesh.material)) for (const material of mesh.material) materials.add(material)
      else if (mesh.material) materials.add(mesh.material)
    })
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    this.root.removeFromParent()
  }
}
