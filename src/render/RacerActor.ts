import { AnimationClip, AnimationMixer, Group, LoopOnce, LoopRepeat, Mesh, MeshStandardMaterial, PlaneGeometry, ShaderMaterial, Quaternion, SkinnedMesh, Vector3, type AnimationAction, type Object3D, type PerspectiveCamera } from 'three'

import { bindOcclusion, lookdev, stageMaterial } from './world/lookdev'

export type Pose = 'Idle' | 'Victory' | 'Victory_2nd' | 'Victory_3rd'

function retime(clip: AnimationClip, duration: number) {
  let start = Infinity
  let end = -Infinity
  for (const track of clip.tracks) {
    start = Math.min(start, track.times[0])
    end = Math.max(end, track.times[track.times.length - 1])
  }
  const scale = duration / Math.max(end - start, 0.001)
  const tracks = clip.tracks.map((track) => track.clone().shift(-start).scale(scale))
  return new AnimationClip(clip.name, duration, tracks, clip.blendMode)
}

function relaxIdleArms(model: Object3D, mixer: AnimationMixer, clip: AnimationClip) {
  const sample = mixer.clipAction(clip).play()
  mixer.update(0)
  const rotation = model.getWorldQuaternion(new Quaternion())
  const origin = new Vector3()
  const handDirection = new Vector3()
  const restDirection = new Vector3()
  const toParentSpace = new Quaternion()
  const correction = new Quaternion()
  const key = new Quaternion()

  for (const [side, outward] of [['L', -.24], ['R', .24]] as const) {
    const arm = model.getObjectByName(`${side}_Upperarm`)
    const hand = model.getObjectByName(`${side}_Hand`)
    const track = clip.tracks.find(({ name }) => name === `${side}_Upperarm.quaternion`)
    if (!arm?.parent || !hand || !track) continue

    arm.parent.getWorldQuaternion(toParentSpace).invert()
    hand.getWorldPosition(handDirection).sub(arm.getWorldPosition(origin))
      .normalize().applyQuaternion(toParentSpace)
    restDirection.set(.10, -1, outward).normalize().applyQuaternion(rotation).applyQuaternion(toParentSpace)
    correction.setFromUnitVectors(handDirection, restDirection)
    for (let offset = 0; offset < track.values.length; offset += 4) {
      key.fromArray(track.values, offset).premultiply(correction).toArray(track.values, offset)
    }
  }
  sample.stop()
}

function openCelebration(model: Object3D, clip: AnimationClip, champion: boolean) {
  const times=Float32Array.from({length:76},(_,i)=>clip.duration*i/75)
  const limbs=['L','R'].map((side,index)=>{
    const joints=['Upperarm','Forearm','Hand'].map(name=>model.getObjectByName(side+'_'+name)!)
    return joints.slice(0,2).map((joint,j)=>{
      const child=joints[j+1]
      const track=clip.tracks.find(t=>t.name===joint.name+'.quaternion')!.clone()
      track.times=times
      track.values=new Float32Array(times.length*4)
      const axis=child.getWorldPosition(new Vector3()).sub(joint.getWorldPosition(new Vector3())).normalize()
        .applyQuaternion(joint.getWorldQuaternion(new Quaternion()).invert())
      const outward=index===0 ? 1 : -1
      const gesture=champion ? (j ? [.35,.98,.18] : [.85,.76,.16]) :
        (j ? [.46,.43,.76] : [.60,-.86,.17])
      return {joint,child,track,bind:joint.quaternion.clone(),axis,
        goal:new Vector3(outward*gesture[0],gesture[1],gesture[2]).normalize(),
        original:new Quaternion(),direction:new Vector3()}
    })
  })
  const sampler=new AnimationMixer(model), action=sampler.clipAction(clip).play()
  action.paused=true
  action.setLoop(LoopOnce,1)
  action.clampWhenFinished=true
  const origin=new Vector3(), rest=new Vector3(), invParent=new Quaternion(), swing=new Quaternion()
  for (const [i,t] of times.entries()) {
    action.time=t
    sampler.update(0)
    for (const arm of limbs) {
      for (const link of arm) {
        link.original.copy(link.joint.quaternion)
        link.direction.copy(link.goal).lerp(link.child.getWorldPosition(origin)
          .sub(link.joint.getWorldPosition(rest)).normalize(),.22).normalize()
      }
      // Solve shoulder before elbow. A swing from the bind pose keeps the sleeve's roll neutral.
      for (const link of arm) {
        link.joint.parent!.getWorldQuaternion(invParent).invert()
        rest.copy(link.axis).applyQuaternion(link.bind)
        swing.setFromUnitVectors(rest,link.direction.applyQuaternion(invParent))
        link.joint.quaternion.copy(link.bind).premultiply(swing).normalize().toArray(link.track.values,i*4)
      }
      for (const link of arm) link.joint.quaternion.copy(link.original)
    }
  }
  action.stop()
  sampler.uncacheRoot(model)
  const tracks=new Map(limbs.flat().map(link=>[link.track.name,link.track]))
  return new AnimationClip(clip.name,clip.duration,clip.tracks.map(track=>tracks.get(track.name) ?? track),clip.blendMode)
}

