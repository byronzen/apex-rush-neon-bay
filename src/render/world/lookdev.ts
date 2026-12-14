import { Color, Material, MeshStandardMaterial, ShaderChunk, Texture, Vector3, Vector4 } from 'three'

export type LookdevStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

export function checkedStep(step: number): LookdevStep {
  if (!Number.isInteger(step) || step < 1 || step > 8) throw new RangeError('Look-Dev 阶段须为 1 至 8 的整数')
  return step as LookdevStep
}

export const lookdev = {
  uLookStep: { value: 8 as LookdevStep },
  uClay: { value: new Color(0xb8bcc4) },
  uViewportHeight: { value: 390 },
  uLookTime: { value: 0 }, fireTunnelIntensity: { value: 0 }, uRain: { value: 0 }, uClimate: { value: 0 },
  uExposure: { value: 1.04 }, uMist: { value: 0 }, uAerialFlash: { value: 0 },
  uUpperSky: { value: new Color() }, uSkyline: { value: new Color() }, uSunTint: { value: new Color() },
  uStrikeDirection: { value: new Vector3(0,.3,1).normalize() },
  uSolar: { value: new Vector3(-.31, .18, .942).normalize() },
  uNextProbe: { value: null as Texture | null }, uProbeMix: { value: 0 },
  // Each headlight pair shares one projected beam axis (world XZ, forward XZ).
  uHeadAxes: { value: Array.from({ length: 4 }, () => new Vector4()) },
  uHeadCount: { value: 0 },
  // Four racers, two rear lenses each. World coordinates keep road reflections aligned with the lamps.
  uRearLights: { value: Array.from({ length: 8 }, () => new Vector4()) },
  uRearCount: { value: 0 },
  uFirePools: { value: Array.from({ length: 4 }, () => new Vector4()) },
  uFireCount: { value: 0 },
  uGates: { value: Array.from({ length: 4 }, () => new Vector4()) },
  uGateColors: { value: Array.from({ length: 4 }, () => new Color()) },
  uGateCount: { value: 0 },
}

export const heightNormal = /* glsl */ `
  vec3 bayRelief(vec3 baseNormal, vec3 viewPos, vec2 slopes) {
    vec3 sx = dFdx(viewPos), sy = dFdy(viewPos);
    vec3 rx = cross(sy,baseNormal), ry = cross(baseNormal,sx);
    float det = dot(sx,rx);
    return normalize(baseNormal - (rx*slopes.x + ry*slopes.y)*sign(det)/max(abs(det),.000001));
  }
`

export const heightFog = /* glsl */ `
  uniform float uMist, uAerialFlash;
  uniform vec3 uSkyline, uSunTint, uSolar, uStrikeDirection;
  vec3 bayFog(vec3 rgb, vec3 world) {
    vec3 delta = world - cameraPosition;
    float dist = max(length(delta), 0.001);
    float base = exp(-max(cameraPosition.y, 0.0) * 0.038);
    float h = (max(world.y, 0.0) - max(cameraPosition.y, 0.0)) * 0.038;
    float integral = abs(h) < 0.001 ? 1.0 : (1.0 - exp(-h)) / h;
    float opticalDepth = uMist * dist * (.24+.76*base*integral);
    // Rain attenuates distant contrast through the volume between the viewer and the surface.
    float path=max(0.0,dist-11.0);
    float curtain=.5+.5*sin(world.x*.084+world.z*.031+world.y*.14);
    float rainDepth=uRain*path*(.0039+.0024*curtain);
    float trans = exp(-opticalDepth-rainDepth);
    float mie = pow(max(dot(delta / dist, uSolar), 0.0), 24.0);
    // Sunset haze stays warm near the disc, with a cooler, thinner veil in backlight.
    float sunset = smoothstep(.38,.92,uSkyline.r);
    vec3 haze = mix(uSkyline,vec3(.35,.24,.26),sunset*(1.-mie)*.77);
    vec3 horizon = haze + uSunTint * mie * .22 + vec3(.033,.029,.075)*uAerialFlash * pow(max(dot(delta/dist,uStrikeDirection),0.0),18.0);
    return mix(horizon, rgb, trans);
  }
`

// Add the common gates after each specialised material has installed its surface equations.
export function stageMaterial<T extends Material>(material: T): T {
  const previous = material.onBeforeCompile
  const key = material.customProgramCacheKey()
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    Object.assign(shader.uniforms, lookdev)
    shader.vertexShader = 'varying vec3 vLookWorld;\n' + shader.vertexShader.replace('#include <project_vertex>', `
      #include <project_vertex>
      vec4 lookPosition = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        lookPosition = instanceMatrix * lookPosition;
      #endif
      vLookWorld = (modelMatrix * lookPosition).xyz;`)
    shader.fragmentShader = `uniform float uLookStep, uRain;
      uniform vec3 uClay;
      varying vec3 vLookWorld;
      ${heightFog}
      ${shader.fragmentShader}`
      .replace('#include <map_fragment>', 'if (uLookStep >= 2.0) {\n#include <map_fragment>\n}\n')
      .replace('#include <alphamap_fragment>', `
        if (uLookStep < 2.0) diffuseColor.rgb = uClay;
        else if (uLookStep < 3.0) diffuseColor.rgb = min(diffuseColor.rgb,vec3(1.0));
        #include <alphamap_fragment>`)
      .replace('#include <tonemapping_fragment>', `
        if (uLookStep >= 6.0) gl_FragColor.rgb = bayFog(gl_FragColor.rgb, vLookWorld);
        #include <tonemapping_fragment>`)
    shader.vertexShader += '\n'
    shader.fragmentShader += '\n'
    if (!(material instanceof MeshStandardMaterial)) return
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_fragment_begin>', `
        if (uLookStep < 4.0) {
          metalnessFactor = 0.0;
          roughnessFactor = uLookStep < 3.0 ? 0.78 : 0.82;
        }
        #include <normal_fragment_begin>`)
      .replace('#include <normal_fragment_maps>', 'if (uLookStep >= 3.0) {\n#include <normal_fragment_maps>\n}')
      .replace('#include <aomap_fragment>', 'if (uLookStep >= 3.0) {\n#include <aomap_fragment>\n}')
      .replace('#include <lights_physical_fragment>', `
        if (uLookStep < 5.0) totalEmissiveRadiance = vec3(0.0);
        #include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          if (uLookStep < 4.0) material.clearcoat = 0.0;
        #endif`)
      .replace('#include <envmap_physical_pars_fragment>', `
        #if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_CUBE_UV)
          uniform sampler2D uNextProbe;
          uniform float uProbeMix;
          vec4 bayIBL(sampler2D currentProbe, vec3 ray, float blur) {
            vec4 c = textureCubeUV(currentProbe, ray, blur);
            if (uProbeMix > 0.0) c = mix(c, textureCubeUV(uNextProbe, ray, blur), uProbeMix);
            return c;
          }
        #endif
        ${ShaderChunk.envmap_physical_pars_fragment.replaceAll('textureCubeUV( envMap', 'bayIBL( envMap')}`)
  }
  material.customProgramCacheKey = () => key + '-bay-look-v4'
  return material
}

export function bindOcclusion(material: MeshStandardMaterial): void {
  if (!material.aoMap && material.roughnessMap && material.roughnessMap === material.metalnessMap) {
    material.aoMap = material.roughnessMap
  }
  if (material.aoMap) material.aoMapIntensity = .7
}
