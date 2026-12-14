import { AdditiveBlending, DoubleSide, LatheGeometry, NormalBlending, ShaderMaterial, Texture, Vector2 } from 'three'
import { lookdev } from './lookdev'

// The shipped KTX has orientation "rd". Its first compressed row is the PNG's top row.
// Specify tiles in image order and flip each sprite locally. A half-texel inset isolates the mip borders.
export const atlasSampling = `
  vec2 atlasUv(vec2 uv, vec2 tile) {
    return (tile + mix(vec2(.002),vec2(.998),vec2(uv.x,1.0-uv.y)))*.5;
  }
`

const particleVertex = `
  varying vec2 vUv; varying vec3 vTint;
  void main() {
    vUv=uv; vTint=instanceColor;
    vec4 centre=modelViewMatrix*instanceMatrix[3];
    centre.xy+=position.xy*vec2(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz));
    gl_Position=projectionMatrix*centre;
  }`

export function sparkMaterial() {
  return new ShaderMaterial({
    transparent:true,depthWrite:false,blending:AdditiveBlending,vertexShader:particleVertex,
    fragmentShader:`
      varying vec2 vUv; varying vec3 vTint;
      void main(){
        vec2 p=2.*vUv-1.;
        float r=length(p),edge=1.-smoothstep(.50,1.,r);
        float glint=exp(-22.*abs(p.x)-5.*abs(p.y))+exp(-22.*abs(p.y)-5.*abs(p.x));
        float glow=exp(-5.*r*r);
        gl_FragColor=vec4(vTint,.93*edge*min(1.,.68*glow+.31*glint));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}

export function atlasParticle(texture: Texture | null, tileX: number, tileY: number, opacity: number, additive: boolean, billow?: Texture) {
  return new ShaderMaterial({
    uniforms: {uAtlas:{value:texture}, uCell:{value:new Vector2(tileX,tileY)}, uOpacity:{value:opacity},uFlow:{value:billow ?? null},uClock:lookdev.uLookTime},
    transparent:true, depthWrite:false, blending:additive ? AdditiveBlending : NormalBlending,
    vertexShader:particleVertex,
    fragmentShader: `
      uniform sampler2D uAtlas; uniform vec2 uCell; uniform float uOpacity;
      ${billow ? 'uniform sampler2D uFlow; uniform float uClock;' : ''}
      varying vec2 vUv; varying vec3 vTint;
      ${atlasSampling}
      void main() {
        vec4 texel=texture2D(uAtlas,atlasUv(vUv,uCell));
        ${billow ? 'texel.a *= .5+texture2D(uFlow,vUv*.72+vec2(.07,-.32)*uClock).g;' : ''}
        gl_FragColor=vec4(texel.rgb*vTint,texel.a*uOpacity*(1.-smoothstep(.69,1.,length(2.*vUv-1.))));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}

/** Shared open, curved plume surface. +Z points down the flow, from source to dissipating tip. */
export function plumeGeometry(exhaust=false) {
  const profile = exhaust ? [.19,.225,.21,.185,.157,.127,.088,.047,.010] : [.28,.47,.58,.56,.48,.44,.28,.17,.025]
  return new LatheGeometry(profile.map((radius,i)=>new Vector2(radius,i/8-.5)),16).rotateX(Math.PI*.5)
}

export function plumeMaterial(turbulence: Texture | null, exhaust=false) {
  return new ShaderMaterial({
    defines: exhaust ? { EXHAUST_JET: 1 } : {},
    uniforms:{uFlow:{value:turbulence},uClock:lookdev.uLookTime}, side:DoubleSide, forceSinglePass:true,
    depthWrite:false, transparent:true, blending:AdditiveBlending,
    vertexShader:`
      uniform float uClock; varying vec2 vUv; varying vec3 vTint, vEye, vRadial; varying float vSeed;
      void main() {
        vUv=uv; vTint=instanceColor; vSeed=dot(instanceMatrix[3].xz,vec2(.127,.073));
        float a=uv.x*6.283185, h=uv.y, phase=uClock*7.0+vSeed;
        vec3 p=position;
        #ifdef EXHAUST_JET
        p.xy*=1.+h*(.12*sin(3.*a+phase-11.*h)+.09*cos(4.*a-phase+17.*h));
        p.xy+=vec2(sin(8.*h-phase*.64),cos(9.*h+phase*.43))*.065*h*h;
        #else
        p.xy*=1.+.18*sin(3.*a+phase-8.*h)+.11*cos(5.*a-phase*.77+11.*h);
        p.xy+=vec2(.32*sin(5.*h-phase*.48)+.37*h,.20*cos(4.*h+phase*.41))*h;
        #endif
        mat4 frame=modelViewMatrix*instanceMatrix;
        vec4 eye=frame*vec4(p,1.);
        vEye=-eye.xyz;
        vRadial=mat3(frame)*vec3(position.xy,0.);
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      uniform sampler2D uFlow; uniform float uClock; varying vec2 vUv; varying vec3 vTint, vEye, vRadial; varying float vSeed;
      void main() {
        vec3 n=texture2D(uFlow,vec2(vUv.x*2.+vSeed,vUv.y*.94-uClock*.95)).rgb;
        float eddy=texture2D(uFlow,vec2(vUv.x*3.-n.g*.44,vUv.y*2.6-uClock*1.8)).g;
        float tongue=smoothstep(.21,.77,.68*n.r+.45*eddy+.16*n.b-.30*vUv.y);
        float across=abs(dot(normalize(vRadial),normalize(vEye)));
        #ifdef EXHAUST_JET
        float core=(1.-smoothstep(.04,.47,vUv.y))*(.66+.34*tongue);
        float vapour=(1.-smoothstep(.22,1.,vUv.y))*(.26+.74*eddy);
        vec3 exhaustTint=mix(vTint*.40,vec3(.29,.25,.23),vUv.y);
        vec3 energy=mix(exhaustTint,vec3(1.55,1.58,1.58)+vTint*.38,core);
        gl_FragColor=vec4(energy,(.28*core+.30*vapour)*(.32+.68*across)*smoothstep(0.,.035,vUv.y));
        #else
        float opticalDepth=.12+.88*smoothstep(.03,.68,across);
        float fade=smoothstep(0.,.12,vUv.y)*(1.-smoothstep(.46,1.,vUv.y));
        float core=(1.-smoothstep(.08,.59,vUv.y))*tongue;
        vec3 energy=mix(vTint*.50,vTint*1.45+vec3(1.2,.62,.16),core);
        gl_FragColor=vec4(energy,(.12+.76*tongue)*opticalDepth*fade);
        #endif
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}

export function launchTrailMaterial(turbulence: Texture) {
  return new ShaderMaterial({
    uniforms:{uFlow:{value:turbulence},uClock:lookdev.uLookTime}, transparent:true, depthWrite:false,
    vertexShader:`
      varying vec2 vTrail; varying vec3 vNormal,vEye;
      void main() {
        vTrail=uv;
        vec4 eye=modelViewMatrix*vec4(position,1.);
        vNormal=normalMatrix*normal;
        vEye=-eye.xyz;
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      uniform sampler2D uFlow; uniform float uClock;
      varying vec2 vTrail; varying vec3 vNormal,vEye;
      void main() {
        float age=vTrail.y;
        vec2 uv=vec2(vTrail.x*2.,age*3.4-uClock*.77);
        vec3 noise=texture2D(uFlow,uv).rgb;
        float curl=texture2D(uFlow,uv*2.3+vec2(noise.g*.44,-uClock*.33)).g;
        float billow=clamp(.60*noise.r+.40*curl,0.,1.);
        float facing=max(0.,dot(normalize(vNormal),normalize(vEye)));
        float depth=smoothstep(.02+.28*(1.-billow),.68,facing);
        float filament=smoothstep(.32,.67,curl+.16*sin(18.85*vTrail.x+age*17.-uClock*4.));
        if (vTrail.x>1.5) {
          vec3 soot=mix(vec3(.022,.018,.021),vec3(.18,.057,.017),billow*billow);
          float fade=smoothstep(.015,.22,age)*(1.-smoothstep(.72,1.,age));
          gl_FragColor=vec4(soot,(.42+.49*smoothstep(.24,.65,billow))*depth*fade);
        } else {
          float heat=clamp(.40*(1.-age)+.72*billow+.26*facing+.20*filament-.29,0.,1.);
          vec3 fire=mix(vec3(.98,.026,.002),vec3(2.95,.47,.017),heat*heat);
          fire=mix(fire,vec3(4.6,2.0,.42),smoothstep(.72,.98,heat+.16*(1.-smoothstep(.02,.23,age))));
          float fade=(1.-smoothstep(.63,.96,age+.09*(.5-billow)));
          gl_FragColor=vec4(fire,(.68+.28*billow)*depth*fade);
        }
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}

export function coronaMaterial(turbulence: Texture) {
  return new ShaderMaterial({
    uniforms:{uFlow:{value:turbulence},uClock:lookdev.uLookTime}, transparent:true,depthWrite:false,
    side:DoubleSide,forceSinglePass:true,blending:AdditiveBlending,
    vertexShader:`
      uniform sampler2D uFlow; uniform float uClock; varying float vOuter, vSeed; varying vec3 vLocal, vTubeNormal, vEye;
      void main() {
        vOuter=instanceColor.r; vSeed=dot(instanceMatrix[3].xz,vec2(.037,.023));
        float theta=uv.x*6.283185, phi=uv.y*6.283185;
        vec2 radial=vec2(cos(theta),sin(theta));
        float n=texture2D(uFlow,radial*1.65+vec2(vSeed,-uClock*.45)).g;
        float radius=mix(6.94,8.02,vOuter);
        float tube=mix(.48,1.36,vOuter);
        vec3 p=vec3(radial*(radius+cos(phi)*tube),sin(phi)*tube*1.13);
        float crest=max(0.,cos(phi))*vOuter;
        p.xy+=radial*(n-.36)*crest*.85;
        p.y+=crest*(.48+n*1.25);
        vLocal=p;
        mat4 frame=modelViewMatrix*instanceMatrix;
        vec4 eye=frame*vec4(p,1.);
        vTubeNormal=mat3(frame)*vec3(radial*cos(phi),sin(phi));
        vEye=-eye.xyz;
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader:`
      uniform sampler2D uFlow; uniform float uClock; varying float vOuter, vSeed; varying vec3 vLocal, vTubeNormal, vEye;
      void main(){
        vec2 uvFire=vLocal.xy*vec2(.32,.19)+vec2(vSeed,-uClock*.81);
        vec3 n=texture2D(uFlow,uvFire).rgb;
        float wisps=texture2D(uFlow,uvFire*2.7+vec2(n.g*.66,-uClock*.71)).g;
        float radial=length(vLocal.xy)-7.25;
        float density=.64*n.r+.36*wisps-.16*max(0.,radial);
        float shell=smoothstep(.02,.61,abs(dot(normalize(vTubeNormal),normalize(vEye))));
        float flame=smoothstep(.12,.59,density)*mix(mix(.16,.035,vOuter),1.,shell);
        float heat=smoothstep(.18,.80,density+.37*(1.-vOuter));
        vec3 tint=mix(vec3(1.28,.055,.003),vec3(3.5,.55,.025),heat);
        tint=mix(tint,vec3(5.1,2.55,.70),heat*heat*(1.-vOuter));
        gl_FragColor=vec4(tint,mix(.86,.66,vOuter)*flame);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}
