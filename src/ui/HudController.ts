import { TICKS_PER_SECOND, type RaceSim } from '../sim/raceSim.ts';
import type { Settings } from '../sim/storage';
import { sampleTrack, trackAt, TRACK_LENGTH, TRACK_SEGMENTS } from '../sim/track.ts';
import { BOOST_LABELS, GADGET_LABELS, RACERS, RANK_LABELS, type DriveControl, type DriveInputBuffer, type RacerId, type RacerState } from '../sim/types.ts';

const icons = {
  pause: '<path d="M9 5v14M15 5v14"/>',
  camera: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7l2-3h4l2 3"/><circle cx="12" cy="13.5" r="3"/>',
  left: '<path d="M15 5l-7 7 7 7M20 8l-4 4 4 4"/>',
  right: '<path d="M9 5l7 7-7 7M4 8l4 4-4 4"/>',
  drift: '<path d="M12 3l8 3v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6l8-3zM8.5 12l2.5 2.5 5-5"/>',
  boost: '<path d="M13 2L5 13h6l-1 9 9-12h-6l1-8z"/>',
  target: '<circle cx="12" cy="12" r="7"/><path d="M12 2v5m0 10v5M2 12h5m10 0h5"/><circle cx="12" cy="12" r="1"/>',
  alert: '<path d="M12 4L2 20h20L12 4zM12 10v4m0 3v.25"/>',
} as const;

