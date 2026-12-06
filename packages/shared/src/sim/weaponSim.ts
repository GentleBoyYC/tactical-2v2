import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
} from '../config/arenaMap.js';
import {
  FIRE_EXPOSURE_DURATION,
  GADGET_SPECS,
  MORTAR_CONFIG,
  PLAYER_RADIUS,
  SPOTTER_CONFIG,
  WEAPON_SPECS,
} from '../config/gameConfig.js';
import {
  clamp,
  createRaycastHit,
  dirToYaw,
  raycastCircle,
  raycastCovers,
  resolveCircleArena,
} from '../math/geom2d.js';
import type {
  CoverBox,
  MortarEmplacementState,
  PlayerInputIntent,
  PlayerState,
  Vec2,
  WeaponId,
  WorldState,
} from './types.js';

const _rayHit = createRaycastHit();
const _deployPos: Vec2 = { x: 0, z: 0 };

function deterministicSpreadOffset(shotCount: number, tick: number): number {
  const seed = ((shotCount * 73856093) ^ (tick * 19349663)) >>> 0;
  const unit = (seed % 10000) / 10000;
  return (unit - 0.5) * 2;
}

export interface DamageSourceContext {
  sourceX: number;
  sourceZ: number;
  dirX: number;
  dirZ: number;
  source: 'bullet' | 'mortar';
  weaponId?: WeaponId;
}

export function applyDamageToPlayer(
  world: WorldState,
  target: PlayerState,
  attackerId: string,
  rawDamage: number,
  ctx?: DamageSourceContext
): void {
  if (!target.alive || target.spawnProtectTimer > 0) return;

  const damage = Math.max(1, Math.round(rawDamage));
  target.hp = Math.max(0, target.hp - damage);
  target.hitFlashTimer = 0.16;

  const attacker = world.players.find((p) => p.id === attackerId);
  if (attacker && attacker.team !== target.team) {
    attacker.damageDealt += damage;
  }

  world.events.push({
    type: 'player_hit',
    targetId: target.id,
    attackerId,
    damage,
    x: target.x,
    z: target.z,
    sourceX: ctx?.sourceX,
    sourceZ: ctx?.sourceZ,
    dirX: ctx?.dirX,
    dirZ: ctx?.dirZ,
    source: ctx?.source,
  });

  if (target.hp <= 0) {
    target.alive = false;
    target.deaths += 1;
    target.reloading = false;
    target.reloadTimer = 0;
    target.mortarCastTimer = 0;
    target.rollTimer = 0;
    target.animState = 'dead';

    if (attacker && attacker.team !== target.team) {
      attacker.kills += 1;
    }

    if (target.respawnsLeft > 0) {
      target.respawnsLeft -= 1;
      target.respawnTimer = 4.0;
      target.eliminated = false;
    } else {
      target.eliminated = true;
      target.respawnTimer = 0;
    }

    world.events.push({
      type: 'player_killed',
      targetId: target.id,
      attackerId,
      x: target.x,
      z: target.z,
      weaponId: ctx?.weaponId,
      source: ctx?.source,
    });
  }
}

export function damageCoverBox(
  world: WorldState,
  coverId: string,
  damage: number
): void {
  const idx = world.covers.findIndex((c) => c.id === coverId);
  if (idx === -1) return;
  const box = world.covers[idx]!;
  if (!box.destructible) return;
  box.hp -= damage;
  if (box.hp <= 0) {
    const cx = (box.minX + box.maxX) * 0.5;
    const cz = (box.minZ + box.maxZ) * 0.5;
    world.covers.splice(idx, 1);
    world.events.push({
      type: 'cover_destroyed',
      coverId: box.id,
      x: cx,
      z: cz,
    });
  }
}

