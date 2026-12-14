import { COUNTDOWN_DURATION, RACE_LIMIT, type RaceSim } from '../sim/raceSim';
import { PODIUM, PODIUM_PLACES, podiumPoseTitle, podiumRankAt } from '../sim/podium.ts';
import type { Settings } from '../sim/storage';
import { COASTER, FIRE_RAMP, RING_STATIONS, TRACK_SEGMENTS } from '../sim/track';
import { RACERS, RANK_LABELS, type Assist, type HeroId, type Quality, type RaceMode } from '../sim/types';
import { formatClock } from './HudController';

type AudioChannel = 'music' | 'engine' | 'effects' | 'voice';

interface OverlayActions {
  start(): void;
  resume(): void;
  restart(): void;
  garage(): void;
  freeRide(): void;
  skipVictory(): void;
  seekFreeRide(distance: number): void;
  setHero(id: HeroId): void;
  setMode(mode: RaceMode): void;
  setAssist(assist: Assist): void;
  setQuality(quality: Quality): void;
  setMuted(muted: boolean): void;
  setAudioMuted(channel: AudioChannel, muted: boolean): void;
}

interface OverlayState {
  sim: RaceSim | null;
  settings: Settings;
  paused: boolean;
  pauseReason: string;
  loading: string;
  error: string;
  best: number | null;
}

type Screen = 'loading' | 'error' | 'garage' | 'paused' | 'countdown' | 'victory' | 'results' | 'timeout' | 'race';

const AUDIO_CHANNELS: Record<AudioChannel, string> = {
  music: '音乐',
  engine: '引擎',
  effects: '音效',
  voice: '解说与人声',
};

const AUDIO_KEYS: Record<AudioChannel, 'musicMuted' | 'engineMuted' | 'effectsMuted' | 'voiceMuted'> = {
  music: 'musicMuted',
  engine: 'engineMuted',
  effects: 'effectsMuted',
  voice: 'voiceMuted',
};

const audioChannels = Object.keys(AUDIO_CHANNELS) as AudioChannel[];
const practiceCheckpoints: readonly [number,string][] = [
  [0, 'S1 · '+TRACK_SEGMENTS[0].short], [COASTER.first-24, 'S2 · 回环入口'],
  [(COASTER.first+COASTER.second)/2,'S2 · 首环倒悬'], [COASTER.takeoff+18,'S2 · 飞天断口'],
  [FIRE_RAMP.takeoff-46,'S3 · 五环跳台'], [RING_STATIONS[2]+2,'S3 · 环中飞行'],
  [2670,'S4 · 工业暴雨'], [3990,'S5 · '+TRACK_SEGMENTS[4].short], [4910,'S6 · '+TRACK_SEGMENTS[5].short],
];
const chevron = '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 5l7 7-7 7"/></svg>';
function choices(legend: string, key: string, first: readonly [string, string], second: readonly [string, string]): string {
  return `
    <fieldset class="choice-group">
      <legend data-hud-text>${legend}</legend>
      <div class="choice-buttons">
        <button type="button" class="wing-button" data-action="${key}-${first[0]}" aria-pressed="false">${first[1]}</button>
        <button type="button" class="wing-button" data-action="${key}-${second[0]}" aria-pressed="false">${second[1]}</button>
      </div>
    </fieldset>`;
}

const assistChoice = choices('驾驶辅助', 'assist', ['casual', '休闲档'], ['pro', '竞技档']);
const qualityChoice = choices('画质', 'quality', ['high', '高'], ['low', '低']);

function audioButton(action: string, label: string): string {
  return `<button type="button" class="wing-button" data-action="${action}" aria-pressed="false">
    <span>${label}</span><span class="audio-state" data-audio-state aria-hidden="true">OFF</span>
  </button>`;
}

