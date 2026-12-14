import { PerspectiveCamera, Quaternion, Vector3 } from 'three'
import type { Phase } from '../sim/types'
import { COASTER, FIRE_RAMP, coasterLandmark, sampleTrack, trackAt } from '../sim/track'
import { PODIUM, PODIUM_RANKS, podiumRankAt, type PodiumRank } from '../sim/podium'
import { place } from './world/geometry'
import type { VehicleActor } from './VehicleActor'

export type SceneView = 'garage' | 'race' | 'victory' | 'results'

export interface StageAnchor {
  x: number
  y: number
  z: number
  yaw: number
  s: number
}

type Tiers = Readonly<Record<PodiumRank, { x: number; y: number; z: number }>>
const ease = (time: number) => {
  const u = Math.max(0, Math.min(1, time))
  return u * u * (3 - 2 * u)
}

export class CameraDirector {
  readonly camera = new PerspectiveCamera(58, 1, .15, 1150)
  private readonly eye = new Vector3()
  private readonly aim = new Vector3()
  private readonly look = new Vector3()
  private readonly next = trackAt(0)
  private readonly road = trackAt(0)
  private readonly wantedUp = new Vector3()
  private readonly upRotation = new Quaternion()
  private readonly identity = new Quaternion()
  private readonly priorEye = new Vector3()
  private readonly priorAim = new Vector3()
  private readonly sight = new Vector3()
  private readonly side = new Vector3()
  private readonly separation = new Vector3()
  private previousShot = ''
  private close = false

  changeView() {
    this.close = !this.close
    return this.close
  }

  reset() {
    this.previousShot = ''
    this.close = false
  }

