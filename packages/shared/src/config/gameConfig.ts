import type { CharacterId, GadgetId, WeaponId } from '../sim/types.js';

export const TICK_RATE = 20;
export const FIXED_DT = 1 / TICK_RATE;

export const PLAYER_RADIUS = 0.55;
export const PLAYER_MOVE_SPEED = 6.3;

export const ROLL_SPEED = 14.5;
export const ROLL_DURATION = 0.24;
export const ROLL_COOLDOWN = 3.8;

export const MAX_RESPAWNS = 5; // 每人5次复活机会（共6条命）
export const RESPAWN_DELAY = 4.0;
export const SPAWN_PROTECT_DURATION = 2.0;

export const MATCH_DURATION_SEC = 240;
export const CAPTURE_RATE_PER_SEC = 9.0; // 单人占点每秒推进 9%，双人同占加成 1.35x

export const FIRE_EXPOSURE_DURATION = 0.6;
export const LAST_KNOWN_GHOST_DURATION = 1.5;

export interface FairCameraConfig {
  /** Minimum core world radius visible on both 16:9, 20:9 and portrait screens */
  coreVisibleRadius: number;
  /** Reference half-depth visible radius at 16:9 */
  refVisibleDepthRadius: number;
  /** Logical vision horizon radius used for tactical fairness */
  visionHorizonRadius: number;
  /** Camera pitch angle in degrees (45°~60° top-down oblique) */
  cameraPitchDeg: number;
  /** Base vertical FOV at reference 16:9 aspect */
  refFovYDeg: number;
}

export const FAIR_CAMERA_CONFIG: FairCameraConfig = {
  coreVisibleRadius: 11.8,
  refVisibleDepthRadius: 13.5,
  visionHorizonRadius: 17.5,
  cameraPitchDeg: 54,
  refFovYDeg: 44,
};

export interface WeaponSpec {
  id: WeaponId;
  displayName: string;
  roleLabel: string;
  damage: number;
  fireInterval: number;
  magSize: number;
  reloadTime: number;
  range: number;
  baseSpreadRad: number;
  moveSpreadRad: number;
  moveSpeedMult: number;
  tracerSpeed: number;
  muzzleHeight: number;
}

export const WEAPON_SPECS: Record<WeaponId, WeaponSpec> = {
  assault_rifle: {
    id: 'assault_rifle',
    displayName: 'AR-47 突击步枪',
    roleLabel: '中距离稳健压制',
    damage: 21,
    fireInterval: 0.145,
    magSize: 24,
    reloadTime: 1.55,
    range: 24,
    baseSpreadRad: 0.022,
    moveSpreadRad: 0.042,
    moveSpeedMult: 1.0,
    tracerSpeed: 70,
    muzzleHeight: 1.05,
  },
  smg: {
    id: 'smg',
    displayName: 'VX-9 战术冲锋枪',
    roleLabel: '近战抢点突破',
    damage: 14,
    fireInterval: 0.085,
    magSize: 32,
    reloadTime: 1.3,
    range: 17.5,
    baseSpreadRad: 0.042,
    moveSpreadRad: 0.028,
    moveSpeedMult: 1.1,
    tracerSpeed: 64,
    muzzleHeight: 1.0,
  },
  dmr: {
    id: 'dmr',
    displayName: 'SR-7 精确射手步枪',
    roleLabel: '远程掩体架枪',
    damage: 46,
    fireInterval: 0.52,
    magSize: 10,
    reloadTime: 1.9,
    range: 32,
    baseSpreadRad: 0.006,
    moveSpreadRad: 0.08,
    moveSpeedMult: 0.94,
    tracerSpeed: 94,
    muzzleHeight: 1.08,
  },
};

export interface CharacterSpec {
  id: CharacterId;
  displayName: string;
  roleLabel: string;
  maxHp: number;
  defaultWeapon: WeaponId;
  defaultGadget: GadgetId;
}

export const CHARACTER_SPECS: Record<CharacterId, CharacterSpec> = {
  vanguard: {
    id: 'vanguard',
    displayName: '突击先锋',
    roleLabel: '烟雾掩护 / 前线报点',
    maxHp: 120,
    defaultWeapon: 'assault_rifle',
    defaultGadget: 'smoke_grenade',
  },
  recon: {
    id: 'recon',
    displayName: '侦察观察手',
    roleLabel: '激光报点 / 扫描信标',
    maxHp: 110,
    defaultWeapon: 'smg',
    defaultGadget: 'recon_beacon',
  },
  support: {
    id: 'support',
    displayName: '火力支援(迫击炮)',
    roleLabel: '架设迫击炮 / 便携掩体',
    maxHp: 130,
    defaultWeapon: 'dmr',
    defaultGadget: 'deploy_cover',
  },
};

export const MORTAR_CONFIG = {
  minRange: 4.0,
  maxRange: 34.0,
  operateRadius: 3.0,
  emplacementHp: 160,
  emplacementRadius: 0.55,
  setupDuration: 0.7,
  blastRadius: 4.0,
  maxDamage: 95,
  minDamage: 34,
  flightDuration: 1.55,
  peakHeight: 14.5,
  cooldown: 5.5,
  rebuildCooldown: 9.0,
  castDuration: 0.45,
  coverDamageMultiplier: 1.6,
};

export const SPOTTER_CONFIG = {
  maxRange: 30.0,
  duration: 11.0,
  cooldown: 3.5,
  enemyTagRadius: 3.2,
};

export const GADGET_SPECS: Record<
  GadgetId,
  {
    id: GadgetId;
    displayName: string;
    cooldown: number;
    maxRange: number;
    radius: number;
    duration: number;
    coverHp?: number;
  }
> = {
  smoke_grenade: {
    id: 'smoke_grenade',
    displayName: '战术烟雾弹',
    cooldown: 10.5,
    maxRange: 16.0,
    radius: 4.2,
    duration: 7.5,
  },
  recon_beacon: {
    id: 'recon_beacon',
    displayName: '侦察扫描信标',
    cooldown: 11.5,
    maxRange: 15.0,
    radius: 8.5,
    duration: 9.0,
  },
  deploy_cover: {
    id: 'deploy_cover',
    displayName: '便携防弹掩体',
    cooldown: 13.0,
    maxRange: 5.5,
    radius: 1.3,
    duration: 24.0,
    coverHp: 220,
  },
};
