import {
  BufferAttribute, BufferGeometry, ColorRepresentation, DoubleSide, Group, Mesh, MeshStandardMaterial, Vector3,
} from 'three'
import { COASTER, COASTER_PADS, FIRE_RAMP, RAMPS, TRACK_HALF_WIDTH, TRACK_LENGTH, WATER_START, trackAt } from '../../sim/track'
import { DecalGeometry, place } from './geometry'
import { lookdev, stageMaterial } from './lookdev'
import { makeRoadMaterial } from './materials'

const half = TRACK_HALF_WIDTH
const deckStep = 3.25
const chunkSize = 144
const marineStart = RAMPS[2].start
const deckCuts = [WATER_START, marineStart, ...RAMPS.flatMap((ramp) => [ramp.takeoff, ramp.landing])]
const lipWidth = (s: number) => half + 1.18*Math.max(0,Math.min(1,(s-COASTER.flare)/(COASTER.takeoff-COASTER.flare)))
const isDeck = (s: number): boolean => !trackAt(s).gap && (s < WATER_START || s >= marineStart)

export function nearby(s: number, focusS: number, back: number, forward: number): boolean {
  const offset = s - focusS
  return (offset >= -back && offset <= forward) ||
    (offset + TRACK_LENGTH <= forward && offset + TRACK_LENGTH >= -back) ||
    (offset - TRACK_LENGTH <= forward && offset - TRACK_LENGTH >= -back)
}

class RoadGeometry {
  private readonly positions: number[] = []
  private readonly uvs: number[] = []
  private readonly axes: number[] = []
  private readonly sides: number[] = []

  private push(position: Vector3, lane: number, s: number, pose: ReturnType<typeof trackAt>): void {
    this.positions.push(position.x, position.y, position.z)
    this.uvs.push(lane, s)
    this.axes.push(pose.tx, pose.ty, pose.tz)
    this.sides.push(pose.bx, pose.by, pose.bz)
  }

  strip(start: number, end: number, left: number, leftHeight: number, right: number, rightHeight: number,
    uvLeft: number, uvRight: number, endLeft = left, endRight = right, reverse = false): void {
    const a = trackAt(start)
    const b = trackAt(end)
    const p = place(a, left, leftHeight, 0, new Vector3())
    const q = place(b, endLeft, leftHeight, 0, new Vector3())
    const r = place(b, endRight, rightHeight, 0, new Vector3())
    const t = place(a, right, rightHeight, 0, new Vector3())
    this.push(p, uvLeft, start, a)
    if (reverse) { this.push(r,uvRight,end,b); this.push(q,uvLeft,end,b) }
    else { this.push(q,uvLeft,end,b); this.push(r,uvRight,end,b) }
    this.push(p, uvLeft, start, a)
    if (reverse) { this.push(t,uvRight,start,a); this.push(r,uvRight,end,b) }
    else { this.push(r,uvRight,end,b); this.push(t,uvRight,start,a) }
  }

  cap(s: number, front: boolean): void {
    const pose = trackAt(s)
    const order = front ? -1 : 1
    const width=s===COASTER.takeoff ? lipWidth(s)+.27 : half
    const thickness=s===COASTER.takeoff ? 1.28 : .72
    const a = place(pose, width * order, 0, 0, new Vector3())
    const b = place(pose, width * order, -thickness, 0, new Vector3())
    const c = place(pose, -width * order, -thickness, 0, new Vector3())
    const d = place(pose, -width * order, 0, 0, new Vector3())
    for (const vertex of [a, b, c, a, c, d]) this.push(vertex, 1.3, s, pose)
  }

  finish(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2))
    geometry.setAttribute('aDeckSide', new BufferAttribute(new Float32Array(this.sides),3))
    geometry.setAttribute('aDeckAxis', new BufferAttribute(new Float32Array(this.axes), 3))
    geometry.computeVertexNormals()
    geometry.computeBoundingSphere()
    return geometry
  }
}

