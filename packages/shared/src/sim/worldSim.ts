import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  CAPTURE_POINT_CONFIG,
  TEAM_SPAWNS,
  createArenaCovers,
} from '../config/arenaMap.js';
import {
  CAPTURE_RATE_PER_SEC,
  CHARACTER_SPECS,
  FIXED_DT,
  MATCH_DURATION_SEC,
  MAX_RESPAWNS,
  PLAYER_MOVE_SPEED,
  PLAYER_RADIUS,
  ROLL_COOLDOWN,
  ROLL_DURATION,
  ROLL_SPEED,
  SPAWN_PROTECT_DURATION,
  WEAPON_SPECS,
} from '../config/gameConfig.js';
import { clamp, dirToYaw, resolveCircleArena, resolveCircleSweptArena } from '../math/geom2d.js';
import type {
  AnimState,
  CharacterId,
  CoverBox,
  MapId,
  PlayerInputIntent,
  PlayerState,
  TeamId,
  Vec2,
  WeaponId,
  WorldState,
} from './types.js';
import {
  startReload,
  stepMortarsAndGadgets,
  tryDeployGadget,
  tryFireWeapon,
  tryPackMortar,
  tryPrimaryTacticalSkill,
} from './weaponSim.js';

export interface PlayerInitConfig {
  id: string;
  name: string;
  team: TeamId;
  characterId: CharacterId;
  weaponId?: WeaponId;
  isBot?: boolean;
  spawnIndex?: number;
  x?: number;
  z?: number;
}

const _posOut: Vec2 = { x: 0, z: 0 };

export function createPlayerState(cfg: PlayerInitConfig): PlayerState {
  const charSpec = CHARACTER_SPECS[cfg.characterId];
  const weaponId = cfg.weaponId ?? charSpec.defaultWeapon;
  const weaponSpec = WEAPON_SPECS[weaponId];
  const spawns = TEAM_SPAWNS[cfg.team];
  const spawn = spawns[(cfg.spawnIndex ?? 0) % spawns.length]!;
  const x = cfg.x ?? spawn.x;
  const z = cfg.z ?? spawn.z;

  return {
    id: cfg.id,
    name: cfg.name,
    team: cfg.team,
    characterId: cfg.characterId,
    weaponId,
    gadgetId: charSpec.defaultGadget,
    isBot: cfg.isBot ?? false,
    x,
    z,
    vx: 0,
    vz: 0,
    aimYaw: cfg.team === 'blue' ? Math.PI * 0.5 : -Math.PI * 0.5,
    hp: charSpec.maxHp,
    maxHp: charSpec.maxHp,
    alive: true,
    respawnsLeft: MAX_RESPAWNS,
    eliminated: false,
    respawnTimer: 0,
    spawnProtectTimer: 0,
    ammo: weaponSpec.magSize,
    maxAmmo: weaponSpec.magSize,
    reloading: false,
    reloadTimer: 0,
    fireCooldown: 0,
    mortarCooldown: 0,
    mortarCastTimer: 0,
    gadgetCooldown: 0,
    rollCooldown: 0,
    rollTimer: 0,
    rollDirX: 0,
    rollDirZ: 1,
    hitFlashTimer: 0,
    exposedTimer: 0,
    animState: 'idle',
    lastProcessedSeq: 0,
    kills: 0,
    deaths: 0,
    damageDealt: 0,
    shotsFired: 0,
    shotsHit: 0,
    captureSec: 0,
    shotCount: 0,
  };
}

export function createWorld(
  players: PlayerInitConfig[],
  mapId: MapId = 'freight_yard'
): WorldState {
  return {
    mapId,
    tick: 0,
    simTime: 0,
    matchTimeRemaining: MATCH_DURATION_SEC,
    matchEnded: false,
    winner: null,
    winReason: null,
    capturePoint: {
      x: CAPTURE_POINT_CONFIG.x,
      z: CAPTURE_POINT_CONFIG.z,
      radius: CAPTURE_POINT_CONFIG.radius,
      blueProgress: 0,
      redProgress: 0,
      controllingTeam: null,
      contested: false,
      occupantsBlue: 0,
      occupantsRed: 0,
    },
    players: players.map((p, idx) =>
      createPlayerState({ ...p, spawnIndex: p.spawnIndex ?? idx })
    ),
    covers: createArenaCovers(mapId),
    mortarEmplacements: [],
    spotterMarks: [],
    mortars: [],
    smokes: [],
    beacons: [],
    events: [],
    nextEntityId: 1,
  };
}

