import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, ColorRepresentation,
  AdditiveBlending, ConeGeometry, DoubleSide, DynamicDrawUsage, InstancedMesh, Material, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, ShaderMaterial,
  Object3D, PerspectiveCamera, Quaternion, SRGBColorSpace, Vector3,
} from 'three'
import type { SharedTextures } from '../AssetManager'
import { COASTER, FIRE_RAMP, SEA_LEVEL, TRACK_HALF_WIDTH, type TrackSample } from '../../sim/track'
import { heightNormal, lookdev, stageMaterial } from './lookdev'

// Model-local optical centres, measured on the exported GLBs. Local -X faces the road.
export const fixtures = {
  flame: { base: 7.85, inset: 1.48, height: 1.06 },
  laser: { base: 7.85, inset: 2.28, height: 3.22 },
  lamp: { base: TRACK_HALF_WIDTH + .43, inset: 1.92, height: 5.92, spacing: 40 },
  landingLantern: { station: COASTER.landing+4+24*Math.ceil((FIRE_RAMP.landing-COASTER.landing-4)/24),
    reach: 2.50, rise: 2.80 },
} as const

export function curbYaw(side: number): number {
  return (side < 0 ? Math.PI : 0) + side*.10
}

export function fixtureMouth(pose: TrackPose, side: number, fixture: typeof fixtures.flame | typeof fixtures.laser,
  stationOffset: number, barrelOffset: number, target: Vector3): Vector3 {
  const yaw = curbYaw(side), cos = Math.cos(yaw), sin = Math.sin(yaw)
  return place(pose, side*fixture.base - fixture.inset*cos + barrelOffset*sin, fixture.height,
    stationOffset + fixture.inset*sin + barrelOffset*cos, target)
}

export type TrackPose = Pick<TrackSample, 'x' | 'y' | 'z' | 'yaw'> | TrackSample

const frameMatrix = new Matrix4(), frameSide = new Vector3(), frameUp = new Vector3(), frameForward = new Vector3()
export function trackRotation(pose: TrackSample, target: Quaternion): Quaternion {
  return target.setFromRotationMatrix(frameMatrix.makeBasis(frameSide.set(pose.bx,pose.by,pose.bz),
    frameUp.set(pose.nx,pose.ny,pose.nz),frameForward.set(pose.tx,pose.ty,pose.tz)))
}

export function place(pose: TrackPose, x: number, y: number, z: number, target: Vector3): Vector3 {
  if ('tx' in pose) return target.set(pose.x+pose.bx*x+pose.nx*y+pose.tx*z,
    pose.y+pose.by*x+pose.ny*y+pose.ty*z, pose.z+pose.bz*x+pose.nz*y+pose.tz*z)
  const sin = Math.sin(pose.yaw)
  const cos = Math.cos(pose.yaw)
  return target.set(pose.x + cos * x + sin * z, pose.y + y, pose.z - sin * x + cos * z)
}

export interface Form {
  s: number
  matrix: Matrix4
  color: Color
  detail: boolean
}

const up = new Vector3(0, 1, 0)
const forward = new Vector3(0, 0, 1)
const side = new Vector3(1, 0, 0)
const formPosition = new Vector3()
const formScale = new Vector3()
const formRotation = new Quaternion()
const formPitch = new Quaternion()
const formDelta = new Vector3()

export function form(s: number, pose: TrackPose, x: number, y: number, z: number, width: number,
  height: number, depth: number, color: ColorRepresentation, yaw = 0, detail = false, pitch = 0): Form {
  place(pose, x, y, z, formPosition)
  formScale.set(width, height, depth)
  if ('tx' in pose) {
    trackRotation(pose, formRotation)
    if (yaw) formRotation.multiply(formPitch.setFromAxisAngle(up,yaw))
  } else formRotation.setFromAxisAngle(up, pose.yaw + yaw)
  if (pitch) formRotation.multiply(formPitch.setFromAxisAngle(side, pitch))
  return { s, matrix: new Matrix4().compose(formPosition, formRotation, formScale), color: new Color(color), detail }
}

export function span(s: number, a: Vector3, b: Vector3, width: number, color: ColorRepresentation,
  detail = false): Form {
  orientSpan(a, b, width)
  return { s, matrix: new Matrix4().compose(formPosition, formRotation, formScale), color: new Color(color), detail }
}