  update(
    view: SceneView, actor: VehicleActor, s: number, phase: Phase | null,
    phaseTime: number, time: number, dt: number, snap: boolean, anchor?: StageAnchor, inspectionPlate = false, coasterWide = false,
    tiers?: Tiers, racers?: Iterable<VehicleActor>,
  ) {
    const portrait = this.camera.aspect < 1
    let fov = portrait ? 65 : 58
    let shot: string = view
    const position = actor.root.position
    const road=sampleTrack(s,this.road)
    const heading = view==='race' ? road.yaw : Math.atan2(actor.forward.x,actor.forward.z)
    this.wantedUp.set(0,1,0)

    if (view === 'race' && inspectionPlate) {
      // A longer lens separates the fixed convoy from the four industrial stations down the straight.
      sampleTrack(s+36,this.next)
      const sin=Math.sin(heading), cos=Math.cos(heading)
      this.eye.set(position.x-sin*27+cos*2.65,position.y+6.85,position.z-cos*27-sin*2.65)
      this.aim.set(this.next.x,this.next.y+1.55,this.next.z)
      fov = 33
      shot = 'industrial-inspection'
    } else if (view === 'race' && coasterWide && s>=COASTER.entry && s<COASTER.end) {
      const extent=Math.max(1,1.30/this.camera.aspect)
      const eye=coasterLandmark(62-97*extent,27+16*extent,-64*extent)
      const target=coasterLandmark(62,27,0)
      this.eye.set(eye.x,eye.y,eye.z)
      this.aim.set(target.x,target.y,target.z)
      fov=56
      shot='coaster-wide'
    } else if (view==='race' && road.stuntZone==='coaster-launch') {
      // Track alongside the flight, low enough to silhouette the car above the receiving bridge.
      place(road,-36,-8,-27,this.eye)
      place(road,0,.50,19,this.aim)
      fov=portrait ? 53 : 40
      shot='coaster-launch'
    } else if (view==='race' && road.stuntZone==='coaster') {
      this.wantedUp.set(road.nx,road.ny,road.nz)
      const apex=ease((-road.ny-.28)/.72)
      const climb=ease(road.loopProgress/.14)*(1.-ease((road.loopProgress-.20)/.18))
      const distance=(this.close ? 6.4 : 9.3)+(actor.state?.speed ?? 0)*.02+apex*4.8+climb*3.
      this.eye.copy(position).addScaledVector(this.wantedUp,(portrait ? 3.6 : 2.95)+apex*2.2)
      this.eye.x-=road.tx*distance; this.eye.y-=road.ty*distance; this.eye.z-=road.tz*distance
      const shoulder=apex*9.+climb*10.8
      this.eye.x+=road.bx*shoulder; this.eye.y+=road.by*shoulder; this.eye.z+=road.bz*shoulder
      sampleTrack(s+9,this.next)
      this.aim.set(this.next.x,this.next.y,this.next.z).addScaledVector(this.wantedUp,.82+apex*2.8)
      const lane=(actor.state?.lane ?? 0)*.65
      this.aim.x+=road.bx*lane; this.aim.y+=road.by*lane; this.aim.z+=road.bz*lane
      fov=portrait ? 70 : 65
      shot='coaster-chase'
    } else if (view==='race' && s>=FIRE_RAMP.start && s<FIRE_RAMP.landing) {
      const crest=ease((s-FIRE_RAMP.start)/36)*(1.-ease((s-FIRE_RAMP.takeoff)/22))
      const speed=actor.state?.speed ?? 0
      const sin=Math.sin(heading), cos=Math.cos(heading)
      const trail=(portrait ? 12.8 : 9.0)+speed*.018+crest*7.1
      this.eye.set(position.x-sin*trail+cos*crest*2.15,position.y+3.65+crest*2.35,position.z-cos*trail-sin*crest*2.15)
      sampleTrack(s+26,this.next)
      this.aim.set(this.next.x,this.next.y+1.13-crest*4.7,this.next.z)
      fov=portrait ? 68 : 63
      shot='ring-chase'
    } else if (view === 'garage' && anchor) {
      const angle = anchor.yaw + Math.PI - .34 + .07 * Math.sin(time * .31)
      const distance = portrait ? 12.6 : 9.8 * Math.max(1, 2.16 / this.camera.aspect)
      this.orbit(anchor, angle, distance, 3.18, portrait ? .82 : 1.08, portrait ? -.83 : 3.78)
      fov = portrait ? 63 : 49
    } else if ((view === 'victory' && phaseTime >= PODIUM.rank3At || view === 'results') && anchor && tiers) {
      fov = this.podiumShot(anchor, tiers, phaseTime)
      shot = 'podium'
    } else if (view === 'victory') {
      const angle = heading + Math.PI * .84 + phaseTime * .18
      this.orbit(position, angle, 6.95, 1.9, .72, .12)
      fov = portrait ? 58 : 48
      shot = 'finish'
    } else if (phase === 'countdown' && phaseTime < 3.2) {
      const first = phaseTime < 1.6
      const angle = first ? heading + .62 + phaseTime * .48 : heading + Math.PI * .89 + (phaseTime - 1.6) * .24
      this.orbit(position, angle, first ? 13.4 : 7.5, first ? 4.4 : 1.83, .8, first ? .1 : 0)
      fov = first ? (portrait ? 66 : 56) : (portrait ? 61 : 52)
      shot = first ? 'grid-wide' : 'grid-front'
    } else {
      const state = actor.state
      const speed = state?.speed ?? 0
      const lane = state?.lane ?? 0
      sampleTrack(s + (portrait ? 21 : 18), this.next)
      const wideGrid = !portrait && phase === 'countdown'
      const industrial = !portrait && this.next.segment === 3
      const followDistance = portrait ? 13.65 : wideGrid ? 16.75 : industrial ? 10.35 : 9.5
      const followHeight = portrait ? 4.8 : wideGrid ? 4.32 : 3.66
      const distance = followDistance + speed * .026 - (this.close ? 2.75 : 0)
      const lateral = wideGrid ? -lane : (state?.yaw ?? 0) * .85
      const shake = Math.min(.19, (state?.damageFlash ?? 0) * .26)
      this.eye.set(
        position.x - Math.sin(heading) * distance + Math.cos(heading) * lateral + Math.sin(time * 97) * shake,
        position.y + followHeight - (this.close ? .63 : 0) + Math.sin(time * 79) * shake * .65,
        position.z - Math.cos(heading) * distance - Math.sin(heading) * lateral,
      )
      const anticipatedHeight = state?.airborne ? position.y + .05 : this.next.y * .31 + position.y * .69
      // Leave screen space for the controls while keeping the grid and the S4 pack in view.
      const aimLane = wideGrid ? -3.5 : lane * .32 - (industrial ? 1.85 : 0)
      const aimHeight = wideGrid ? 4.7 : portrait ? .30 : .8
      this.aim.set(
        this.next.x + Math.cos(heading) * aimLane,
        anticipatedHeight + aimHeight,
        this.next.z - Math.sin(heading) * aimLane,
      )
      if (state?.airborne || state?.boostKind === 'nitro' && state.boostTime > 0) fov = portrait ? 72 : 70
      else if (state && state.boostTime > 0) fov = portrait ? 68 : 63
      shot = 'chase'
    }

    const stuntBlend=(shot.startsWith('coaster-') || this.previousShot.startsWith('coaster-')) && view==='race'
    const cut = snap || shot === 'podium' || !this.previousShot || shot !== this.previousShot && !stuntBlend
    const blend = cut ? 1 : 1 - Math.exp(-dt * (shot === 'chase' ? 11 : 7))
    const positionBlend = stuntBlend && (shot==='coaster-wide' || this.previousShot==='coaster-wide') && !cut ?
      1-Math.exp(-dt*4.2) : blend
    this.camera.position.lerp(this.eye, positionBlend)
    this.look.lerp(this.aim, positionBlend)
    // The chase camera and the car behind can still be over the ramp after the player lands.
    const ringRunout = shot==='chase' && s>=FIRE_RAMP.landing && s<FIRE_RAMP.end
    if (racers && (ringRunout || shot==='coaster-chase' || shot==='ring-chase' || shot==='coaster-launch')) {
      const up=this.wantedUp
      this.sight.subVectors(position,this.camera.position)
      this.sight.addScaledVector(up,-this.sight.dot(up)).normalize()
      this.side.crossVectors(up,this.sight)
      let lift=0
      for (const rival of racers) {
        if (rival===actor || !rival.root.visible) continue
        this.separation.subVectors(rival.root.position,this.camera.position)
        const ahead=this.separation.dot(this.sight), across=Math.abs(this.separation.dot(this.side))
        const height=this.separation.dot(up)
        if (height>4.5 || height < -3.7) continue
        const corridor=ease((ahead+4)/2)*ease((10-ahead)/3)*ease((4.0-across)/1.5)
        lift=Math.max(lift,(3.7+height)*corridor)
      }
      this.camera.position.addScaledVector(up,lift)
    }
    const lens = this.camera.fov + (fov - this.camera.fov) * (cut ? 1 : 1 - Math.exp(-dt * 5))
    if (Math.abs(lens - this.camera.fov) > .015) {
      this.camera.fov = lens
      this.camera.updateProjectionMatrix()
    }
    this.upRotation.setFromUnitVectors(this.camera.up,this.wantedUp)
    this.identity.identity().slerp(this.upRotation,cut ? 1 : 1-Math.exp(-dt*17))
    this.camera.up.applyQuaternion(this.identity).normalize()
    this.camera.lookAt(this.look)
    this.camera.updateMatrixWorld()
    this.previousShot = shot
  }