export function damageMortarEmplacement(
  world: WorldState,
  emplacementId: number,
  damage: number
): void {
  const idx = world.mortarEmplacements.findIndex((m) => m.id === emplacementId);
  if (idx === -1) return;
  const emp = world.mortarEmplacements[idx]!;
  emp.hp -= damage;
  if (emp.hp <= 0) {
    world.mortarEmplacements.splice(idx, 1);
    const owner = world.players.find((p) => p.id === emp.ownerId);
    if (owner) {
      owner.mortarCooldown = Math.max(owner.mortarCooldown, MORTAR_CONFIG.rebuildCooldown);
    }
    world.events.push({
      type: 'mortar_destroyed',
      emplacementId: emp.id,
      x: emp.x,
      z: emp.z,
    });
  }
}

export function tryFireWeapon(
  world: WorldState,
  player: PlayerState,
  isMoving: boolean,
  dt = 0.05
): boolean {
  if (!player.alive) return false;
  if (player.reloading || player.mortarCastTimer > 0 || player.rollTimer > 0) {
    return false;
  }
  if (player.fireCooldown > 0) {
    return false;
  }
  if (player.ammo <= 0) {
    startReload(world, player);
    return false;
  }

  const spec = WEAPON_SPECS[player.weaponId];
  let firedAny = false;
  let shotsThisTick = 0;

  // Sub-Tick 余数累计循环：彻底消除 20Hz Tick 与高射速武器（如 SMG 0.085s）的量化丢射速与节奏抖动
  while (
    player.alive &&
    !player.reloading &&
    player.ammo > 0 &&
    player.fireCooldown <= 0 &&
    shotsThisTick < 3
  ) {
    // 若 fireCooldown 在本 Tick 减到 <=0，计算其跨零点的准确子步偏移；若 Tick 开始前已就绪 (<=0 且无余数)，偏移为 0
    const subTickDelaySec =
      player.fireCooldown < 0 ? Math.max(0, Math.min(dt, dt + player.fireCooldown)) : 0;
    player.ammo -= 1;
    player.fireCooldown += spec.fireInterval;
    player.exposedTimer = FIRE_EXPOSURE_DURATION;
    player.shotCount += 1;
    player.shotsFired += 1;
    firedAny = true;
    shotsThisTick += 1;

    const spreadMax = spec.baseSpreadRad + (isMoving ? spec.moveSpreadRad : 0);
    const spread = deterministicSpreadOffset(player.shotCount, world.tick) * spreadMax;
    const shotYaw = player.aimYaw + spread;
    const dx = Math.sin(shotYaw);
    const dz = Math.cos(shotYaw);

    const startX = player.x + dx * 0.55;
    const startZ = player.z + dz * 0.55;

    // 1. 检测掩体阻挡
    raycastCovers(startX, startZ, dx, dz, spec.range, world.covers, 'bullets', _rayHit);
    let bestDist = _rayHit.dist;
    let hitCoverId: string | null = _rayHit.hit ? _rayHit.coverId : null;
    let hitPlayer: PlayerState | null = null;
    let hitMortarEmp: MortarEmplacementState | null = null;

    // 2. 检测敌方存活角色
    for (let i = 0; i < world.players.length; i++) {
      const other = world.players[i]!;
      if (!other.alive || other.team === player.team) continue;
      const t = raycastCircle(startX, startZ, dx, dz, bestDist, other.x, other.z, PLAYER_RADIUS);
      if (t >= 0 && t < bestDist) {
        bestDist = t;
        hitPlayer = other;
        hitCoverId = null;
      }
    }

    // 3. 检测敌方已部署迫击炮阵地
    for (let i = 0; i < world.mortarEmplacements.length; i++) {
      const emp = world.mortarEmplacements[i]!;
      if (emp.team === player.team) continue;
      const t = raycastCircle(
        startX,
        startZ,
        dx,
        dz,
        bestDist,
        emp.x,
        emp.z,
        MORTAR_CONFIG.emplacementRadius
      );
      if (t >= 0 && t < bestDist) {
        bestDist = t;
        hitMortarEmp = emp;
        hitPlayer = null;
        hitCoverId = null;
      }
    }

    const endX = startX + dx * bestDist;
    const endZ = startZ + dz * bestDist;

    world.events.push({
      type: 'bullet_fired',
      playerId: player.id,
      team: player.team,
      weaponId: player.weaponId,
      startX,
      startZ,
      endX,
      endZ,
      hitEntityId: hitPlayer ? hitPlayer.id : null,
      hitCoverId,
      tracerSpeed: spec.tracerSpeed,
      subTickDelaySec,
    });

    if (hitPlayer) {
      player.shotsHit += 1;
      applyDamageToPlayer(world, hitPlayer, player.id, spec.damage, {
        sourceX: player.x,
        sourceZ: player.z,
        dirX: dx,
        dirZ: dz,
        source: 'bullet',
        weaponId: player.weaponId,
      });
    } else if (hitMortarEmp) {
      damageMortarEmplacement(world, hitMortarEmp.id, spec.damage);
    } else if (hitCoverId) {
      damageCoverBox(world, hitCoverId, spec.damage);
    }

    if (player.ammo === 0) {
      startReload(world, player);
      break;
    }
  }

  return firedAny;
}