function garageScreen(): string {
  return `
    <section class="overlay garage-screen" data-state="garage" aria-label="赛前整备">
      <div class="garage-voice">${audioButton('audio-voice', '解说')}</div>
      <header class="garage-brand">
        <p data-hud-text>APEX RUSH <span>NEON BAY</span></p>
        <h1 data-hud-text>极速破界<span>霓虹湾</span></h1>
      </header>
      <div class="garage-console wing-glass">
        <fieldset class="choice-group driver-choice">
          <legend data-hud-text>选择车手</legend>
          <div class="choice-buttons">
            <button type="button" class="wing-button driver-option driver-linyu" data-action="hero-linyu" aria-pressed="false">
              <i aria-hidden="true"></i><strong data-hud-text>林屿</strong><span data-hud-text>银白 · 电光蓝</span>
            </button>
            <button type="button" class="wing-button driver-option driver-susa" data-action="hero-susa" aria-pressed="false">
              <i aria-hidden="true"></i><strong data-hud-text>苏飒</strong><span data-hud-text>炽红 · 曜黑</span>
            </button>
          </div>
        </fieldset>
        <div class="garage-prefs">
          ${choices('赛制', 'mode', ['race', '4 人主赛'], ['free', '自由试车'])}
          ${assistChoice}
          ${qualityChoice}
        </div>
        <p class="assist-detail">
          <span data-hud-text>休闲档 · 畅爽辅助 · 易夺冠</span>
          <span data-hud-text>竞技档 · 高速微操 · 公平对抗</span>
        </p>
        <div class="garage-launch">
          <button type="button" class="wing-button wing-primary" data-action="start"><span data-hud-text data-start-label>进入赛道</span>${chevron}</button>
          <div class="garage-facts">
            <span data-hud-text data-mode-detail>5:00 · 5.6 km</span>
            <span data-hud-text data-best hidden></span>
          </div>
        </div>
      </div>
    </section>`;
}

function pauseScreen(locked: boolean, free: boolean): string {
  return `
    <section class="overlay modal-screen" data-state="paused" role="dialog" aria-modal="true" aria-labelledby="pause-title">
      <div class="modal-card wing-glass">
        <header class="modal-heading">
          <h2 id="pause-title" data-hud-text>比赛暂停</h2>
          <p data-hud-text data-pause-reason></p>
        </header>
        <div class="pause-prefs">${assistChoice}${qualityChoice}</div>
        <fieldset class="choice-group pause-audio">
          <legend data-hud-text>声音</legend>
          <div class="audio-buttons">
            ${audioButton('mute', '总声')}
            ${audioChannels.map(channel => audioButton(`audio-${channel}`, AUDIO_CHANNELS[channel])).join('')}
          </div>
        </fieldset>
        ${free ? `<div class="pause-checkpoint">
          <label for="free-checkpoint" data-hud-text>练习赛段</label>
          <select id="free-checkpoint" class="wing-button" data-action="seek-free-ride">
            <option value="" selected disabled>选择赛段</option>
            ${practiceCheckpoints.map(([s, label]) => `<option value="${s}">${label}</option>`).join('')}
          </select>
        </div>` : ''}
        <div class="modal-actions">
          <button type="button" class="wing-button wing-primary" data-action="resume">继续${chevron}</button>
          ${locked ? '' : '<button type="button" class="wing-button" data-action="restart">重新开始</button><button type="button" class="wing-button" data-action="garage">回整备</button>'}
        </div>
      </div>
    </section>`;
}

function countdownScreen(): string {
  return `
    <section class="overlay countdown-screen" data-state="countdown" aria-label="发车倒计时">
      <div class="countdown-card wing-glass">
        <div class="countdown-lights" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
        <strong class="countdown-digit" data-hud-text data-count>5</strong>
        <span class="countdown-hint" data-hud-text data-launch-hint>倒数最后一拍按喷射</span>
      </div>
    </section>`;
}