function orientSpan(a: Vector3, b: Vector3, width: number): void {
  formPosition.addVectors(a, b).multiplyScalar(0.5)
  formDelta.subVectors(b, a)
  const length = formDelta.length()
  formRotation.setFromUnitVectors(forward, formDelta.multiplyScalar(1 / Math.max(length, 0.00001)))
  formScale.set(width, width, Math.max(length, 0.00001))
}

export class ShapeBatch {
  readonly mesh: InstancedMesh
  private readonly matrix = new Matrix4()
  private readonly color = new Color()
  private count = 0

  constructor(parent: Object3D, geometry: BufferGeometry, material: Material, private readonly capacity: number,
    layer: number) {
    this.mesh = new InstancedMesh(geometry, material, capacity)
    this.mesh.layers.set(layer)
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    this.mesh.frustumCulled = false
    this.mesh.count = 0
    this.mesh.visible = false
    this.mesh.setColorAt(0, this.color)
    this.mesh.instanceColor?.setUsage(DynamicDrawUsage)
    parent.add(this.mesh)
  }

  begin(): void {
    this.count = 0
  }

  add(matrix: Matrix4, color: Color): void {
    if (this.count >= this.capacity) return
    this.mesh.setMatrixAt(this.count, matrix)
    this.mesh.setColorAt(this.count, color)
    this.count += 1
  }

  pose(x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number,
    color: ColorRepresentation, strength = 1, pitch = 0): void {
    formPosition.set(x, y, z)
    formScale.set(sx, sy, sz)
    formRotation.setFromAxisAngle(up, yaw)
    if (pitch) formRotation.multiply(formPitch.setFromAxisAngle(side, pitch))
    this.add(this.matrix.compose(formPosition, formRotation, formScale), this.color.set(color).multiplyScalar(strength))
  }

  beam(a: Vector3, b: Vector3, width: number, color: ColorRepresentation, strength = 1): void {
    orientSpan(a, b, width)
    this.add(this.matrix.compose(formPosition, formRotation, formScale), this.color.set(color).multiplyScalar(strength))
  }

  end(): void {
    this.mesh.count = this.count
    this.mesh.visible = this.count > 0
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }
}

// Capture checks query the submitted instances, including tier culling and the actual camera.
export function projectedInstances(mesh: InstancedMesh, camera: PerspectiveCamera, local: Vector3) {
  const found: { x:number; y:number; distance:number }[] = []
  const matrix = new Matrix4(), point = new Vector3()
  if (!mesh.visible) return found
  for (let i=0;i<mesh.count;i++) {
    mesh.getMatrixAt(i,matrix)
    point.copy(local).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld)
    const distance = point.distanceTo(camera.position)
    point.project(camera)
    if (point.z < -1 || point.z > 1 || Math.abs(point.x)>.98 || Math.abs(point.y)>.96) continue
    found.push({ x: .5+.5*point.x, y: .5-.5*point.y, distance })
  }
  return found.sort((a,b)=>a.distance-b.distance)
}

export class DecalGeometry {
  private readonly positions: number[] = []
  private readonly colors: number[] = []
  private readonly color = new Color()

  triangle(a: Vector3, b: Vector3, c: Vector3, color: ColorRepresentation): void {
    this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
    this.color.set(color)
    for (let i = 0; i < 3; i++) this.colors.push(this.color.r, this.color.g, this.color.b)
  }

  quad(a: Vector3, b: Vector3, c: Vector3, d: Vector3, color: ColorRepresentation): void {
    this.triangle(a, b, c, color)
    this.triangle(a, c, d, color)
  }

  finish(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.positions), 3))
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.colors), 3))
    geometry.computeVertexNormals()
    geometry.computeBoundingSphere()
    return geometry
  }
}