function paint(decal: DecalGeometry, start: number, end: number, left: number, right: number,
  height: number, color: ColorRepresentation): void {
  const a = trackAt(start)
  const b = trackAt(end)
  decal.quad(
    place(a, left, height, 0, new Vector3()), place(b, left, height, 0, new Vector3()),
    place(b, right, height, 0, new Vector3()), place(a, right, height, 0, new Vector3()), color,
  )
}

function arrow(decal: DecalGeometry, s: number, lane: number, color: ColorRepresentation, scale = 1): void {
  const points = [
    [-0.9, -1.14], [-0.9, -0.25], [0, 1.21], [0.9, -0.25], [0.9, -1.14], [0, 0.16],
  ].map(([x, z]) => place(trackAt(s + z*scale), lane+x*scale, .046, 0, new Vector3()))
  decal.quad(points[0], points[1], points[2], points[5], color)
  decal.quad(points[2], points[3], points[4], points[5], color)
}

function makeDecals(start: number, end: number): BufferGeometry {
  const decals = new DecalGeometry()
  for (let s = Math.ceil(start / 8) * 8; s < end; s += 8) {
    if (!isDeck(s) || !isDeck(s + 2.5)) continue
    if (trackAt(s).stuntZone === 'coaster') continue
    for (const x of [-3.8, 0, 3.8]) paint(decals, s + 0.06, s + 2.44, x - 0.063, x + 0.063, 0.022, 0xc8d8de)
  }
  for (let s = Math.ceil(start / 3) * 3; s < end; s += 3) {
    if (!isDeck(s + 0.06) || !isDeck(s + 2.92)) continue
    const sector = trackAt(s).segment
    for (const side of [-1, 1]) {
      const x = side * (half - 0.37)
      paint(decals, s, s + 2.97, x - 0.042, x + 0.042, 0.026, sector === 3 ? 0xb7a072 : 0x88a6c1)
      if (s % 6 === 0) {
        const strip = sector === 3 || s>=COASTER.landing && s<2460 ? 0xffb14a : sector === 1 ? 0x35f2ec : side < 0 ? 0x45e2ff : 0xed5db3
        paint(decals, s + 0.29, s + 2.78, x + side * 0.18 - 0.067, x + side * 0.18 + 0.067, 0.031, strip)
      }
    }
  }
  for (const station of COASTER_PADS) {
    for (let i=0;i<3;i++) {
      const s=station+i*2.6;
      if (s>=start && s<end) arrow(decals,s,0,0x47ffe1,1.68)
    }
  }
  for (const ramp of RAMPS) {
    for (const s of [ramp.takeoff - 13, ramp.takeoff - 8, ramp.takeoff - 3,
      ramp.landing + 2.3, ramp.landing + 6.8, ramp.landing + 11.2]) {
      if (s < start || s >= end) continue
      for (const lane of [-4.25, 0, 4.25]) {
        arrow(decals, s, lane, s < ramp.takeoff ? 0xffdf46 : 0x4aeaff, 1.27)
      }
    }
    for (const lip of [ramp.takeoff - 0.75, ramp.landing + 0.6]) {
      if (lip < start || lip >= end) continue
      for (let lane = -half + 0.27; lane < half - 0.2; lane += 0.86) {
        paint(decals, lip - 0.32, lip + 0.27, lane, lane + 0.5, 0.034,
          lip < ramp.takeoff ? 0xffcd39 : 0x5ceaff)
      }
    }
  }
  for (const s of [3.5, 12.5, 19, TRACK_LENGTH - 1.64]) {
    if (s < start || s >= end) continue
    for (let i = 0; i < 14; i++) {
      const lane = -half + 0.4 + i * 1.02
      paint(decals, s + (i % 2) * 0.82, s + (i % 2 + 1) * 0.82, lane, lane + 0.99, 0.032, 0xe5f7ff)
    }
  }
  if (3980 >= start && 3980 < end) {
    for (const s of [3980, 3994, 4008, 4022, 4036]) {
      for (const lane of [-4.6, 0, 4.6]) arrow(decals, s, lane, 0x48e0ff, 1.44)
    }
  }
  return decals.finish()
}