function rankingList(): string {
  return `
    <ol class="result-ranks" aria-label="结算排名">
      ${RANK_LABELS.map((label, index) => `
        <li>
          <span class="result-rank-number" aria-hidden="true">${index + 1}</span>
          <strong data-hud-text>${label}</strong><span data-hud-text data-result-name></span>
        </li>`).join('')}
    </ol>`;
}

function victoryScreen(): string {
  return `
    <section class="overlay victory-screen" data-state="victory" aria-label="霓虹湾颁奖仪式">
      <div class="victory-strip wing-glass">
        <span class="cinematic-status" data-hud-text data-spotlight></span>
        <div class="victory-subject">
          <h2 data-hud-text data-podium-name></h2>
          <p data-hud-text data-victory-title></p>
        </div>
        <button type="button" class="wing-button" data-action="skip-victory" disabled>跳过过场</button>
        <div class="victory-progress" aria-hidden="true"><i></i></div>
      </div>
    </section>`;
}

function resultsScreen(timedOut: boolean): string {
  return `
    <section class="overlay result-screen" data-state="${timedOut ? 'timeout' : 'results'}" aria-label="${timedOut ? '比赛超时' : '比赛结算'}">
      <div class="result-card wing-glass">
        <header>
          <span class="result-kicker" data-hud-text>霓虹湾大环线</span>
          <h2 data-hud-text>${timedOut ? '比赛超时' : '比赛结算'}</h2>
          <p data-hud-text data-result-summary></p>
        </header>
        ${timedOut ? '' : rankingList()}
        <div class="modal-actions result-actions">
          <button type="button" class="wing-button wing-primary" data-action="restart">再来一局${chevron}</button>
          <button type="button" class="wing-button" data-action="garage">换车手</button>
          <button type="button" class="wing-button" data-action="free-ride">自由试车</button>
        </div>
      </div>
    </section>`;
}

function screenFor(state: OverlayState): Screen {
  if (state.error) return 'error';
  if (state.loading) return 'loading';
  if (!state.sim) return 'garage';
  if (state.paused) return 'paused';
  return state.sim.phase === 'racing' ? 'race' : state.sim.phase;
}

export class Overlays {
  private screen: Screen | null = null;
  private sim: RaceSim | null = null;
  private settings: Settings | null = null;
  private pauseLocked = false;
  private pauseFree = false;
  private preferencesKey = '';
  private readonly nodes = new Map<string, HTMLElement>();

  constructor(private readonly root: HTMLElement, private readonly actions: OverlayActions) {
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('change', this.onChange);
  }