export const SIGNS = [
  ['APEX RUSH', 'NEON BAY GRAND CIRCUIT', '#00e5ff'],
  ['NEON BAY', 'COASTAL EXPRESSWAY', '#ff9b54'],
  ['SKY COASTER', 'TRIPLE LOOP / CYAN BOOST', '#00e5ff'],
  ['FIRE WHEELS', 'FIVE RING CHANNEL', '#ffe14d'],
  ['LANTERN PIER', 'LANDING BOOST', '#ffe14d'],
  ['INDUSTRIAL LAB', 'ACTIVE TEST ZONE', '#ff5a1f'],
  ['MARINE LINK', 'HYDROFOIL CHANNEL', '#00e5ff'],
  ['FINISH', 'NEON BAY GRAND CIRCUIT', '#34f5a4'],
  ['STORM BRIDGE', 'HIGH WIND WARNING', '#00e5ff'],
  ['NEON BAY', 'CHAMPION PODIUM', '#ff2e7e'],
  ['GARAGE', 'COASTAL RACE DIVISION', '#00e5ff'],
  ['FIRE ZONE', 'ALTERNATE LANES', '#ff5a1f'],
] as const

export interface Sign {
  s: number
  pose: TrackPose
  x: number
  y: number
  z: number
  width: number
  height: number
  face: number
  reverse?: boolean
}

const atlasCols = 3
const atlasRows = 4

export function makeSignMaterial(): MeshBasicMaterial {
  const canvas = document.createElement('canvas')
  canvas.width = 768
  canvas.height = 512
  const context = canvas.getContext('2d')!
  for (const [i, [title, subtitle, hue]] of SIGNS.entries()) {
    const x = i % atlasCols * 256
    const y = Math.floor(i / atlasCols) * 128
    context.fillStyle = '#0b1827'
    context.fillRect(x, y, 256, 128)
    context.fillStyle = '#14263d'
    context.fillRect(x + 4, y + 7, 247, 111)
    context.strokeStyle = hue
    context.lineWidth = 2
    context.strokeRect(x + 6, y + 8, 243, 112)
    context.fillStyle = hue
    context.fillRect(x + 15, y + 25, 4, 67)
    context.font = '700 26px system-ui'
    context.fillStyle = '#eff9ff'
    context.fillText(title, x + 29, y + 57, 201)
    context.font = '700 12px monospace'
    context.fillStyle = hue
    context.fillText(subtitle, x + 30, y + 84, 197)
    for (let slat = 0; slat < 3; slat++) {
      context.fillRect(x + 209 + slat * 9, y + 102, 6, 3)
    }
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return new MeshBasicMaterial({ map: texture, side: DoubleSide })
}

export function makePodiumSignMaterial(): MeshBasicMaterial {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 256
  const context = canvas.getContext('2d')!
  const [brand, title, hue] = SIGNS[9]
  const backdrop = context.createLinearGradient(0, 0, 0, canvas.height)
  backdrop.addColorStop(0, '#17243d')
  backdrop.addColorStop(1, '#0a1225')
  context.fillStyle = backdrop
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.strokeStyle = hue
  context.lineWidth = 5
  context.strokeRect(16, 16, canvas.width - 32, canvas.height - 32)
  context.textAlign = 'center'
  context.font = '700 35px system-ui'
  context.fillStyle = '#86efff'
  context.fillText(brand, 512, 82)
  context.font = '800 76px system-ui'
  context.fillStyle = '#f1f9ff'
  context.fillText(title, 512, 180, 932)
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return new MeshBasicMaterial({ map: texture, side: DoubleSide })
}

export function buildSigns(signs: readonly Sign[], material: MeshBasicMaterial, layer: number,
  cols = atlasCols, rows = atlasRows): Mesh {
  const vertices: number[] = []
  const texcoords: number[] = []
  const leftBottom = new Vector3()
  const leftTop = new Vector3()
  const rightBottom = new Vector3()
  const rightTop = new Vector3()
  for (const sign of signs) {
    const halfW = sign.width * (sign.reverse ? -0.5 : 0.5)
    const halfH = sign.height * 0.5
    place(sign.pose, sign.x + halfW, sign.y - halfH, sign.z, leftBottom)
    place(sign.pose, sign.x + halfW, sign.y + halfH, sign.z, leftTop)
    place(sign.pose, sign.x - halfW, sign.y - halfH, sign.z, rightBottom)
    place(sign.pose, sign.x - halfW, sign.y + halfH, sign.z, rightTop)
    vertices.push(...leftBottom, ...rightBottom, ...rightTop, ...leftBottom, ...rightTop, ...leftTop)
    const u0 = (sign.face % cols + 0.004) / cols
    const u1 = u0 + 0.992 / cols
    const v1 = 1 - (Math.floor(sign.face / cols) + 0.004) / rows
    const v0 = v1 - 0.992 / rows
    texcoords.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1)
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3))
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(texcoords), 2))
  geometry.computeBoundingSphere()
  const mesh = new Mesh(geometry, material)
  mesh.layers.set(layer)
  return mesh
}