export class Deck {
  private readonly markings = stageMaterial(new MeshStandardMaterial({ vertexColors: true, side: DoubleSide, roughness: .54,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1 }))
  private readonly chunks: { centre: number; group: Group }[] = []

  constructor(parent: Group) {
    const roadMaterial = makeRoadMaterial()
    for (let start = 0; start < TRACK_LENGTH; start += chunkSize) {
      const end = Math.min(start + chunkSize, TRACK_LENGTH)
      const group = new Group()
      const road = new RoadGeometry()
      const splits = [start, ...[...deckCuts,COASTER.first,COASTER.flare].filter((cut) => cut > start && cut < end), end].sort((a, b) => a - b)
      for (let i = 1; i < splits.length; i++) {
        const from = splits[i - 1]
        const to = splits[i]
        if (!isDeck((from + to) * 0.5)) continue
        const steelRide=from>=COASTER.first && from<COASTER.takeoff
        const step=steelRide ? 1.65 : deckStep
        for (let s = from; s < to; s += step) {
          const next = Math.min(to, s + step)
          road.strip(s, next, -half, 0, half, 0, -1, 1)
          if (s >= COASTER.entry && s < 2480) {
            road.strip(s,next,half,-.68,-half,-.68,1.42,1.46)
            if (steelRide) for (const side of [-1,1]) {
              const x=side*(lipWidth(s)+.27), xn=side*(lipWidth(next)+.27)
              // Outer web and return flange follow the full rolled track frame into the flared launch cap.
              road.strip(s,next,side*half,0,x,0,side,side*1.14,side*half,xn,side<0)
              road.strip(s,next,x,0,x,-1.28,1.23,1.31,xn,xn,side<0)
              road.strip(s,next,x,-1.28,side*(half-.40),-1.28,1.32,1.40,xn,side*(half-.40),side<0)
            }
            if ((s>=COASTER.landing || s<COASTER.first) && (s<FIRE_RAMP.takeoff || s>=FIRE_RAMP.landing)) {
              for (const side of [-1,1]) {
                const lane=side*(half+.14)
                road.strip(s,next,lane-.10,.89,lane+.10,.89,1.22,1.24)
                road.strip(s,next,lane+.10,.89,lane+.10,.73,1.24,1.25)
                road.strip(s,next,lane-.10,.73,lane-.10,.89,1.25,1.22)
              }
            }
          }
          if (!steelRide) {
            road.strip(s, next, -half - 0.27, -0.20, -half, 0, -1.18, -1)
            road.strip(s, next, half, 0, half + 0.27, -0.20, 1, 1.18)
            road.strip(s, next, -half - 0.27, -0.68, -half - 0.27, -0.20, -1.4, -1.18)
            road.strip(s, next, half + 0.27, -0.20, half + 0.27, -0.68, 1.18, 1.4)
          }
        }
        if (deckCuts.includes(from)) road.cap(from, false)
        if (deckCuts.includes(to)) road.cap(to, true)
      }
      const geometry = road.finish()
      if (geometry.getAttribute('position').count > 0) {
        const mesh = new Mesh(geometry, roadMaterial)
        mesh.layers.enable(2)
        mesh.receiveShadow = true
        group.add(mesh)
      } else geometry.dispose()
      const decals = makeDecals(start, end)
      if (decals.getAttribute('position').count > 0) {
        const mesh = new Mesh(decals, this.markings)
        mesh.receiveShadow = true
        mesh.layers.set(2)
        group.add(mesh)
      } else decals.dispose()
      this.chunks.push({ centre: (start + end) * 0.5, group })
      parent.add(group)
    }
  }

  update(s: number): void {
    this.markings.visible = lookdev.uLookStep.value >= 2
    const coasterView=s>=COASTER.entry-135 && s<COASTER.end+40
    const launch=s>=COASTER.takeoff && s<COASTER.landing
    for (const chunk of this.chunks) chunk.group.visible = nearby(chunk.centre,s,108,358) ||
      coasterView && chunk.centre>COASTER.entry-chunkSize*(launch ? 2.5 : .5) && chunk.centre<COASTER.end+chunkSize/2
  }
}