  update(state: OverlayState): void {
    const screen = screenFor(state);
    const locked = state.sim?.phase === 'victory';
    const free = state.sim?.options.mode === 'free';
    const newScreen = this.screen !== screen || (screen === 'paused' && (this.pauseLocked !== locked || this.pauseFree !== free));
    if (newScreen) this.show(screen, locked, free);
    this.settings = state.settings;
    this.updateOptions(state.settings);

    switch (screen) {
      case 'garage':
        this.text('[data-start-label]', state.settings.mode === 'race' ? '进入赛道' : '开始试车');
        this.text('[data-mode-detail]', state.settings.mode === 'race' ? `${formatClock(RACE_LIMIT)} · 5.6 km` : '无计时 · 完整赛道');
        this.text('[data-best]', state.best === null ? '' : `个人最佳 ${state.best.toFixed(2)} s`);
        this.node('[data-best]').hidden = state.best === null;
        break;
      case 'paused':
        this.text('[data-pause-reason]', state.pauseReason || '准备好后继续比赛');
        break;
      case 'loading':
        this.text('[data-load-detail]', state.loading);
        break;
      case 'error':
        this.text('[data-load-detail]', state.error);
        break;
    }

    const sim = state.sim;
    if (sim) {
      if (screen === 'countdown') {
        const count = Math.max(1, Math.ceil(COUNTDOWN_DURATION - sim.phaseTime));
        this.text('[data-count]', String(count));
        this.text('[data-launch-hint]', count === 1 ? '准备起步喷' : '倒数最后一拍按喷射');
        const card = this.node('.countdown-card');
        if (card.dataset.count !== String(count)) card.dataset.count = String(count);
      }
      if (screen === 'victory' && sim.champion) {
        const rank = podiumRankAt(sim.phaseTime);
        const group = sim.phaseTime >= PODIUM.groupAt;
        const id = rank ? sim.rankings[rank - 1].id : sim.champion;
        this.text('[data-spotlight]', group ? '冠亚季军荣耀合影' : rank ? RANK_LABELS[rank - 1] : '率先冲线');
        this.text('[data-podium-name]', group
          ? PODIUM_PLACES.map(place => RACERS[sim.rankings[place - 1].id].name).join(' · ') : RACERS[id].name);
        this.text('[data-victory-title]', group ? '' : rank ? podiumPoseTitle(rank, id) : RACERS[id].carName);
        this.node('[data-victory-title]').hidden = group;
        this.node('.victory-strip').dataset.beat = group ? 'group' : rank ? String(rank) : 'finish';
        (this.node('[data-action="skip-victory"]') as HTMLButtonElement).disabled = !sim.canSkipVictory;
        this.progress('.victory-progress i', sim.phaseTime / PODIUM.duration);
      }
      if (screen === 'results' && (newScreen || this.sim !== sim)) {
        this.updateRankings(sim);
        this.text('[data-result-summary]', `冠军用时 ${sim.raceTime.toFixed(2)} s`);
      }
      if (screen === 'timeout') this.text('[data-result-summary]', `赛表 ${formatClock(sim.remaining)} · 车手 ${RACERS[sim.player.id].name}`);
    }
    this.sim = sim;
  }

  private updateRankings(sim: RaceSim): void {
    this.root.querySelectorAll<HTMLElement>('[data-result-name]').forEach((name, index) => {
      const racer = sim.rankings[index];
      const isPlayer = racer === sim.player;
      name.textContent = RACERS[racer.id].name;
      const row = name.closest('li');
      row?.classList.toggle('is-player', isPlayer);
      row?.classList.toggle('is-champion', racer.id === sim.champion);
      if (isPlayer) name.setAttribute('aria-label', `${RACERS[racer.id].name}，你的车手`);
      else name.removeAttribute('aria-label');
    });
  }

  private show(screen: Screen, locked: boolean, free: boolean): void {
    this.screen = screen;
    this.pauseLocked = locked;
    this.pauseFree = free;
    this.preferencesKey = '';
    this.nodes.clear();
    switch (screen) {
      case 'garage': this.root.innerHTML = garageScreen(); break;
      case 'paused': this.root.innerHTML = pauseScreen(locked, free); break;
      case 'countdown': this.root.innerHTML = countdownScreen(); break;
      case 'victory': this.root.innerHTML = victoryScreen(); break;
      case 'results': this.root.innerHTML = resultsScreen(false); break;
      case 'timeout': this.root.innerHTML = resultsScreen(true); break;
      case 'race': this.root.replaceChildren(); break;
      case 'loading':
      case 'error':
        this.root.innerHTML = `
          <section class="overlay modal-screen loading-screen" data-state="${screen}">
            <div class="modal-card wing-glass" role="${screen === 'error' ? 'alert' : 'status'}">
              <h2 data-hud-text>${screen === 'error' ? '霓虹湾暂时无法启动' : '正在进入霓虹湾'}</h2>
              <p data-hud-text data-load-detail></p>
              ${screen === 'loading'
                ? '<div class="loading-bar" aria-hidden="true"></div>'
                : '<button type="button" class="wing-button" data-action="reload">重新加载</button>'}
            </div>
          </section>`;
        break;
    }
    if (screen === 'paused') this.node('[data-action="resume"]').focus({ preventScroll: true });
  }