export function mergeKitPbr(root: Object3D, kit = ''): BufferGeometry {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = []
  const bases: number[] = [], wear: number[] = [], surfaces: number[] = [], emissions: number[] = []
  const tint=new Color()
  root.updateWorldMatrix(true, true)
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return
    const g = node.geometry.clone().applyMatrix4(node.matrixWorld)
    if (!g.hasAttribute('normal')) g.computeVertexNormals()
    const p = g.getAttribute('position'), n = g.getAttribute('normal'), ao = g.getAttribute('color')
    const uv = g.getAttribute('uv')
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    const groups = Array.isArray(node.material) ? g.groups : [{ start: 0, count: g.index?.count ?? p.count, materialIndex: 0 }]
    for (const group of groups) {
      const mat = materials[group.materialIndex ?? 0]
      if (!(mat instanceof MeshStandardMaterial)) throw new Error('套件需要 PBR 材质 · ' + node.name)
      if (kit==='coaster_tower' && (mat.name==='EmitCyan' || mat.name==='OrnateBronze')) continue
      const lampLens=kit==='street_lamp' && mat.name.startsWith('Emit')
      const remap = new Map<number, number>()
      for (let offset = group.start; offset < group.start + group.count; offset++) {
        const i = g.index?.getX(offset) ?? offset
        let dst = remap.get(i)
        if (dst === undefined) {
          dst = positions.length / 3
          remap.set(i, dst)
          const x=p.getX(i), y=p.getY(i), z=p.getZ(i)
          // Continue the planks and outside curbs under the foreground water, below sea level at their tip.
          const apron=kit==='podium_stage' && z>8.9 ? Math.min(1,(z-8.9)/.5) : 0
          positions.push(x,y-apron*.37,z+apron*18.6)
          normals.push(n.getX(i), n.getY(i), n.getZ(i))
          if (uv) uvs.push(uv.getX(i),uv.getY(i))
          else {
            const horizontal = Math.abs(n.getY(i)) > .65
            uvs.push((horizontal || Math.abs(n.getZ(i)) > Math.abs(n.getX(i)) ? p.getX(i) : p.getZ(i))*.4,
              (horizontal ? p.getZ(i) : p.getY(i))*.4)
          }
          let strength=mat.emissiveIntensity, rough=mat.roughness, metal=mat.metalness
          tint.copy(mat.emissive)
          const medal=kit==='podium_stage' && y<.16 && (mat.name==='EmitAmber' || mat.name==='EmitCyan')
          const lantern=mat.name==='EmitAmber' && (kit==='podium_stage' && y>6.9 && y<8.2 || kit==='lantern_mast')
          if (medal) {
            tint.setHex(x < -1.2 ? 0xdce9ff : x > 1.2 ? 0xe07b39 : 0xffbe3b)
            strength=1.12
          } else if (lantern || lampLens) {
            const h=lantern ? Math.max(0,Math.min(1,(y-(kit==='lantern_mast' ? 4.80 : 7.07))/(kit==='lantern_mast' ? .76 : .96))) : .8
            tint.setRGB(1.,.22+.25*h,.021+.047*h)
            strength=lantern ? .72+.58*h : mat.name==='EmitAmber' ? 1.55 : .32
          }
          const foundation=kit==='coaster_tower' && y<3.35
          if (foundation) {rough=.89;metal=.035}
          const luminousTrim=medal || lantern || lampLens
          const base=luminousTrim ? tint : mat.color
          const albedo=foundation ? .32 : luminousTrim ? .36 : 1
          bases.push(base.r*albedo,base.g*albedo,base.b*albedo)
          // A separate mask keeps the lit offices out of the metal weathering pass.
          const glazing = kit === 'building_module' ? (mat.name === 'EmitWindow' ? 2 : mat.name === 'GlassDark' ? 1 : 0) : 0
          wear.push(ao?.getX(i) ?? 1, ao?.getY(i) ?? 1, ao?.getZ(i) ?? 1, glazing)
          surfaces.push(metal,rough,strength)
          emissions.push(tint.r,tint.g,tint.b)
        }
        indices.push(dst)
      }
    }
    g.dispose()
  })
  const g = new BufferGeometry()
  const attributes = { position: positions, normal: normals, aBaseColor: bases, aAoWear: wear,
    aPbr: surfaces, aEmissive: emissions }
  for (const [name, values] of Object.entries(attributes)) {
    g.setAttribute(name, new BufferAttribute(new Float32Array(values), name === 'aAoWear' ? 4 : 3))
  }
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs),2))
  g.setIndex(indices)
  g.computeBoundingSphere()
  return g
}