export function startReload(world: WorldState, player: PlayerState): boolean {
  if (!player.alive || player.reloading) return false;
  const spec = WEAPON_SPECS[player.weaponId];
  if (player.ammo >= spec.magSize) return false;
  player.reloading = true;
  player.reloadTimer = spec.reloadTime;
  world.events.push({
    type: 'reload_started',
    playerId: player.id,
    weaponId: player.weaponId,
  });
  return true;
}

export function clampTargetInRange(
  originX: number,
  originZ: number,
  targetX: number,
  targetZ: number,
  minRange: number,
  maxRange: number,
  out: Vec2
): void {
  const dx = targetX - originX;
  const dz = targetZ - originZ;
  const dist = Math.hypot(dx, dz);
  let clampedX = targetX;
  let clampedZ = targetZ;

  if (dist < 1e-5) {
    clampedX = originX;
    clampedZ = originZ + minRange;
  } else if (dist < minRange) {
    const s = minRange / dist;
    clampedX = originX + dx * s;
    clampedZ = originZ + dz * s;
  } else if (dist > maxRange) {
    const s = maxRange / dist;
    clampedX = originX + dx * s;
    clampedZ = originZ + dz * s;
  }

  out.x = clamp(clampedX, -ARENA_HALF_WIDTH + 0.8, ARENA_HALF_WIDTH - 0.8);
  out.z = clamp(clampedZ, -ARENA_HALF_DEPTH + 0.8, ARENA_HALF_DEPTH - 0.8);
}

export function getPlayerMortarEmplacement(
  world: WorldState,
  playerId: string
): MortarEmplacementState | undefined {
  return world.mortarEmplacements.find((m) => m.ownerId === playerId);
}

/**
 * 收起已部署的迫击炮阵地
 */
export function tryPackMortar(world: WorldState, player: PlayerState): boolean {
  const idx = world.mortarEmplacements.findIndex((m) => m.ownerId === player.id);
  if (idx === -1) return false;
  const emp = world.mortarEmplacements[idx]!;
  world.mortarEmplacements.splice(idx, 1);
  player.mortarCooldown = Math.max(player.mortarCooldown, 2.0);
  world.events.push({
    type: 'mortar_packed',
    emplacementId: emp.id,
    ownerId: player.id,
  });
  return true;
}

/**
 * support 兵种专属迫击炮逻辑：
 * 1) 未部署阵地 -> 在身前架设一台 3D 迫击炮阵地
 * 2) 已部署且炮手在阵地旁 (<= operateRadius) -> 校准炮管朝向并从阵地发射高抛物线炮弹
 * 3) 已部署但炮手已转移至远处 -> 收回旧阵地并在当前位置重新部署
 */