export function applyLoadoutSwitch(
  world: WorldState,
  player: PlayerState,
  intent: PlayerInputIntent
): void {
  if (intent.switchCharacter && intent.switchCharacter !== player.characterId) {
    // 若切离火力支援手，自动回收其已部署迫击炮阵地
    if (player.characterId === 'support') {
      for (let i = world.mortarEmplacements.length - 1; i >= 0; i--) {
        if (world.mortarEmplacements[i]!.ownerId === player.id) {
          world.mortarEmplacements.splice(i, 1);
        }
      }
    }
    const spec = CHARACTER_SPECS[intent.switchCharacter];
    player.characterId = intent.switchCharacter;
    player.gadgetId = spec.defaultGadget;
    const hpRatio = player.maxHp > 0 ? player.hp / player.maxHp : 1;
    player.maxHp = spec.maxHp;
    player.hp = Math.max(1, Math.round(spec.maxHp * hpRatio));
  }
  if (intent.switchWeapon && intent.switchWeapon !== player.weaponId) {
    const wSpec = WEAPON_SPECS[intent.switchWeapon];
    player.weaponId = intent.switchWeapon;
    player.maxAmmo = wSpec.magSize;
    player.ammo = wSpec.magSize;
    player.reloading = false;
    player.reloadTimer = 0;
    player.fireCooldown = 0;
  }
}

function resolveAnimState(
  player: PlayerState,
  isMoving: boolean,
  firedThisTick: boolean
): AnimState {
  if (!player.alive) return 'dead';
  if (player.mortarCastTimer > 0) return 'mortar_cast';
  if (player.hitFlashTimer > 0) return 'hit';
  if (firedThisTick || player.fireCooldown > 0) return 'fire';
  if (player.reloading) return 'reload';
  if (isMoving || player.rollTimer > 0) return 'move';
  return 'aim';
}

function stepCapturePoint(world: WorldState, dt: number): void {
  const cp = world.capturePoint;
  let blueIn = 0;
  let redIn = 0;
  const rSq = cp.radius * cp.radius;

  for (let i = 0; i < world.players.length; i++) {
    const p = world.players[i]!;
    if (!p.alive) continue;
    const dx = p.x - cp.x;
    const dz = p.z - cp.z;
    if (dx * dx + dz * dz <= rSq) {
      if (p.team === 'blue') blueIn += 1;
      else redIn += 1;
    }
  }

  cp.occupantsBlue = blueIn;
  cp.occupantsRed = redIn;
  cp.contested = blueIn > 0 && redIn > 0;

  if (cp.contested) {
    return;
  }

  if (blueIn > 0 || redIn > 0) {
    for (let i = 0; i < world.players.length; i++) {
      const p = world.players[i]!;
      if (!p.alive) continue;
      const dx = p.x - cp.x;
      const dz = p.z - cp.z;
      if (dx * dx + dz * dz <= rSq) {
        p.captureSec += dt;
      }
    }
  }

  if (blueIn > 0) {
    cp.controllingTeam = 'blue';
    const mult = blueIn >= 2 ? 1.35 : 1.0;
    cp.blueProgress = Math.min(100, cp.blueProgress + CAPTURE_RATE_PER_SEC * mult * dt);
  } else if (redIn > 0) {
    cp.controllingTeam = 'red';
    const mult = redIn >= 2 ? 1.35 : 1.0;
    cp.redProgress = Math.min(100, cp.redProgress + CAPTURE_RATE_PER_SEC * mult * dt);
  }
}

function evaluateMatchVictory(world: WorldState): void {
  if (world.matchEnded) return;

  // 1. 据点 100% 占领胜出
  if (world.capturePoint.blueProgress >= 100) {
    world.matchEnded = true;
    world.winner = 'blue';
    world.winReason = 'capture';
    return;
  }
  if (world.capturePoint.redProgress >= 100) {
    world.matchEnded = true;
    world.winner = 'red';
    world.winReason = 'capture';
    return;
  }

  // 2. 一方全体淘汰且剩余复活次数为 0（仅当该阵营至少有 1 名玩家时判负，支持阶段1单人训练场）
  let blueCount = 0;
  let blueCanFight = false;
  let redCount = 0;
  let redCanFight = false;

  for (const p of world.players) {
    if (p.team === 'blue') {
      blueCount++;
      if (!p.eliminated) blueCanFight = true;
    } else {
      redCount++;
      if (!p.eliminated) redCanFight = true;
    }
  }

  if (blueCount > 0 && redCount > 0) {
    if (!blueCanFight && !redCanFight) {
      world.matchEnded = true;
      world.winner = 'draw';
      world.winReason = 'elimination';
      return;
    }
    if (!redCanFight) {
      world.matchEnded = true;
      world.winner = 'blue';
      world.winReason = 'elimination';
      return;
    }
    if (!blueCanFight) {
      world.matchEnded = true;
      world.winner = 'red';
      world.winReason = 'elimination';
      return;
    }
  }

  // 3. 倒计时耗尽（若据点未处于争夺僵持，则按占领进度高者获胜；僵持则进入加时直到不再僵持）
  if (world.matchTimeRemaining <= 0 && !world.capturePoint.contested) {
    world.matchEnded = true;
    world.winReason = 'timeout';
    if (world.capturePoint.blueProgress > world.capturePoint.redProgress) {
      world.winner = 'blue';
    } else if (world.capturePoint.redProgress > world.capturePoint.blueProgress) {
      world.winner = 'red';
    } else {
      world.winner = 'draw';
    }
  }
}