export function makeKitPbrMaterial(state: typeof lookdev, maps: SharedTextures): MeshStandardMaterial {
  const material = new MeshStandardMaterial()
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uClimate = state.uClimate
    shader.uniforms.uIndustrialBase = {value:maps.albedo}
    shader.uniforms.uIndustrialNormal = {value:maps.normal}
    shader.uniforms.uIndustrialOrm = {value:maps.orm}
    const varyings = 'varying vec3 vBase, vSurface, vGlow, vKitWall; varying vec4 vWear; varying vec2 vKitUv;'
    shader.vertexShader = `attribute vec3 aBaseColor, aPbr, aEmissive; attribute vec4 aAoWear;
      ${varyings}\n${shader.vertexShader}`.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vKitUv = uv; vBase = aBaseColor; vWear = aAoWear; vSurface = aPbr; vGlow = aEmissive;
        vKitWall = vec3(abs(normal.x) > abs(normal.z) ? position.z : position.x, position.y, 0.);
        #ifdef USE_INSTANCING
          vKitWall.z = dot(instanceMatrix[3].xz,vec2(.151,.273));
        #endif
        `)
    shader.fragmentShader = [varyings,'uniform float uClimate; uniform sampler2D uIndustrialBase, uIndustrialNormal, uIndustrialOrm;',heightNormal,''].join('\n') + shader.fragmentShader
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        diffuseColor.rgb *= vBase;
        float waterline = 1.0 - smoothstep(${SEA_LEVEL}, ${SEA_LEVEL + 1.4}, vLookWorld.y);
        float wetSteel = clamp(.18*uClimate + .10*uRain + waterline*.78, 0.0, 1.0);
        vec3 orm = vec3(1.0,.5,0.);
        float windowRelief = 0.0, frame = 0.;
        vec3 room = vGlow*vSurface.z;
        if (uLookStep >= 3.0) {
          diffuseColor.rgb *= vWear.rgb * texture2D(uIndustrialBase,vKitUv).rgb;
          if (vWear.a > 0.5) {
            // The authored bays are 2.95 m across and 3.55 m high, starting above the plinth.
            vec2 grid = (vKitWall.xy-vec2(0.,4.4))/vec2(2.95,3.55)+vec2(.5,0.);
            vec2 aa = max(fwidth(grid), vec2(0.001));
            float detail = 1.-smoothstep(.16,.54,max(aa.x,aa.y));
            vec2 cell = fract(grid);
            float column = 1.-smoothstep(.008,.012+aa.x,abs(cell.x-.5));
            float transom = 1.-smoothstep(.014,.02+aa.y,abs(cell.y-.75));
            frame = max(column,transom)*detail;
            windowRelief = .012*frame;
            float suite = fract(dot(floor(grid),vec2(.3183,.7301))+vKitWall.z);
            float blinds = .65+.35*smoothstep(.38,.49,cell.y);
            float openRoom = smoothstep(.69,.83,suite)*(1.-smoothstep(.80,.91,cell.y));
            vec3 interior = mix(vec3(.30,.57,.84),vec3(1.,.52,.21),smoothstep(.24,.61,fract(suite*3.73)));
            float light = vWear.a>1.5 ? .72+.38*suite : .018+openRoom*.36*detail;
            room = interior*light*blinds*(1.-.90*frame);
            diffuseColor.rgb = mix(vec3(.035,.082,.135),vec3(.073,.15,.19),suite*detail);
            diffuseColor.rgb *= (1.-.75*frame)*(.7+.3*cell.y)*vWear.rgb;
          }
        }
        if (uLookStep >= 4.0) {
          orm = texture2D(uIndustrialOrm,vKitUv).rgb;
          diffuseColor.rgb *= orm.r*(1.0-.32*wetSteel);
        }`)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = clamp(mix(vSurface.y, min(vSurface.y,.14), wetSteel)*(.6+.8*orm.g),.08,.98);
        if (vWear.a>.5) roughnessFactor = .155+.35*frame;`)
      .replace('#include <normal_fragment_maps>', `
        #include <normal_fragment_maps>
        if (uLookStep >= 3.0) {
          vec3 qx=dFdx(-vViewPosition), qy=dFdy(-vViewPosition);
          vec2 dx=dFdx(vKitUv), dy=dFdy(vKitUv);
          vec3 px=cross(qy,normal), py=cross(normal,qx);
          vec3 tang=px*dx.x+py*dy.x, bitang=px*dx.y+py*dy.y;
          float scale=inversesqrt(max(1.e-10,max(dot(tang,tang),dot(bitang,bitang))));
          vec3 mapN=texture2D(uIndustrialNormal,vKitUv).xyz*2.-1.;
          float strength=(vWear.a>.5 ? .035 : .72)*(1.-smoothstep(10.,62.,length(vViewPosition)));
          normal=normalize(normal*max(.25,mapN.z)+(tang*mapN.x+bitang*mapN.y)*scale*strength);
        }
        if (uLookStep >= 3.0 && vWear.a > .5) {
          normal = bayRelief(normal,-vViewPosition,vec2(dFdx(windowRelief),dFdy(windowRelief)));
        }`)
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = mix(vSurface.x,1.,orm.b*.52);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = room;')
  }
  material.customProgramCacheKey = () => 'blender-kit-pbr'
  return stageMaterial(material)
}

export function makeVolumeCone(): ConeGeometry {
  return new ConeGeometry(1, 1, 36, 1, true)
}

export function makeVolumeMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uShaftDissolve: { value: 0 } },
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide, forceSinglePass: true,
    vertexShader: `
      uniform float uShaftDissolve;
      varying vec3 vWorld, vNormal, vTint;
      varying vec2 vCross;
      varying float vHeight;
      void main() {
        mat4 m = modelMatrix * instanceMatrix;
        vWorld = (m * vec4(position, 1.0)).xyz;
        vec3 scale2 = vec3(dot(m[0].xyz,m[0].xyz), dot(m[1].xyz,m[1].xyz), dot(m[2].xyz,m[2].xyz));
        vNormal = normalize(mat3(m) * (normal / scale2));
        vCross = vec2(0.);
        if (uShaftDissolve>0.) {
          vec3 toEye = cameraPosition-vWorld;
          vec2 localEye = vec2(dot(toEye,m[0].xyz)/scale2.x,dot(toEye,m[2].xyz)/scale2.z);
          localEye /= max(.001,length(localEye));
          vCross = vec2(dot(position.xz,vec2(-localEye.y,localEye.x)),1.-uv.y);
        }
        vTint = instanceColor;
        vHeight = uv.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uShaftDissolve;
      varying vec3 vWorld, vNormal, vTint;
      varying vec2 vCross;
      varying float vHeight;
      void main() {
        float facing = abs(dot(normalize(vNormal), normalize(cameraPosition - vWorld)));
        float radial=sqrt(max(0.,1.-facing*facing));
        float column=pow(facing,2.8)*(1.-smoothstep(.48,.99,radial));
        float height=smoothstep(.025,.45,vHeight)*(1.-smoothstep(.65,.99,vHeight));
        float alpha=column*height*.092;
        if (uShaftDissolve>0.) {
          float lateral=abs(vCross.x)/max(.001,vCross.y);
          float density=exp(-4.5*lateral*lateral)*(1.-smoothstep(.56,.91,lateral));
          float axial=pow(max(0.,sin(3.141593*vHeight)),1.8);
          alpha=mix(alpha,.074*pow(facing,2.6)*density*axial,uShaftDissolve);
        }
        gl_FragColor = vec4(vTint,alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })
}

export function makeBox(): BoxGeometry {
  return new BoxGeometry(1, 1, 1)
}