export function tryUseMortarEmplacement(
  world: WorldState,
  player: PlayerState,
  intent: PlayerInputIntent
): boolean {
  if (!player.alive || player.characterId !== 'support') return false;
  if (player.mortarCastTimer > 0 || player.rollTimer > 0) return false;

  const existing = getPlayerMortarEmplacement(world, player.id);
  if (!existing) {
    if (player.mortarCooldown > 0) return false;
    const rawX = player.x + Math.sin(player.aimYaw) * 1.1;
    const rawZ = player.z + Math.cos(player.aimYaw) * 1.1;
    resolveCircleArena(
      rawX,
      rawZ,
      MORTAR_CONFIG.emplacementRadius,
      world.covers,
      ARENA_HALF_WIDTH,
      ARENA_HALF_DEPTH,
      _deployPos
    );

    const emp: MortarEmplacementState = {
      id: world.nextEntityId++,
      ownerId: player.id,
      team: player.team,
      x: _deployPos.x,
      z: _deployPos.z,
      yaw: player.aimYaw,
      hp: MORTAR_CONFIG.emplacementHp,
      maxHp: MORTAR_CONFIG.emplacementHp,
      fireCooldown: 0,
      setupTimer: MORTAR_CONFIG.setupDuration,
    };
    world.mortarEmplacements.push(emp);
    player.mortarCastTimer = 0.35;
    world.events.push({ type: 'mortar_deployed', emplacement: emp });
    return true;
  }

  const distToMortar = Math.hypot(player.x - existing.x, player.z - existing.z);
  if (distToMortar > MORTAR_CONFIG.operateRadius) {
    // 远离旧阵地时快速收起并迁移到当前位置
    tryPackMortar(world, player);
    const rawX = player.x + Math.sin(player.aimYaw) * 1.1;
    const rawZ = player.z + Math.cos(player.aimYaw) * 1.1;
    resolveCircleArena(
      rawX,
      rawZ,
      MORTAR_CONFIG.emplacementRadius,
      world.covers,
      ARENA_HALF_WIDTH,
      ARENA_HALF_DEPTH,
      _deployPos
    );
    const emp: MortarEmplacementState = {
      id: world.nextEntityId++,
      ownerId: player.id,
      team: player.team,
      x: _deployPos.x,
      z: _deployPos.z,
      yaw: player.aimYaw,
      hp: existing.hp,
      maxHp: existing.maxHp,
      fireCooldown: Math.max(existing.fireCooldown, 1.0),
      setupTimer: MORTAR_CONFIG.setupDuration,
    };
    world.mortarEmplacements.push(emp);
    player.mortarCastTimer = 0.35;
    world.events.push({ type: 'mortar_deployed', emplacement: emp });
    return true;
  }

  // 在阵地操作半径内：校准并发射迫击炮弹
  if (existing.setupTimer > 0 || existing.fireCooldown > 0 || player.mortarCooldown > 0) {
    return false;
  }

  clampTargetInRange(
    existing.x,
    existing.z,
    intent.aimTargetX,
    intent.aimTargetZ,
    MORTAR_CONFIG.minRange,
    MORTAR_CONFIG.maxRange,
    _deployPos
  );

  const fireYaw = dirToYaw(_deployPos.x - existing.x, _deployPos.z - existing.z);
  existing.yaw = fireYaw;
  existing.fireCooldown = MORTAR_CONFIG.cooldown;
  player.aimYaw = fireYaw;
  player.mortarCooldown = MORTAR_CONFIG.cooldown;
  player.mortarCastTimer = MORTAR_CONFIG.castDuration;
  player.exposedTimer = Math.max(player.exposedTimer, MORTAR_CONFIG.castDuration);

  const shell = {
    id: world.nextEntityId++,
    ownerId: player.id,
    team: player.team,
    startX: existing.x,
    startZ: existing.z,
    targetX: _deployPos.x,
    targetZ: _deployPos.z,
    launchTime: world.simTime,
    flightDuration: MORTAR_CONFIG.flightDuration,
    radius: MORTAR_CONFIG.blastRadius,
    damage: MORTAR_CONFIG.maxDamage,
    peakHeight: MORTAR_CONFIG.peakHeight,
  };

  world.mortars.push(shell);
  world.events.push({
    type: 'mortar_launched',
    shell,
  });

  return true;
}