export function isPlayerSpottedByTeamBeacons(
  world: WorldState,
  target: PlayerState,
  viewerTeam: TeamId
): boolean {
  if (!target.alive || target.team === viewerTeam) return false;
  for (let i = 0; i < world.beacons.length; i++) {
    const b = world.beacons[i]!;
    if (b.team !== viewerTeam) continue;
    const dx = target.x - b.x;
    const dz = target.z - b.z;
    if (dx * dx + dz * dz <= b.radius * b.radius) {
      return true;
    }
  }
  return false;
}

/**
 * 客户端预测与服务端权威共用的单玩家移动、翻滚、碰撞推离及计时器步进函数。
 * 严格保证双端运动学物理 100% 同源，用于客户端本地预测与状态和解重放。
 */
export function stepPlayerMotionAndTimers(
  player: PlayerState,
  covers: readonly CoverBox[],
  intent: PlayerInputIntent | undefined,
  dt: number
): boolean {
  if (!player.alive) return false;

  if (player.spawnProtectTimer > 0) player.spawnProtectTimer = Math.max(0, player.spawnProtectTimer - dt);
  if (player.fireCooldown > 0) {
    player.fireCooldown -= dt;
  }
  // 只有持续开火时才保留负余数用于 sub-tick 射速补偿，停火或换弹时归零避免白嫖预存冷却
  if (!intent?.firing || player.reloading || player.mortarCastTimer > 0 || player.rollTimer > 0) {
    if (player.fireCooldown < 0) player.fireCooldown = 0;
  } else if (player.fireCooldown < -dt) {
    player.fireCooldown = -dt;
  }
  if (player.mortarCooldown > 0) player.mortarCooldown = Math.max(0, player.mortarCooldown - dt);
  if (player.mortarCastTimer > 0) player.mortarCastTimer = Math.max(0, player.mortarCastTimer - dt);
  if (player.gadgetCooldown > 0) player.gadgetCooldown = Math.max(0, player.gadgetCooldown - dt);
  if (player.rollCooldown > 0) player.rollCooldown = Math.max(0, player.rollCooldown - dt);
  if (player.hitFlashTimer > 0) player.hitFlashTimer = Math.max(0, player.hitFlashTimer - dt);
  if (player.exposedTimer > 0) player.exposedTimer = Math.max(0, player.exposedTimer - dt);

  let isMoving = false;
  if (intent) {
    if (player.mortarCastTimer <= 0 && Number.isFinite(intent.aimYaw)) {
      player.aimYaw = intent.aimYaw;
    }

    let mx = Number.isFinite(intent.moveX) ? intent.moveX : 0;
    let mz = Number.isFinite(intent.moveZ) ? intent.moveZ : 0;
    const mLen = Math.hypot(mx, mz);
    if (mLen > 1) {
      mx /= mLen;
      mz /= mLen;
    }

    if (intent.roll && player.rollCooldown <= 0 && player.rollTimer <= 0 && player.mortarCastTimer <= 0) {
      let rx = mx;
      let rz = mz;
      if (Math.hypot(rx, rz) < 0.1) {
        rx = Math.sin(player.aimYaw);
        rz = Math.cos(player.aimYaw);
      } else {
        const rl = Math.hypot(rx, rz);
        rx /= rl;
        rz /= rl;
      }
      player.rollDirX = rx;
      player.rollDirZ = rz;
      player.rollTimer = ROLL_DURATION;
      player.rollCooldown = ROLL_COOLDOWN;
      player.aimYaw = dirToYaw(rx, rz);
    }

    if (player.rollTimer > 0) {
      player.rollTimer = Math.max(0, player.rollTimer - dt);
      player.vx = player.rollDirX * ROLL_SPEED;
      player.vz = player.rollDirZ * ROLL_SPEED;
      isMoving = true;
    } else if (player.mortarCastTimer > 0) {
      player.vx = 0;
      player.vz = 0;
    } else if (mLen > 0.02) {
      const wSpec = WEAPON_SPECS[player.weaponId];
      const speed = PLAYER_MOVE_SPEED * wSpec.moveSpeedMult;
      player.vx = mx * speed;
      player.vz = mz * speed;
      isMoving = true;
    } else {
      player.vx = 0;
      player.vz = 0;
    }

    const nextX = player.x + player.vx * dt;
    const nextZ = player.z + player.vz * dt;
    resolveCircleSweptArena(
      player.x,
      player.z,
      nextX,
      nextZ,
      PLAYER_RADIUS,
      covers,
      ARENA_HALF_WIDTH,
      ARENA_HALF_DEPTH,
      _posOut
    );
    player.x = _posOut.x;
    player.z = _posOut.z;
  } else {
    player.vx = 0;
    player.vz = 0;
    resolveCircleArena(
      player.x,
      player.z,
      PLAYER_RADIUS,
      covers,
      ARENA_HALF_WIDTH,
      ARENA_HALF_DEPTH,
      _posOut
    );
    player.x = _posOut.x;
    player.z = _posOut.z;
  }

  return isMoving;
}

