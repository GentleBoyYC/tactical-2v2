import type { CharacterId, MapId, WeaponId } from '@tactical/shared';
import type { HudModePreference } from './InputManager.js';
import type { PlatformAdapter } from './PlatformAdapter.js';

export interface GameSettings {
  playerName: string;
  characterId: CharacterId;
  weaponId: WeaponId;
  mapId: MapId;
  masterVolume: number;
  muted: boolean;
  hudMode: HudModePreference;
  shadowsEnabled: boolean;
  screenShakeEnabled: boolean;
  renderScale: 'low' | 'high';
  showMinimap: boolean;
  showDamageNumbers: boolean;
  bloodMistEnabled: boolean;
  colorblindMode: boolean;
  crosshairStyle: 'dynamic' | 'static';
}

const STORAGE_SETTINGS_KEY = 'tactical2v2_settings_v1';

export const DEFAULT_GAME_SETTINGS: GameSettings = {
  playerName: '特战队员',
  characterId: 'support',
  weaponId: 'dmr',
  mapId: 'freight_yard',
  masterVolume: 0.85,
  muted: false,
  hudMode: 'auto',
  shadowsEnabled: true,
  screenShakeEnabled: true,
  renderScale: 'high',
  showMinimap: true,
  showDamageNumbers: true,
  bloodMistEnabled: true,
  colorblindMode: false,
  crosshairStyle: 'dynamic',
};

export function loadGameSettings(platform: PlatformAdapter): GameSettings {
  const raw = platform.getStorageItem(STORAGE_SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_GAME_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return {
      playerName:
        typeof parsed.playerName === 'string' && parsed.playerName.trim()
          ? parsed.playerName.trim().slice(0, 16)
          : DEFAULT_GAME_SETTINGS.playerName,
      characterId:
        parsed.characterId === 'vanguard' ||
        parsed.characterId === 'recon' ||
        parsed.characterId === 'support'
          ? parsed.characterId
          : DEFAULT_GAME_SETTINGS.characterId,
      weaponId:
        parsed.weaponId === 'assault_rifle' ||
        parsed.weaponId === 'smg' ||
        parsed.weaponId === 'dmr'
          ? parsed.weaponId
          : DEFAULT_GAME_SETTINGS.weaponId,
      mapId:
        parsed.mapId === 'freight_yard' || parsed.mapId === 'oil_depot'
          ? parsed.mapId
          : DEFAULT_GAME_SETTINGS.mapId,
      masterVolume:
        typeof parsed.masterVolume === 'number' && Number.isFinite(parsed.masterVolume)
          ? Math.max(0, Math.min(1, parsed.masterVolume))
          : DEFAULT_GAME_SETTINGS.masterVolume,
      muted: typeof parsed.muted === 'boolean' ? parsed.muted : DEFAULT_GAME_SETTINGS.muted,
      hudMode:
        parsed.hudMode === 'auto' || parsed.hudMode === 'pc' || parsed.hudMode === 'touch'
          ? parsed.hudMode
          : DEFAULT_GAME_SETTINGS.hudMode,
      shadowsEnabled:
        typeof parsed.shadowsEnabled === 'boolean'
          ? parsed.shadowsEnabled
          : DEFAULT_GAME_SETTINGS.shadowsEnabled,
      screenShakeEnabled:
        typeof parsed.screenShakeEnabled === 'boolean'
          ? parsed.screenShakeEnabled
          : DEFAULT_GAME_SETTINGS.screenShakeEnabled,
      renderScale:
        parsed.renderScale === 'low' || parsed.renderScale === 'high'
          ? parsed.renderScale
          : DEFAULT_GAME_SETTINGS.renderScale,
      showMinimap:
        typeof parsed.showMinimap === 'boolean'
          ? parsed.showMinimap
          : DEFAULT_GAME_SETTINGS.showMinimap,
      showDamageNumbers:
        typeof parsed.showDamageNumbers === 'boolean'
          ? parsed.showDamageNumbers
          : DEFAULT_GAME_SETTINGS.showDamageNumbers,
      bloodMistEnabled:
        typeof parsed.bloodMistEnabled === 'boolean'
          ? parsed.bloodMistEnabled
          : DEFAULT_GAME_SETTINGS.bloodMistEnabled,
      colorblindMode:
        typeof parsed.colorblindMode === 'boolean'
          ? parsed.colorblindMode
          : DEFAULT_GAME_SETTINGS.colorblindMode,
      crosshairStyle:
        parsed.crosshairStyle === 'static' || parsed.crosshairStyle === 'dynamic'
          ? parsed.crosshairStyle
          : DEFAULT_GAME_SETTINGS.crosshairStyle,
    };
  } catch {
    return { ...DEFAULT_GAME_SETTINGS };
  }
}

export function saveGameSettings(platform: PlatformAdapter, settings: GameSettings): void {
  platform.setStorageItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
}