/**
 * 观察手报点（recon 的 Q 技能 或 vanguard 的 E 副技能）：
 * 向全队及迫击炮手报告精确坐标点位，若附近存在敌方目标则自动吸附锁定位置
 */
export function tryReportSpotterMark(
  world: WorldState,
  player: PlayerState,
  intent: PlayerInputIntent
): boolean {
  if (!player.alive) return false;
  clampTargetInRange(
    player.x,
    player.z,
    intent.aimTargetX,
    intent.aimTargetZ,
    1.5,
    SPOTTER_CONFIG.maxRange,
    _deployPos
  );

  // 若标点周围 enemyTagRadius 内存在敌方单位，吸附至该敌人所在位置以精确指引迫击炮
  let markX = _deployPos.x;
  let markZ = _deployPos.z;
  let lockedEnemyId: string | null = null;
  let bestDistSq = SPOTTER_CONFIG.enemyTagRadius * SPOTTER_CONFIG.enemyTagRadius;

  for (const enemy of world.players) {
    if (!enemy.alive || enemy.team === player.team) continue;
    const dx = enemy.x - markX;
    const dz = enemy.z - markZ;
    const dSq = dx * dx + dz * dz;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      markX = enemy.x;
      markZ = enemy.z;
      lockedEnemyId = enemy.id;
    }
  }

  // 每位观察手保留最新 1 个活跃报点，避免地图标记堆叠混乱
  for (let i = world.spotterMarks.length - 1; i >= 0; i--) {
    if (world.spotterMarks[i]!.ownerId === player.id) {
      world.spotterMarks.splice(i, 1);
    }
  }

  const mark = {
    id: world.nextEntityId++,
    ownerId: player.id,
    ownerName: player.name,
    team: player.team,
    x: markX,
    z: markZ,
    remainingTime: SPOTTER_CONFIG.duration,
    duration: SPOTTER_CONFIG.duration,
    lockedEnemyId,
  };

  world.spotterMarks.push(mark);
  world.events.push({ type: 'spotter_marked', mark });
  return true;
}

export function tryPrimaryTacticalSkill(
  world: WorldState,
  player: PlayerState,
  intent: PlayerInputIntent
): boolean {
  if (!player.alive) return false;

  if (player.characterId === 'support') {
    return tryUseMortarEmplacement(world, player, intent);
  }

  if (player.characterId === 'recon') {
    if (player.mortarCooldown > 0) return false;
    const ok = tryReportSpotterMark(world, player, intent);
    if (ok) player.mortarCooldown = SPOTTER_CONFIG.cooldown;
    return ok;
  }

  // vanguard: Q 释放战术烟雾弹掩护抢点
  if (player.mortarCooldown > 0) return false;
  const smokeSpec = GADGET_SPECS.smoke_grenade;
  clampTargetInRange(
    player.x,
    player.z,
    intent.aimTargetX,
    intent.aimTargetZ,
    0.8,
    smokeSpec.maxRange,
    _deployPos
  );
  player.mortarCooldown = smokeSpec.cooldown;
  const smoke = {
    id: world.nextEntityId++,
    ownerId: player.id,
    team: player.team,
    x: _deployPos.x,
    z: _deployPos.z,
    radius: smokeSpec.radius,
    remainingTime: smokeSpec.duration,
    duration: smokeSpec.duration,
  };
  world.smokes.push(smoke);
  world.events.push({ type: 'smoke_deployed', smoke });
  return true;
}