export class RacerActor {
  readonly root = new Group()
  private readonly surfaces = new Map<MeshStandardMaterial, MeshStandardMaterial>()
  private readonly contact = new Mesh(new PlaneGeometry(1.13,.85),new ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: 'varying vec2 vFoot; void main(){vFoot=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader: `varying vec2 vFoot;
      void main(){
        float ground = max(0.0,1.0-dot(vFoot*2.0,vFoot*2.0));
        gl_FragColor=vec4(.004,.008,.016,ground*ground*.54);
        #include <colorspace_fragment>
      }`,
  }))
  private readonly mixer: AnimationMixer
  private readonly actions: Record<Pose, AnimationAction>
  private readonly soles: { mesh: SkinnedMesh; indices: number[] }[] = []
  private readonly vertex = new Vector3()
  private current: Pose | null = null
  private sampledTime = -1

  constructor(private readonly model: Object3D, source: readonly AnimationClip[]) {
    // The shipped rig faces +X. Staging uses +Z as the forward axis.
    model.rotation.y -= Math.PI / 2
    this.root.add(model,this.contact)
    this.contact.rotation.x = -Math.PI/2
    this.contact.position.y = .003
    this.contact.layers.set(3)
    this.root.visible = false
    model.traverse((node) => {
      node.layers.set(3)
      if (node instanceof Mesh) {
        const prepare = (source: MeshStandardMaterial) => {
          let material = this.surfaces.get(source)
          if (!material) {
            material = source.clone()
            bindOcclusion(material)
            stageMaterial(material)
            this.surfaces.set(source,material)
          }
          return material
        }
        node.material = Array.isArray(node.material) ? node.material.map(prepare) : prepare(node.material)
        node.receiveShadow = true
      }
      if (node instanceof SkinnedMesh) {
        node.frustumCulled = false
        node.castShadow = true
        const geometry = node.geometry
        geometry.computeBoundingBox()
        const positions = geometry.getAttribute('position')
        // This band contains both complete shoes on all five metre-scaled rigs.
        const ankle = geometry.boundingBox!.min.y + .18
        const indices: number[] = []
        for (let i = 0; i < positions.count; i++) {
          if (positions.getY(i) <= ankle) indices.push(i)
        }
        this.soles.push({ mesh: node, indices })
      }
    })
    this.mixer = new AnimationMixer(model)
    const actionFor = (name: Pose) => {
      const baked = source.find(clip => clip.name === name)
      if (!baked) throw new Error('车手缺少骨骼动作 · ' + name)
      const clip = retime(baked, name === 'Idle' ? 2 : 5)
      if (name === 'Idle') {
        relaxIdleArms(model, this.mixer, clip)
        return this.mixer.clipAction(clip).setLoop(LoopRepeat, Infinity)
      }
      const celebration=name==='Victory' || name==='Victory_3rd' ? openCelebration(model,clip,name==='Victory') : clip
      const action = this.mixer.clipAction(celebration).setLoop(LoopOnce, 1)
      action.clampWhenFinished = true
      return action
    }
    this.actions = { Idle: actionFor('Idle'), Victory: actionFor('Victory'),
      Victory_2nd: actionFor('Victory_2nd'), Victory_3rd: actionFor('Victory_3rd') }
  }

  pose(pose: Pose, elapsed: number) {
    this.contact.visible = lookdev.uLookStep.value >= 5
    const action = this.actions[pose]
    const time = Math.max(0, pose === 'Idle' ? elapsed % 2 : Math.min(5, elapsed))
    if (this.current === pose && this.sampledTime === time) return
    if (this.current !== pose) {
      this.mixer.stopAllAction()
      action.reset().play()
      action.paused = true
      this.current = pose
    }
    this.sampledTime = action.time = time
    this.mixer.update(0)
    if (this.soles.length) {
      const footY = this.lowestSoleWorldY()
      this.model.position.y += this.root.matrixWorld.elements[13] - footY
    }
  }

  private lowestSoleWorldY() {
    this.root.updateMatrixWorld(true)
    let low = Infinity
    for (const {mesh, indices} of this.soles) {
      for (const i of indices) {
        mesh.getVertexPosition(i, this.vertex).applyMatrix4(mesh.matrixWorld)
        low = Math.min(low, this.vertex.y)
      }
    }
    return low
  }

  capturePose(camera?: PerspectiveCamera) {
    const footY=this.lowestSoleWorldY()
    const bounds=[Infinity,Infinity,-Infinity,-Infinity]
    if (camera) for (const {mesh} of this.soles) {
      const count=mesh.geometry.getAttribute('position').count
      for (let i=0;i<count;i++) {
        mesh.getVertexPosition(i,this.vertex).applyMatrix4(mesh.matrixWorld).project(camera)
        const x=.5+.5*this.vertex.x, y=.5-.5*this.vertex.y
        bounds[0]=Math.min(bounds[0],x); bounds[1]=Math.min(bounds[1],y)
        bounds[2]=Math.max(bounds[2],x); bounds[3]=Math.max(bounds[3],y)
      }
    }
    const faceAndHands=camera && (this.current==='Victory' || this.current==='Victory_3rd')
      ? ['Head','L_Hand','R_Hand'].map(name=>{
          this.model.getObjectByName(name)!.getWorldPosition(this.vertex).project(camera)
          return [.5+.5*this.vertex.x,.5-.5*this.vertex.y]
        }) : undefined
    return {pose:this.current,time:this.sampledTime,footY,bounds:camera ? bounds : undefined,faceAndHands}
  }

  dispose() {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.model)
    this.model.traverse((node) => {
      if (node instanceof SkinnedMesh) node.skeleton.dispose()
    })
    this.contact.geometry.dispose()
    this.contact.material.dispose()
    for (const material of this.surfaces.values()) material.dispose()
    this.root.removeFromParent()
  }
}
