import { ClampToEdgeWrapping, Mesh, NoColorSpace, RepeatWrapping, SkinnedMesh, SRGBColorSpace,
  Texture, type Material, type Object3D, type WebGLRenderer } from 'three'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import type { RacerId } from '../sim/types'

export const PROP_IDS = ['barrier_panel', 'tyre_wall', 'container', 'cone', 'street_lamp'] as const
export const KIT_IDS = ['hammer_head', 'hammer_gantry', 'flame_emitter', 'laser_turret', 'fireball_core',
  'pickup_arch', 'guardrail_module', 'building_module', 'bridge_pylon', 'coaster_tower', 'lantern_mast',
  'fire_ring', 'monolith_beacon', 'podium_stage'] as const

const textureFiles = {
  albedo: 'pbr_industrial_albedo', normal: 'pbr_industrial_normal', orm: 'pbr_industrial_orm',
  turbulence: 'vfx_fire_turbulence', spray: 'vfx_water_spray',
} as const
export type SharedTextures = Readonly<Record<keyof typeof textureFiles, Texture>>

function disposeModels(models: Iterable<GLTF>) {
  const geometries = new Set<Mesh['geometry']>()
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  for (const model of models) {
    model.scene.traverse((node) => {
      if (!(node instanceof Mesh)) return
      geometries.add(node.geometry)
      if (Array.isArray(node.material)) {
        for (const material of node.material) materials.add(material)
      } else {
        materials.add(node.material)
      }
      if (node instanceof SkinnedMesh) node.skeleton.dispose()
    })
  }

  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value)
    material.dispose()
  }
  for (const geometry of geometries) geometry.dispose()
  for (const texture of textures) {
    texture.dispose()
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) texture.image.close()
  }
}

export class AssetManager {
  private readonly draco = new DRACOLoader().setDecoderPath('./decoders/draco/').setWorkerLimit(2)
  private readonly basis: KTX2Loader
  private readonly loader: GLTFLoader
  private readonly pending = new Map<string, Promise<GLTF>>()
  private readonly loaded = new Map<string, GLTF>()
  private readonly textureLoads = new Map<keyof SharedTextures, Promise<Texture>>()
  private readonly anisotropy: number
  private closed = false

  constructor(renderer: WebGLRenderer) {
    this.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    this.basis = new KTX2Loader().setTranscoderPath('./decoders/basis/').detectSupport(renderer).setWorkerLimit(2)
    this.loader = new GLTFLoader().setDRACOLoader(this.draco).setKTX2Loader(this.basis)
  }

  private load(id: string) {
    if (this.closed) return Promise.reject(new Error('资产加载器已关闭'))
    const current = this.pending.get(id)
    if (current) return current

    const task = this.loader.loadAsync('./assets/models/' + id + '.glb').then((gltf) => {
      this.loaded.set(id, gltf)
      return gltf
    }).catch((error: unknown) => {
      this.pending.delete(id)
      throw new Error('无法读取本地模型 ' + id, { cause: error })
    })
    this.pending.set(id, task)
    return task
  }

  async preloadDrivers(ids: readonly RacerId[]) {
    await Promise.all(ids.flatMap((id) => [this.load('car_' + id), this.load('racer_' + id)]))
  }

  async props(): Promise<ReadonlyMap<string, Object3D>> {
    const entries = await Promise.all([
      ...PROP_IDS.map(async (id) => [id, (await this.load('prop_' + id)).scene] as const),
      ...KIT_IDS.map(async (id) => [id, (await this.load('kit_' + id)).scene] as const),
    ])
    return new Map(entries)
  }

  async textures(): Promise<SharedTextures> {
    if (this.closed) throw new Error('资产加载器已关闭')
    const fetch = (key: keyof SharedTextures) => {
      const cached = this.textureLoads.get(key)
      if (cached) return cached
      const task = this.basis.loadAsync('./assets/textures/'+textureFiles[key]+'.ktx2').then(texture => {
        texture.colorSpace = key === 'albedo' || key === 'spray' ? SRGBColorSpace : NoColorSpace
        texture.wrapS = texture.wrapT = key === 'spray' ? ClampToEdgeWrapping : RepeatWrapping
        texture.anisotropy = key === 'spray' ? 1 : this.anisotropy
        return texture
      }).catch((cause: unknown) => {
        this.textureLoads.delete(key)
        throw new Error('无法读取本地纹理 · '+textureFiles[key], {cause})
      })
      this.textureLoads.set(key, task)
      return task
    }
    const [albedo, normal, orm, turbulence, spray] = await Promise.all(
      (['albedo','normal','orm','turbulence','spray'] as const).map(fetch))
    return {albedo, normal, orm, turbulence, spray}
  }

  car(id: RacerId) {
    const model = this.loaded.get('car_' + id)
    if (!model) throw new Error('战车资产尚未就绪 · ' + id)
    return model.scene.clone(true)
  }

  racer(id: RacerId) {
    const model = this.loaded.get('racer_' + id)
    if (!model) throw new Error('骨骼车手资产尚未就绪 · ' + id)
    return { model: clone(model.scene), clips: model.animations }
  }

  dispose() {
    if (this.closed) return
    this.closed = true
    void Promise.all([Promise.allSettled(this.pending.values()), Promise.allSettled(this.textureLoads.values())]).then(([,textures]) => {
      disposeModels(this.loaded.values())
      for (const texture of textures) if (texture.status === 'fulfilled') texture.value.dispose()
      this.textureLoads.clear()
      this.basis.dispose()
      this.draco.dispose()
      this.loaded.clear()
      this.pending.clear()
    })
  }
}