function icon(name: keyof typeof icons): string {
  return `<svg width="20" height="20" viewBox="0 0 24 24" role="presentation" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

interface HudActions {
  pause(): void;
  assist(): void;
  view(): void;
  toggleVoice(): void;
}

type SpeakingVoice = { speaker: 'akai' | 'xiaoli' | RacerId; level: number };
const METER_RESPONSE = [1, .56, .31, .17] as const;

function hostPortrait(id: 'akai' | 'xiaoli', name: string): string {
  return `<span class="duo-host" data-host="${id}">
    <img src="./assets/ui/commentator_${id}.webp" width="50" height="50" alt="" draggable="false">
    <span class="duo-name">${name}</span>
  </span>`;
}

const HUD = `
  <section class="cockpit" aria-label="竞速仪表" data-state="racing" hidden>
    <div class="hud-top">
      <ol class="hud-ranks wing-glass" aria-label="实时名次">
        ${Array.from({ length: 4 }, (_, index) => `
          <li class="rank-line">
            <span class="rank-number" aria-hidden="true">${index + 1}</span>
            <span data-rank-name data-hud-text></span>
            <span data-rank-label data-hud-text>${RANK_LABELS[index]}</span>
          </li>`).join('')}
      </ol>
      <div class="hud-center">
        <div class="hud-clock wing-glass">
          <span class="clock-caption" data-hud-text data-position>发车计时</span>
          <strong class="clock-figures" data-hud-text data-clock>5:00</strong>
          <button type="button" class="wing-button assist-live" data-action="assist-live">休闲档</button>
        </div>
        <div class="wing-alert" role="status" data-alert hidden>
          ${icon('alert')}<span data-hud-text data-alert-text></span>
        </div>
      </div>
      <div class="hud-nav">
        <div class="hud-route wing-glass">
          <div class="route-heading">
            <span class="route-index" data-hud-text data-segment-index>S1</span>
            <strong class="route-full" data-hud-text data-segment-full></strong>
            <strong class="route-short" data-hud-text data-segment-short></strong>
          </div>
          <div class="route-details">
            <span class="route-distance" data-hud-text data-distance></span>
            <span class="route-checkpoint" data-hud-text data-checkpoint></span>
          </div>
          <svg class="route-map" viewBox="0 0 100 56" aria-hidden="true">
            <polyline class="map-shadow" fill="none"/>
            <polyline class="map-route" fill="none"/>
            <circle class="map-finish" r="2.2"/>
            <circle class="map-rival" r="2"/>
            <circle class="map-rival" r="2"/>
            <circle class="map-rival" r="2"/>
            <circle class="map-player" r="3.15"/>
          </svg>
          <div class="route-progress" aria-hidden="true"><i></i></div>
        </div>
        <div class="hud-tools">
          <button type="button" class="wing-button wing-icon" data-action="pause" aria-label="暂停" title="暂停（P / Esc）">${icon('pause')}</button>
          <button type="button" class="wing-button wing-icon" data-action="view" aria-label="切换视角" title="切换视角">${icon('camera')}</button>
        </div>
      </div>
      <div class="duo-slot"></div>
    </div>
    <div class="hud-bottom">
      <div class="hud-steer" aria-label="转向">
        <button type="button" class="wing-button drive-button" data-action="steer-left" title="左转（A / ←）">${icon('left')}<span data-hud-text>左转</span></button>
        <button type="button" class="wing-button drive-button" data-action="steer-right" title="右转（D / →）">${icon('right')}<span data-hud-text>右转</span></button>
      </div>
      <div class="hud-gauge wing-glass">
        <div class="gauge-arc" aria-hidden="true"></div>
        <div class="gauge-speed">
          <strong data-hud-text data-speed>0</strong>
          <span data-hud-text>km/h</span>
        </div>
        <div class="gauge-nitro">
          <i aria-hidden="true"></i><i aria-hidden="true"></i><b data-hud-text data-nitro>0/2</b>
        </div>
        <div class="gauge-signal" data-hud-text data-gauge-signal>双槽氮气</div>
      </div>
      <div class="hud-actions" aria-label="驾驶动作">
        <button type="button" class="wing-button drive-button gadget-button" data-action="sabotage" aria-label="损招锁敌" title="损招锁敌（Q / E）">
          ${icon('target')}<span data-hud-text>损招</span><small data-hud-text data-gadget>待拾取</small>
        </button>
        <button type="button" class="wing-button drive-button drift-button" data-action="drift" aria-label="漂移格挡" title="漂移格挡（Shift）">
          ${icon('drift')}<span data-hud-text data-drift>漂移</span><small data-hud-text data-drift-tip>漂移格挡</small>
        </button>
        <button type="button" class="wing-button drive-button boost-button" data-action="boost" aria-label="喷射／氮气" title="喷射／氮气（Space）">
          ${icon('boost')}<span data-hud-text>喷射</span><small data-hud-text data-boost-tip>氮气</small>
        </button>
      </div>
    </div>
  </section>
  <aside class="duo-commentary" aria-label="现场解说" hidden>
    ${hostPortrait('akai', '阿凯')}${hostPortrait('xiaoli', '小梨')}
    <span class="duo-meter" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    <button type="button" class="wing-button duo-mute" data-action="toggle-voice" aria-label="关闭解说" aria-pressed="true">解说</button>
  </aside>`;

function isControl(action: string): action is DriveControl {
  return action === 'steer-left' || action === 'steer-right' || action === 'drift' || action === 'boost' || action === 'sabotage';
}

function writeText(node: Element, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function boostPrompt(racer: RacerState): 'landing' | 'air' | 'nitro' {
  return racer.landingWindow > 0 ? 'landing' : racer.airborne ? 'air' : 'nitro';
}

class Minimap {
  private readonly dots: SVGCircleElement[];
  private readonly sample = trackAt(0);
  private readonly scale: number;
  private readonly centerX: number;
  private readonly centerZ: number;

  constructor(map: SVGSVGElement) {
    const points = Array.from({ length: 141 }, (_, index) => trackAt(index * TRACK_LENGTH / 140));
    const minX = Math.min(...points.map(point => point.x));
    const maxX = Math.max(...points.map(point => point.x));
    const minZ = Math.min(...points.map(point => point.z));
    const maxZ = Math.max(...points.map(point => point.z));
    this.centerX = (minX + maxX) / 2;
    this.centerZ = (minZ + maxZ) / 2;
    this.scale = Math.min(88 / Math.max(1, maxX - minX), 44 / Math.max(1, maxZ - minZ));
    const path = points.map(point => `${this.x(point.x).toFixed(1)},${this.y(point.z).toFixed(1)}`).join(' ');
    for (const polyline of map.querySelectorAll('polyline')) polyline.setAttribute('points', path);
    const finish = map.querySelector<SVGCircleElement>('.map-finish')!;
    const last = points[points.length - 1];
    this.move(finish, last.x, last.z);
    this.dots = Array.from(map.querySelectorAll<SVGCircleElement>('.map-player, .map-rival'));
    const player = this.dots.pop()!;
    this.dots.unshift(player);
  }

  update(sim: RaceSim): void {
    for (let index = 0; index < this.dots.length; index += 1) {
      const dot = this.dots[index];
      const racer = sim.racers[index];
      dot.toggleAttribute('hidden', !racer);
      if (!racer) continue;
      sampleTrack(racer.s, this.sample);
      this.move(dot, this.sample.x, this.sample.z);
    }
  }

  private x(value: number): number {
    return 50 + (value - this.centerX) * this.scale;
  }

  private y(value: number): number {
    return 28 - (value - this.centerZ) * this.scale;
  }

  private move(dot: SVGCircleElement, x: number, z: number): void {
    dot.setAttribute('cx', this.x(x).toFixed(1));
    dot.setAttribute('cy', this.y(z).toFixed(1));
  }
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly actions: HudActions;
  private readonly controls: DriveInputBuffer;
  private readonly cockpit: HTMLElement;
  private readonly duo: HTMLElement;
  private readonly duoSlot: HTMLElement;
  private readonly meterBars: HTMLElement[];
  private readonly meterLevels = [0, 0, 0, 0];
  private readonly clock: HTMLElement;
  private readonly position: HTMLElement;
  private readonly segmentIndex: HTMLElement;
  private readonly segmentFull: HTMLElement;
  private readonly segmentShort: HTMLElement;
  private readonly distance: HTMLElement;
  private readonly checkpoint: HTMLElement;
  private readonly progress: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly gauge: HTMLElement;
  private readonly nitro: HTMLElement;
  private readonly gaugeSignal: HTMLElement;
  private readonly drift: HTMLElement;
  private readonly driftButton: HTMLButtonElement;
  private readonly boostTip: HTMLElement;
  private readonly gadget: HTMLElement;
  private readonly assist: HTMLButtonElement;
  private readonly alert: HTMLElement;
  private readonly alertText: HTMLElement;
  private readonly rankList: HTMLOListElement;
  private readonly rankRows: HTMLLIElement[];
  private readonly rankNames: HTMLElement[];
  private readonly rankLabels: HTMLElement[];
  private readonly minimap: Minimap;
  private readonly routeSample = trackAt(0);
  private readonly checkpointSample = trackAt(0);
  private readonly pointers = new Map<number, HTMLButtonElement>();
  private mapBucket = -1;
  private previousSim: RaceSim | null = null;
  private previousSpeed = -1;
  private previousProgress = -1;

  constructor(root: HTMLElement, actions: HudActions, controls: DriveInputBuffer) {
    this.root = root;
    this.actions = actions;
    this.controls = controls;
    root.innerHTML = HUD;
    const find = <T extends Element = HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
    this.cockpit = find('.cockpit');
    this.duo = find('.duo-commentary');
    this.duoSlot = find('.duo-slot');
    this.meterBars = Array.from(this.duo.querySelectorAll('.duo-meter i'));
    this.clock = find('[data-clock]');
    this.position = find('[data-position]');
    this.segmentIndex = find('[data-segment-index]');
    this.segmentFull = find('[data-segment-full]');
    this.segmentShort = find('[data-segment-short]');
    this.distance = find('[data-distance]');
    this.checkpoint = find('[data-checkpoint]');
    this.progress = find('.route-progress i');
    this.speed = find('[data-speed]');
    this.gauge = find('.hud-gauge');
    this.nitro = find('[data-nitro]');
    this.gaugeSignal = find('[data-gauge-signal]');
    this.drift = find('[data-drift]');
    this.driftButton = find('[data-action="drift"]');
    this.boostTip = find('[data-boost-tip]');
    this.gadget = find('[data-gadget]');
    this.assist = find('[data-action="assist-live"]');
    this.alert = find('[data-alert]');
    this.alertText = find('[data-alert-text]');
    this.rankList = find('.hud-ranks');
    this.rankRows = Array.from(root.querySelectorAll('.rank-line'));
    this.rankNames = Array.from(root.querySelectorAll('[data-rank-name]'));
    this.rankLabels = Array.from(root.querySelectorAll('[data-rank-label]'));
    this.minimap = new Minimap(find<SVGSVGElement>('.route-map'));
    root.addEventListener('pointerdown', this.onPointerDown);
    root.addEventListener('pointerup', this.onPointerEnd);
    root.addEventListener('pointercancel', this.onPointerEnd);
    root.addEventListener('lostpointercapture', this.onPointerEnd);
    root.addEventListener('click', this.onClick);
  }

  update(sim: RaceSim | null, settings: Settings, paused: boolean, voice: SpeakingVoice | null): void {
    this.updateCommentary(sim, settings, paused, voice);
    const visible = sim !== null && !paused && (sim.phase === 'countdown' || sim.phase === 'racing');
    if (this.cockpit.hidden === visible) {
      this.cockpit.hidden = !visible;
      if (!visible) this.clearInput();
    }
    if (!sim || !visible) return;
    const player = sim.player;
    const free = sim.options.mode === 'free';
    const segmentNumber = sampleTrack(player.s, this.routeSample).segment;
    const segment = TRACK_SEGMENTS[segmentNumber] ?? TRACK_SEGMENTS[0];
    const rank = sim.rankings.indexOf(player) + 1;
    const distance = Math.max(0, Math.ceil(TRACK_LENGTH - player.s));
    const speed = Math.max(0, Math.round(player.speed * 3.6));
    const locked = player.lock > 0;
    const notice = sim.notice;
    const showNotice = notice.text !== '' && notice.until > sim.tick / TICKS_PER_SECOND;

    this.rankList.hidden = free;
    for (let index = 0; index < this.rankRows.length && !free; index += 1) {
      const racer = sim.rankings[index];
      this.rankRows[index].classList.toggle('is-player', racer === player);
      writeText(this.rankNames[index], RACERS[racer.id].name);
      writeText(this.rankLabels[index], RANK_LABELS[index]);
    }
    writeText(this.position, free ? '练习路线' : `第 ${rank} / 4 位`);
    writeText(this.clock, free ? '自由试车' : formatClock(sim.remaining));
    this.clock.classList.toggle('is-low', !free && sim.remaining <= 60);
    this.clock.classList.toggle('is-free', free);
    writeText(this.assist, settings.assist === 'casual' ? '休闲档' : '竞技档');
    writeText(this.segmentIndex, `S${segmentNumber + 1}`);
    writeText(this.segmentFull, segment.name);
    writeText(this.segmentShort, segment.short);
    writeText(this.distance, `距终点 ${distance} m`);
    const checkpointDistance = Math.max(0, Math.ceil(segment.end - player.s));
    const approach = sampleTrack(Math.min(segment.end, player.s + 38), this.checkpointSample);
    const here=this.routeSample;
    const turn=Math.atan2(approach.tx*here.bx+approach.ty*here.by+approach.tz*here.bz,
      approach.tx*here.tx+approach.ty*here.ty+approach.tz*here.tz);
    const arrow = turn > .09 ? '↰' : turn < -.09 ? '↱' : '↑';
    writeText(this.checkpoint, `${arrow} 检查点 ${checkpointDistance} m`);
    if (distance !== this.previousProgress) {
      this.previousProgress = distance;
      this.progress.style.transform = `scaleX(${1 - Math.min(TRACK_LENGTH, distance) / TRACK_LENGTH})`;
    }
    if (speed !== this.previousSpeed) {
      this.previousSpeed = speed;
      writeText(this.speed, String(speed));
      this.gauge.style.setProperty('--speed-arc', `${Math.min(1, speed / 260) * 100}deg`);
    }
    const nitro = String(player.nitro);
    if (this.gauge.dataset.nitro !== nitro) {
      this.gauge.dataset.nitro = nitro;
      writeText(this.nitro, `${nitro}/2`);
    }
    const charge = player.nitro === 2 ? '氮气已满' : `蓄氮 ${Math.floor(player.nitroCharge * 100)}%`;
    writeText(this.gaugeSignal, player.boostTime > 0 && player.boostKind ? BOOST_LABELS[player.boostKind] : charge);
    writeText(this.gadget, player.gadget ? GADGET_LABELS[player.gadget] : '待拾取');
    writeText(this.drift, locked ? '按住' : '漂移');
    const prompt = boostPrompt(player);
    const landing = prompt === 'landing';
    writeText(this.boostTip, BOOST_LABELS[prompt]);
    this.driftButton.classList.toggle('is-locked', locked);
    this.alert.hidden = !locked && !landing && !showNotice;
    if (locked || landing || showNotice) {
      const tone = locked ? 'danger' : landing ? 'boost' : notice.tone;
      if (this.alert.dataset.tone !== tone) this.alert.dataset.tone = tone;
      writeText(this.alertText, locked ? '红光锁定 · 按住漂移格挡' : landing ? '现在按喷射 · 落地小喷' : notice.text.replace('偏转格挡','漂移格挡'));
    }
    const bucket = Math.floor(sim.tick / 5);
    if (bucket !== this.mapBucket || sim !== this.previousSim) {
      this.mapBucket = bucket;
      this.previousSim = sim;
      this.minimap.update(sim);
    }
  }

  updateCommentary(sim: RaceSim | null, settings: Settings, paused: boolean, voice: SpeakingVoice | null): void {
    const phase = sim?.phase;
    const available = !paused && !settings.muted && !settings.voiceMuted && (phase === 'racing' || phase === 'victory');
    const parent = phase === 'victory' ? this.root : this.duoSlot;
    if (this.duo.parentElement !== parent) parent.append(this.duo);
    this.duo.hidden = !available;
    const host = available && (voice?.speaker === 'akai' || voice?.speaker === 'xiaoli') ? voice.speaker : '';
    if (this.duo.dataset.speaker !== host) {
      this.duo.dataset.speaker = host;
      this.duo.classList.toggle('on-air', !!host);
      this.duo.inert = !host;
      this.duo.setAttribute('aria-hidden', String(!host));
      this.meterLevels.fill(0);
    }
    if (!host || !voice) return;
    const level = Math.min(1, Math.max(0, voice.level));
    for (let i = 0; i < this.meterBars.length; i++) {
      this.meterLevels[i] += (level - this.meterLevels[i]) * METER_RESPONSE[i];
      this.meterBars[i].style.transform = `scaleY(${(.12 + .88 * this.meterLevels[i]).toFixed(3)})`;
    }
  }
  clearInput(): void {
    while (this.pointers.size) {
      const entry = this.pointers.entries().next().value;
      if (entry) this.release(entry[0], entry[1]);
    }
    this.controls.clear();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('.drive-button');
    const action = button?.dataset.action ?? '';
    if (event.button !== 0 || this.cockpit.hidden || !button || !isControl(action)) return;
    event.preventDefault();
    this.pointers.set(event.pointerId, button);
    if (event.isTrusted) button.setPointerCapture(event.pointerId);
    button.classList.add('is-pressed');
    this.controls.press(event.pointerId, action);
  };

  private readonly onPointerEnd = (event: PointerEvent): void => {
    const button = this.pointers.get(event.pointerId);
    if (!button) return;
    this.release(event.pointerId, button, event.type !== 'pointerup');
  };

  private release(pointer: number, button: HTMLButtonElement, cancelled = true): void {
    this.pointers.delete(pointer);
    this.controls.release(pointer, cancelled);
    if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
    const remains = [...this.pointers.values()].includes(button);
    if (!remains) button.classList.remove('is-pressed');
  }

  private readonly onClick = (event: MouseEvent): void => {
    const action = (event.target as Element | null)?.closest('button')?.getAttribute('data-action') ?? '';
    if (action === 'toggle-voice' && !this.duo.inert) this.actions.toggleVoice();
    if (this.cockpit.hidden) return;
    if (isControl(action) && event.detail === 0) {
      this.controls.press('accessible-click', action);
      this.controls.release('accessible-click');
    }
    if (action === 'pause') this.actions.pause();
    if (action === 'assist-live') this.actions.assist();
    if (action === 'view') this.actions.view();
  };
}
