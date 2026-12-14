import type { Assist, HeroId, Quality, RaceMode } from './types.ts';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface Settings {
  hero: HeroId;
  assist: Assist;
  mode: RaceMode;
  quality: Quality;
  muted: boolean;
  musicMuted: boolean;
  engineMuted: boolean;
  effectsMuted: boolean;
  voiceMuted: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  hero: 'linyu', assist: 'casual', mode: 'race', quality: 'high', muted: false,
  musicMuted: false, engineMuted: false, effectsMuted: false, voiceMuted: false,
};

export type PersonalBests = Record<HeroId, number | null>;

const SETTINGS_KEY = 'neon-bay.settings.v1';
const BEST_KEY = 'neon-bay.personal-bests.v1';

function checksum(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function objectData(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined;
}

function read(storage: StorageLike | null | undefined, key: string): Record<string, unknown> | undefined {
  try {
    const stored = storage?.getItem(key);
    if (!stored) return undefined;
    const envelope = objectData(JSON.parse(stored));
    const payload = envelope?.payload;
    if (typeof payload !== 'string' || envelope?.checksum !== checksum(payload)) return undefined;
    return objectData(JSON.parse(payload));
  } catch {
    // Corrupt data or storage blocked by the browser leaves the defaults usable.
    return undefined;
  }
}

function write(storage: StorageLike | null | undefined, key: string, value: Settings | PersonalBests): boolean {
  if (!storage) return false;
  const payload = JSON.stringify(value);
  try {
    storage.setItem(key, JSON.stringify({ payload, checksum: checksum(payload) }));
    return true;
  } catch {
    // Privacy settings and a full quota can disable persistence mid-session.
    return false;
  }
}

export function loadSettings(storage?: StorageLike | null): Settings {
  const data = read(storage, SETTINGS_KEY);
  if (!data) return { ...DEFAULT_SETTINGS };
  return {
    hero: data.hero === 'susa' ? 'susa' : 'linyu',
    assist: data.assist === 'pro' ? 'pro' : 'casual',
    mode: data.mode === 'free' ? 'free' : 'race',
    quality: data.quality === 'low' ? 'low' : 'high',
    muted: data.muted === true,
    musicMuted: data.musicMuted === true,
    engineMuted: data.engineMuted === true,
    effectsMuted: data.effectsMuted === true,
    voiceMuted: data.voiceMuted === true,
  };
}

export function saveSettings(storage: StorageLike | null | undefined, settings: Settings): boolean {
  return write(storage, SETTINGS_KEY, settings);
}

function validTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 300 ? value : null;
}

export function loadBest(storage?: StorageLike | null): PersonalBests {
  const data = read(storage, BEST_KEY);
  return { linyu: validTime(data?.linyu), susa: validTime(data?.susa) };
}

export function recordBest(storage: StorageLike | null | undefined, hero: HeroId, elapsed: number): boolean {
  const time = validTime(Math.round(elapsed * 1000) / 1000);
  if (time === null) return false;
  const best = loadBest(storage);
  const previous = best[hero];
  if (previous !== null && previous <= time) return false;
  best[hero] = time;
  return write(storage, BEST_KEY, best);
}