  private updateOptions(settings: Settings): void {
    if (this.screen !== 'garage' && this.screen !== 'paused') return;
    const key = `${settings.hero}/${settings.mode}/${settings.assist}/${settings.quality}/${settings.muted}/${settings.musicMuted}/${settings.engineMuted}/${settings.effectsMuted}/${settings.voiceMuted}`;
    if (key === this.preferencesKey) return;
    this.preferencesKey = key;

    for (const button of this.root.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')) {
      const action = button.dataset.action;
      if (!action) continue;
      const [kind, value] = action.split('-');
      let pressed = false;
      switch (kind) {
        case 'hero': pressed = value === settings.hero; break;
        case 'mode': pressed = value === settings.mode; break;
        case 'assist': pressed = value === settings.assist; break;
        case 'quality': pressed = value === settings.quality; break;
        case 'mute':
          pressed = !settings.muted;
          button.setAttribute('aria-label', `总声音 ${pressed ? '开' : '关'}`);
          break;
        case 'audio':
          if (Object.hasOwn(AUDIO_KEYS, value)) {
            const channel = value as AudioChannel;
            pressed = !settings[AUDIO_KEYS[channel]];
            button.setAttribute('aria-label', `${AUDIO_CHANNELS[channel]} ${pressed ? '开' : '关'}`);
          }
          break;
      }
      button.setAttribute('aria-pressed', String(pressed));
      const audioState = button.querySelector('[data-audio-state]');
      if (audioState) audioState.textContent = pressed ? 'ON' : 'OFF';
    }
  }

  private node(selector: string): HTMLElement {
    const cached = this.nodes.get(selector);
    if (cached) return cached;
    const node = this.root.querySelector<HTMLElement>(selector);
    if (!node) throw new Error(`Missing overlay control: ${selector}`);
    this.nodes.set(selector, node);
    return node;
  }

  private text(selector: string, value: string): void {
    const node = this.node(selector);
    if (node.textContent !== value) node.textContent = value;
  }

  private progress(selector: string, value: number): void {
    this.node(selector).style.transform = `scaleX(${value})`;
  }

  private readonly onChange = (event: Event): void => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.dataset.action !== 'seek-free-ride' || select.value === '') return;
    const distance = Number(select.value);
    if (!practiceCheckpoints.some(([s]) => s === distance)) return;
    this.actions.seekFreeRide(distance);
    select.value = '';
  };

  private readonly onClick = (event: MouseEvent): void => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('button[data-action]');
    const action = button?.dataset.action;
    if (!action || !this.settings) return;
    switch (action) {
      case 'reload': location.reload(); break;
      case 'start': this.actions.start(); break;
      case 'resume': this.actions.resume(); break;
      case 'restart': this.actions.restart(); break;
      case 'garage': this.actions.garage(); break;
      case 'free-ride': this.actions.freeRide(); break;
      case 'skip-victory': this.actions.skipVictory(); break;
      case 'hero-linyu': this.actions.setHero('linyu'); break;
      case 'hero-susa': this.actions.setHero('susa'); break;
      case 'mode-race': this.actions.setMode('race'); break;
      case 'mode-free': this.actions.setMode('free'); break;
      case 'assist-casual': this.actions.setAssist('casual'); break;
      case 'assist-pro': this.actions.setAssist('pro'); break;
      case 'quality-high': this.actions.setQuality('high'); break;
      case 'quality-low': this.actions.setQuality('low'); break;
      case 'mute': this.actions.setMuted(!this.settings.muted); break;
      default: {
        const channel = action.slice('audio-'.length) as AudioChannel;
        if (action.startsWith('audio-') && Object.hasOwn(AUDIO_KEYS, channel)) {
          this.actions.setAudioMuted(channel, !this.settings[AUDIO_KEYS[channel]]);
        }
      }
    }
  };
}