/**
 * 固定步长权威仿真步进（客户端预测与服务端权威必须调用同一函数）
 */
export function stepWorld(
  world: WorldState,
  intentsByPlayerId: ReadonlyMap<string, PlayerInputIntent>,
  dt = FIXED_DT
): void {
  world.events.length = 0;
  if (world.matchEnded) return;

  world.tick += 1;
  world.simTime += dt;
  world.matchTimeRemaining = Math.max(0, world.matchTimeRemaining - dt);

  for (let i = 0; i < world.players.length; i++) {
    const p = world.players[i]!;
    const intent = intentsByPlayerId.get(p.id);
    if (intent && intent.seq > p.lastProcessedSeq) {
      p.lastProcessedSeq = intent.seq;
    }

    // 处理复活读秒
    if (!p.alive) {
      if (!p.eliminated) {
        p.respawnTimer -= dt;
        if (p.respawnTimer <= 0) {
          const teamSpawns = TEAM_SPAWNS[p.team];
          const spawn = teamSpawns[i % teamSpawns.length]!;
          p.alive = true;
          p.hp = p.maxHp;
          p.ammo = p.maxAmmo;
          p.reloading = false;
          p.reloadTimer = 0;
          p.spawnProtectTimer = SPAWN_PROTECT_DURATION;
          p.x = spawn.x;
          p.z = spawn.z;
          p.vx = 0;
          p.vz = 0;
          p.animState = 'idle';
          world.events.push({
            type: 'player_respawned',
            playerId: p.id,
            x: p.x,
            z: p.z,
          });
        }
      }
      continue;
    }

    if (intent) {
      applyLoadoutSwitch(world, p, intent);
    }

    const prevRollTimer = p.rollTimer;
    const isMoving = stepPlayerMotionAndTimers(p, world.covers, intent, dt);
    if (prevRollTimer <= 0 && p.rollTimer > 0) {
      world.events.push({ type: 'roll_started', playerId: p.id, x: p.x, z: p.z });
    }

    // 换弹推进
    if (p.reloading) {
      p.reloadTimer -= dt;
      if (p.reloadTimer <= 0) {
        p.reloading = false;
        p.reloadTimer = 0;
        p.ammo = WEAPON_SPECS[p.weaponId].magSize;
        world.events.push({
          type: 'reload_finished',
          playerId: p.id,
          weaponId: p.weaponId,
        });
      }
    }

    let firedThisTick = false;

    if (intent) {
      if (intent.reload) {
        startReload(world, p);
      }
      if (intent.mortarPack) {
        tryPackMortar(world, p);
      }
      if (intent.mortarFire) {
        tryPrimaryTacticalSkill(world, p, intent);
      }
      if (intent.gadgetFire) {
        tryDeployGadget(world, p, intent);
      }
      if (intent.firing) {
        firedThisTick = tryFireWeapon(world, p, isMoving, dt);
      }
    }

    p.animState = resolveAnimState(p, isMoving, firedThisTick);
  }

  stepMortarsAndGadgets(world, dt);
  stepCapturePoint(world, dt);
  evaluateMatchVictory(world);
}

/**
 * 克隆部分或完整世界快照（供本地测试或阶段2客户端预测缓冲）
 */
export function clonePlayerState(p: PlayerState): PlayerState {
  return { ...p };
}

export function addPlayerToWorld(world: WorldState, cfg: PlayerInitConfig): PlayerState {
  const existing = world.players.find((p) => p.id === cfg.id);
  if (existing) return existing;
  const teamCount = world.players.filter((p) => p.team === cfg.team).length;
  const player = createPlayerState({
    ...cfg,
    spawnIndex: cfg.spawnIndex ?? teamCount,
  });
  world.players.push(player);
  return player;
}

export function clampAimYaw(dx: number, dz: number, fallbackYaw: number): number {
  if (dx * dx + dz * dz < 1e-6) return fallbackYaw;
  return dirToYaw(dx, dz);
}

export function clampCoord(v: number, limit: number): number {
  return clamp(v, -limit, limit);
}
