export type TeamId = 'blue' | 'red';

export type CharacterId = 'vanguard' | 'recon' | 'support';

export type WeaponId = 'assault_rifle' | 'smg' | 'dmr';

export type GadgetId = 'smoke_grenade' | 'recon_beacon' | 'deploy_cover';

export type AnimState =
  | 'idle'
  | 'move'
  | 'aim'
  | 'fire'
  | 'reload'
  | 'mortar_cast'
  | 'hit'
  | 'dead';

export type CoverKind = 'high_wall' | 'half_cover' | 'deployable';

export type MapId = 'freight_yard' | 'oil_depot';

export interface Vec2 {
  x: number;
  z: number;
}

export interface CoverBox {
  id: string;
  kind: CoverKind;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  height: number;
  blocksMove: boolean;
  blocksBullets: boolean;
  blocksSight: boolean;
  destructible: boolean;
  maxHp: number;
  hp: number;
}

export interface PlayerInputIntent {
  seq: number;
  /** Client delta time hint (clamped server-side in Stage 2/4) */
  dt?: number;
  moveX: number;
  moveZ: number;
  aimYaw: number;
  /** World-space aim target (used for mortar / gadget / spotter placement) */
  aimTargetX: number;
  aimTargetZ: number;
  firing: boolean;
  reload: boolean;
  /** support: 部署或操作迫击炮发射；recon: 激光报点；vanguard: 投掷烟雾 */
  mortarFire: boolean;
  /** 收起/转移已部署迫击炮阵地 */
  mortarPack?: boolean;
  gadgetFire: boolean;
  roll: boolean;
  /** Optional loadout switch (allowed in spawn/sandbox) */
  switchWeapon?: WeaponId;
  switchCharacter?: CharacterId;
}

export interface PlayerState {
  id: string;
  name: string;
  team: TeamId;
  characterId: CharacterId;
  weaponId: WeaponId;
  gadgetId: GadgetId;
  isBot: boolean;
  x: number;
  z: number;
  vx: number;
  vz: number;
  aimYaw: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnsLeft: number;
  eliminated: boolean;
  respawnTimer: number;
  spawnProtectTimer: number;
  ammo: number;
  maxAmmo: number;
  reloading: boolean;
  reloadTimer: number;
  fireCooldown: number;
  mortarCooldown: number;
  mortarCastTimer: number;
  gadgetCooldown: number;
  rollCooldown: number;
  rollTimer: number;
  rollDirX: number;
  rollDirZ: number;
  hitFlashTimer: number;
  exposedTimer: number;
  animState: AnimState;
  lastProcessedSeq: number;
  kills: number;
  deaths: number;
  damageDealt: number;
  shotsFired: number;
  shotsHit: number;
  captureSec: number;
  /** Spread accumulator or shot sequence for deterministic spread */
  shotCount: number;
}

export interface MortarEmplacementState {
  id: number;
  ownerId: string;
  team: TeamId;
  x: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  fireCooldown: number;
  setupTimer: number;
}

export interface SpotterMarkState {
  id: number;
  ownerId: string;
  ownerName: string;
  team: TeamId;
  x: number;
  z: number;
  remainingTime: number;
  duration: number;
  lockedEnemyId: string | null;
}

export interface MortarShellState {
  id: number;
  ownerId: string;
  team: TeamId;
  startX: number;
  startZ: number;
  targetX: number;
  targetZ: number;
  launchTime: number;
  flightDuration: number;
  radius: number;
  damage: number;
  peakHeight: number;
}

export interface SmokeCloudState {
  id: number;
  ownerId: string;
  team: TeamId;
  x: number;
  z: number;
  radius: number;
  remainingTime: number;
  duration: number;
}

export interface ReconBeaconState {
  id: number;
  ownerId: string;
  team: TeamId;
  x: number;
  z: number;
  radius: number;
  remainingTime: number;
  duration: number;
}

export interface CapturePointState {
  x: number;
  z: number;
  radius: number;
  blueProgress: number;
  redProgress: number;
  controllingTeam: TeamId | null;
  contested: boolean;
  occupantsBlue: number;
  occupantsRed: number;
}

export type WorldSimEvent =
  | {
      type: 'bullet_fired';
      playerId: string;
      team: TeamId;
      weaponId: WeaponId;
      startX: number;
      startZ: number;
      endX: number;
      endZ: number;
      hitEntityId: string | null;
      hitCoverId: string | null;
      tracerSpeed: number;
      /** 子 Tick 精确发射偏移（秒，0 ~ FIXED_DT），消除 20Hz 下高射速卡顿感 */
      subTickDelaySec?: number;
    }
  | {
      type: 'player_hit';
      targetId: string;
      attackerId: string;
      damage: number;
      x: number;
      z: number;
      sourceX?: number;
      sourceZ?: number;
      dirX?: number;
      dirZ?: number;
      source?: 'bullet' | 'mortar';
    }
  | {
      type: 'player_killed';
      targetId: string;
      attackerId: string;
      x: number;
      z: number;
      weaponId?: WeaponId;
      source?: 'bullet' | 'mortar';
    }
  | {
      type: 'player_respawned';
      playerId: string;
      x: number;
      z: number;
    }
  | {
      type: 'reload_started';
      playerId: string;
      weaponId: WeaponId;
    }
  | {
      type: 'reload_finished';
      playerId: string;
      weaponId: WeaponId;
    }
  | {
      type: 'mortar_deployed';
      emplacement: MortarEmplacementState;
    }
  | {
      type: 'mortar_packed';
      emplacementId: number;
      ownerId: string;
    }
  | {
      type: 'mortar_destroyed';
      emplacementId: number;
      x: number;
      z: number;
    }
  | {
      type: 'mortar_launched';
      shell: MortarShellState;
    }
  | {
      type: 'mortar_exploded';
      shellId: number;
      x: number;
      z: number;
      radius: number;
      ownerId: string;
    }
  | {
      type: 'spotter_marked';
      mark: SpotterMarkState;
    }
  | {
      type: 'smoke_deployed';
      smoke: SmokeCloudState;
    }
  | {
      type: 'beacon_deployed';
      beacon: ReconBeaconState;
    }
  | {
      type: 'cover_deployed';
      cover: CoverBox;
    }
  | {
      type: 'cover_destroyed';
      coverId: string;
      x: number;
      z: number;
    }
  | {
      type: 'roll_started';
      playerId: string;
      x: number;
      z: number;
    };

export interface WorldState {
  mapId?: MapId;
  tick: number;
  simTime: number;
  matchTimeRemaining: number;
  matchEnded: boolean;
  winner: TeamId | 'draw' | null;
  winReason: 'capture' | 'elimination' | 'timeout' | null;
  capturePoint: CapturePointState;
  players: PlayerState[];
  covers: CoverBox[];
  mortarEmplacements: MortarEmplacementState[];
  spotterMarks: SpotterMarkState[];
  mortars: MortarShellState[];
  smokes: SmokeCloudState[];
  beacons: ReconBeaconState[];
  events: WorldSimEvent[];
  nextEntityId: number;
}