export function tryDeployGadget(
  world: WorldState,
  player: PlayerState,
  intent: PlayerInputIntent
): boolean {
  if (!player.alive || player.gadgetCooldown > 0 || player.mortarCastTimer > 0) {
    return false;
  }

  // vanguard 的 E 副技能同样支持快速当观察手报点
  if (player.characterId === 'vanguard') {
    const ok = tryReportSpotterMark(world, player, intent);
    if (ok) player.gadgetCooldown = SPOTTER_CONFIG.cooldown;
    return ok;
  }

  const spec = GADGET_SPECS[player.gadgetId];
  clampTargetInRange(
    player.x,
    player.z,
    intent.aimTargetX,
    intent.aimTargetZ,
    0.8,
    spec.maxRange,
    _deployPos
  );

  player.gadgetCooldown = spec.cooldown;

  if (player.gadgetId === 'smoke_grenade') {
    const smoke = {
      id: world.nextEntityId++,
      ownerId: player.id,
      team: player.team,
      x: _deployPos.x,
      z: _deployPos.z,
      radius: spec.radius,
      remainingTime: spec.duration,
      duration: spec.duration,
    };
    world.smokes.push(smoke);
    world.events.push({ type: 'smoke_deployed', smoke });
    return true;
  }

  if (player.gadgetId === 'recon_beacon') {
    const beacon = {
      id: world.nextEntityId++,
      ownerId: player.id,
      team: player.team,
      x: _deployPos.x,
      z: _deployPos.z,
      radius: spec.radius,
      remainingTime: spec.duration,
      duration: spec.duration,
    };
    world.beacons.push(beacon);
    world.events.push({ type: 'beacon_deployed', beacon });
    return true;
  }

  // deploy_cover: 放置垂直于瞄准方向的便携半高掩体（确保不嵌在墙体/玩家身体内部）
  const yaw = dirToYaw(_deployPos.x - player.x, _deployPos.z - player.z);
  const horizontalAlign = Math.abs(Math.sin(yaw)) < Math.abs(Math.cos(yaw));
  const halfW = horizontalAlign ? 1.3 : 0.35;
  const halfD = horizontalAlign ? 0.35 : 1.3;
  const minClearDist = PLAYER_RADIUS + (horizontalAlign ? halfD : halfW) + 0.18;
  const dpx = _deployPos.x - player.x;
  const dpz = _deployPos.z - player.z;
  const dLen = Math.hypot(dpx, dpz);
  if (dLen < minClearDist) {
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);
    _deployPos.x = player.x + dirX * minClearDist;
    _deployPos.z = player.z + dirZ * minClearDist;
  }
  resolveCircleArena(
    _deployPos.x,
    _deployPos.z,
    0.72,
    world.covers,
    ARENA_HALF_WIDTH,
    ARENA_HALF_DEPTH,
    _deployPos
  );
  const cover: CoverBox = {
    id: `deploy_cover_${world.nextEntityId++}`,
    kind: 'deployable',
    minX: _deployPos.x - halfW,
    minZ: _deployPos.z - halfD,
    maxX: _deployPos.x + halfW,
    maxZ: _deployPos.z + halfD,
    height: 1.15,
    blocksMove: true,
    blocksBullets: true,
    blocksSight: false,
    destructible: true,
    maxHp: spec.coverHp ?? 220,
    hp: spec.coverHp ?? 220,
  };
  world.covers.push(cover);
  world.events.push({ type: 'cover_deployed', cover });
  for (let i = 0; i < world.players.length; i++) {
    const other = world.players[i]!;
    if (!other.alive) continue;
    resolveCircleArena(
      other.x,
      other.z,
      PLAYER_RADIUS,
      world.covers,
      ARENA_HALF_WIDTH,
      ARENA_HALF_DEPTH,
      _deployPos
    );
    other.x = _deployPos.x;
    other.z = _deployPos.z;
  }
  return true;
}