  private spotlight(rank: PodiumRank, progress: number, tiers: Tiers, eye: Vector3, aim: Vector3) {
    const { x, y, z } = tiers[rank]
    const u = ease(progress)
    const side = rank === 3 ? 1.18 - .74 * u : rank === 2 ? -1.24 + .70 * u : -.65 + .42 * u
    const height = rank === 1 ? .70 - .32 * u : 1.37 - .14 * u
    const distance = rank === 1 ? 5.37 - .92 * u : 5.12 - .54 * u
    eye.set(x + side, y + height, z + distance)
    aim.set(x, y + (rank === 1 ? .79 : .66), z)
    return (this.camera.aspect < 1 ? 53 : 43) - (rank === 1 ? 2 * u : 0)
  }

  private podiumShot(anchor: StageAnchor, tiers: Tiers, time: number) {
    const rank = podiumRankAt(time)
    let fov: number
    if (rank) {
      const { start, end } = PODIUM_RANKS[rank]
      fov = this.spotlight(rank, (time - start) / (end - start), tiers, this.eye, this.aim)
    } else {
      const portrait=this.camera.aspect<1
      const distance=portrait ? 18.0 : 15.6
      // Fit the front corners of the actual car fan; the arch uprights may sit outside a portrait crop.
      fov=portrait ? Math.max(60,2*Math.atan(6.48/(distance*this.camera.aspect))*180/Math.PI) : 48
      this.eye.set(0,portrait ? 4.85 : 4.45,distance)
      this.aim.set(0,portrait ? 2.10 : 2.85,-1.4)
    }
    const start = rank ? PODIUM_RANKS[rank].start : PODIUM.groupAt
    const transition = ease((time - start) / (rank ? .72 : 1.32))
    if (rank !== 3 && transition < 1) {
      const previous = rank === 2 ? 3 : rank === 1 ? 2 : 1
      const priorLens = this.spotlight(previous, 1, tiers, this.priorEye, this.priorAim)
      this.eye.lerp(this.priorEye, 1 - transition)
      this.aim.lerp(this.priorAim, 1 - transition)
      fov = priorLens + (fov - priorLens) * transition
    }
    place(anchor, this.eye.x, this.eye.y, this.eye.z, this.eye)
    place(anchor, this.aim.x, this.aim.y, this.aim.z, this.aim)
    return fov
  }

  private orbit(
    center: { x: number; y: number; z: number }, angle: number, distance: number,
    height: number, lookHeight: number, frameLeft: number,
  ) {
    this.eye.set(center.x + Math.sin(angle) * distance, center.y + height, center.z - Math.cos(angle) * distance)
    this.aim.set(center.x + Math.cos(angle) * frameLeft, center.y + lookHeight, center.z + Math.sin(angle) * frameLeft)
  }
}