export function stepMortarsAndGadgets(world: WorldState, dt: number): void {
  // 0. 推进已部署迫击炮阵地冷却与架设倒计时
  for (let i = 0; i < world.mortarEmplacements.length; i++) {
    const emp = world.mortarEmplacements[i]!;
    if (emp.setupTimer > 0) emp.setupTimer = Math.max(0, emp.setupTimer - dt);
    if (emp.fireCooldown > 0) emp.fireCooldown = Math.max(0, emp.fireCooldown - dt);
  }

  // 1. 迫击炮飞行与引爆（高抛物线越墙忽略阻挡，按时间引爆）
  for (let i = world.mortars.length - 1; i >= 0; i--) {
    const shell = world.mortars[i]!;
    if (world.simTime - shell.launchTime >= shell.flightDuration) {
      world.mortars.splice(i, 1);
      world.events.push({
        type: 'mortar_exploded',
        shellId: shell.id,
        x: shell.targetX,
        z: shell.targetZ,
        radius: shell.radius,
        ownerId: shell.ownerId,
      });

      for (let p = 0; p < world.players.length; p++) {
        const target = world.players[p]!;
        if (!target.alive || target.team === shell.team) continue;
        const dxB = target.x - shell.targetX;
        const dzB = target.z - shell.targetZ;
        const dist = Math.hypot(dxB, dzB);
        if (dist <= shell.radius + PLAYER_RADIUS) {
          const ratio = 1 - clamp(dist / (shell.radius + PLAYER_RADIUS), 0, 1);
          const dmg =
            MORTAR_CONFIG.minDamage +
            (MORTAR_CONFIG.maxDamage - MORTAR_CONFIG.minDamage) * ratio;
          const inv = dist > 1e-4 ? 1 / dist : 0;
          applyDamageToPlayer(world, target, shell.ownerId, dmg, {
            sourceX: shell.targetX,
            sourceZ: shell.targetZ,
            dirX: inv > 0 ? dxB * inv : 0,
            dirZ: inv > 0 ? dzB * inv : 1,
            source: 'mortar',
          });
        }
      }

      // 迫击炮爆炸也能摧毁敌方迫击炮阵地
      const empIds: number[] = [];
      for (const emp of world.mortarEmplacements) {
        if (emp.team === shell.team) continue;
        const dist = Math.hypot(emp.x - shell.targetX, emp.z - shell.targetZ);
        if (dist <= shell.radius + MORTAR_CONFIG.emplacementRadius) {
          empIds.push(emp.id);
        }
      }
      for (const eid of empIds) {
        damageMortarEmplacement(world, eid, shell.damage);
      }

      const coverIdsToDamage: string[] = [];
      for (let c = 0; c < world.covers.length; c++) {
        const box = world.covers[c]!;
        if (!box.destructible) continue;
        const qx = clamp(shell.targetX, box.minX, box.maxX);
        const qz = clamp(shell.targetZ, box.minZ, box.maxZ);
        const dist = Math.hypot(shell.targetX - qx, shell.targetZ - qz);
        if (dist <= shell.radius) {
          coverIdsToDamage.push(box.id);
        }
      }
      for (const cid of coverIdsToDamage) {
        damageCoverBox(world, cid, shell.damage * MORTAR_CONFIG.coverDamageMultiplier);
      }
    }
  }

  // 2. 观察手报点标记生命周期
  for (let i = world.spotterMarks.length - 1; i >= 0; i--) {
    const m = world.spotterMarks[i]!;
    m.remainingTime -= dt;
    if (m.remainingTime <= 0) {
      world.spotterMarks.splice(i, 1);
    }
  }

  // 3. 烟雾弹生命周期
  for (let i = world.smokes.length - 1; i >= 0; i--) {
    const s = world.smokes[i]!;
    s.remainingTime -= dt;
    if (s.remainingTime <= 0) {
      world.smokes.splice(i, 1);
    }
  }

  // 4. 侦察信标生命周期
  for (let i = world.beacons.length - 1; i >= 0; i--) {
    const b = world.beacons[i]!;
    b.remainingTime -= dt;
    if (b.remainingTime <= 0) {
      world.beacons.splice(i, 1);
    }
  }
}
