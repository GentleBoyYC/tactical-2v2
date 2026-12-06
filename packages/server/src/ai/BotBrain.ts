import {
  CAPTURE_POINT_CONFIG,
  MORTAR_CONFIG,
  WEAPON_SPECS,
  createRaycastHit,
  dirToYaw,
  hasLineOfSight,
  isPlayerSpottedByTeamBeacons,
  raycastCovers,
  type PlayerInputIntent,
  type PlayerState,
  type WorldState,
} from '@tactical/shared';

interface BotMemory {
  seq: number;
  strafeSign: number;
  strafeFlipTimer: number;
  spotCooldown: number;
  smokeCooldown: number;
  intent: PlayerInputIntent;
}

const _hitFwd = createRaycastHit();
const _hitLeft = createRaycastHit();
const _hitRight = createRaycastHit();

/**
 * 零 Three.js 依赖、极低内存开销的服务端战术 AI 大脑（20Hz）：
 * - 自动补位 Bot 与掉线托管玩家共用同一套战术决策
 * - 躲避迫击炮红圈、绕墙寻路、据点攻防、换弹/翻滚
 * - support 架设迫击炮与便携掩体、recon 激光报点与侦察信标、vanguard 烟雾抢点
 */
export class BotBrain {
  private readonly memory = new Map<string, BotMemory>();

  private getMem(playerId: string): BotMemory {
    let mem = this.memory.get(playerId);
    if (!mem) {
      mem = {
        seq: 1,
        strafeSign: Math.random() < 0.5 ? 1 : -1,
        strafeFlipTimer: 1.5 + Math.random() * 1.5,
        spotCooldown: 1.0 + Math.random() * 1.5,
        smokeCooldown: 1.0,
        intent: {
          seq: 1,
          moveX: 0,
          moveZ: 0,
          aimYaw: 0,
          aimTargetX: CAPTURE_POINT_CONFIG.x,
          aimTargetZ: CAPTURE_POINT_CONFIG.z,
          firing: false,
          reload: false,
          mortarFire: false,
          mortarPack: false,
          gadgetFire: false,
          roll: false,
        },
      };
      this.memory.set(playerId, mem);
    }
    return mem;
  }

  forget(playerId: string): void {
    this.memory.delete(playerId);
  }

  decideIntent(world: WorldState, bot: PlayerState, dt: number): PlayerInputIntent {
    const mem = this.getMem(bot.id);
    mem.strafeFlipTimer -= dt;
    if (mem.strafeFlipTimer <= 0) {
      mem.strafeFlipTimer = 1.4 + Math.random() * 1.6;
      mem.strafeSign *= -1;
    }
    if (mem.spotCooldown > 0) mem.spotCooldown -= dt;
    if (mem.smokeCooldown > 0) mem.smokeCooldown -= dt;

    const intent = mem.intent;
    intent.seq = mem.seq++;
    intent.moveX = 0;
    intent.moveZ = 0;
    intent.aimYaw = bot.aimYaw;
    intent.aimTargetX = CAPTURE_POINT_CONFIG.x;
    intent.aimTargetZ = CAPTURE_POINT_CONFIG.z;
    intent.firing = false;
    intent.reload = false;
    intent.mortarFire = false;
    intent.mortarPack = false;
    intent.gadgetFire = false;
    intent.roll = false;

    if (!bot.alive) return intent;

    // 1. 优先检测是否身处敌方迫击炮红圈预警内：紧急翻滚撤离
    for (let i = 0; i < world.mortars.length; i++) {
      const m = world.mortars[i]!;
      if (m.team === bot.team) continue;
      const dx = bot.x - m.targetX;
      const dz = bot.z - m.targetZ;
      const dist = Math.hypot(dx, dz);
      if (dist <= m.radius + 1.1) {
        const fleeLen = Math.max(0.01, dist);
        intent.moveX = dx / fleeLen;
        intent.moveZ = dz / fleeLen;
        intent.aimYaw = dirToYaw(intent.moveX, intent.moveZ);
        if (bot.rollCooldown <= 0) {
          intent.roll = true;
        }
        return intent;
      }
    }

    // 2. 搜寻视野内可见或信标点亮的最近敌人
    let visibleEnemy: PlayerState | null = null;
    let visibleDist = Infinity;
    let knownEnemy: PlayerState | null = null;
    let knownDist = Infinity;

    for (let i = 0; i < world.players.length; i++) {
      const other = world.players[i]!;
      if (!other.alive || other.team === bot.team) continue;
      const d = Math.hypot(other.x - bot.x, other.z - bot.z);
      if (d < knownDist) {
        knownDist = d;
        knownEnemy = other;
      }
      const los = hasLineOfSight(bot.x, bot.z, other.x, other.z, world.covers, world.smokes);
      const beaconSpot = isPlayerSpottedByTeamBeacons(world, other, bot.team);
      if ((los && d <= 24) || beaconSpot) {
        if (los && d < visibleDist) {
          visibleDist = d;
          visibleEnemy = other;
        }
      }
    }

    const weaponSpec = WEAPON_SPECS[bot.weaponId];
    const teamDir = bot.team === 'blue' ? 1 : -1;

    // 3. 按兵种确定战术移动目标与技能配合
    let goalX = CAPTURE_POINT_CONFIG.x;
    let goalZ = CAPTURE_POINT_CONFIG.z;

    if (bot.characterId === 'support') {
      const anchorX = -9.6 * teamDir;
      const anchorZ = bot.team === 'blue' ? -2.2 : 2.2;
      let deployed = null;
      for (let i = 0; i < world.mortarEmplacements.length; i++) {
        const m = world.mortarEmplacements[i]!;
        if (m.ownerId === bot.id) {
          deployed = m;
          break;
        }
      }

      if (!deployed) {
        goalX = anchorX;
        goalZ = anchorZ;
        if (Math.hypot(bot.x - anchorX, bot.z - anchorZ) < 2.2 && bot.mortarCooldown <= 0) {
          intent.mortarFire = true;
          intent.aimYaw = dirToYaw(teamDir, 0);
        }
      } else {
        // 围绕已部署迫击炮掩体附近微调，随时操炮支援
        goalX = deployed.x - 0.8 * teamDir;
        goalZ = deployed.z;
        const distToMortar = Math.hypot(bot.x - deployed.x, bot.z - deployed.z);

        if (bot.gadgetCooldown <= 0 && !visibleEnemy) {
          intent.gadgetFire = true;
          intent.aimTargetX = bot.x + 2.0 * teamDir;
          intent.aimTargetZ = bot.z;
        }

        // 若敌方不在近身距离且迫击炮装填完毕，优先打击己方观察手报点或据点敌人
        let teamMark = null;
        for (let i = 0; i < world.spotterMarks.length; i++) {
          const m = world.spotterMarks[i]!;
          if (m.team === bot.team) {
            teamMark = m;
            break;
          }
        }
        const mortarTarget = teamMark ?? knownEnemy;
        if (
          mortarTarget &&
          distToMortar <= MORTAR_CONFIG.operateRadius &&
          deployed.setupTimer <= 0 &&
          deployed.fireCooldown <= 0 &&
          (!visibleEnemy || visibleDist > 7.5)
        ) {
          const mDist = Math.hypot(mortarTarget.x - deployed.x, mortarTarget.z - deployed.z);
          if (mDist >= MORTAR_CONFIG.minRange && mDist <= MORTAR_CONFIG.maxRange) {
            intent.aimTargetX = mortarTarget.x;
            intent.aimTargetZ = mortarTarget.z;
            intent.mortarFire = true;
          }
        }
      }
    } else if (bot.characterId === 'recon') {
      // 观察手走侧翼高墙边缘侦察并给炮手报点 + 投掷扫描信标
      const vantageX = -4.2 * teamDir;
      const vantageZ = bot.team === 'blue' ? -7.2 : 7.2;
      const cp = world.capturePoint;
      const teamNeedsCap =
        (bot.team === 'blue' && cp.occupantsBlue === 0) ||
        (bot.team === 'red' && cp.occupantsRed === 0);

      goalX = teamNeedsCap && !knownEnemy ? cp.x : vantageX;
      goalZ = teamNeedsCap && !knownEnemy ? cp.z : vantageZ;

      const markTarget = visibleEnemy ?? knownEnemy;
      if (markTarget && bot.mortarCooldown <= 0 && mem.spotCooldown <= 0) {
        intent.aimTargetX = markTarget.x;
        intent.aimTargetZ = markTarget.z;
        intent.mortarFire = true;
        mem.spotCooldown = 4.2;
      } else if (bot.gadgetCooldown <= 0) {
        intent.aimTargetX = cp.x + 2.5 * teamDir;
        intent.aimTargetZ = cp.z;
        intent.gadgetFire = true;
      }
    } else {
      // vanguard 突击先锋：核心抢点 + 烟雾遮蔽 + 前线报点
      const cp = world.capturePoint;
      goalX = cp.x - 1.2 * teamDir;
      goalZ = cp.z;

      if (bot.mortarCooldown <= 0 && mem.smokeCooldown <= 0 && Math.hypot(bot.x - cp.x, bot.z - cp.z) < 11) {
        intent.aimTargetX = cp.x;
        intent.aimTargetZ = cp.z;
        intent.mortarFire = true;
        mem.smokeCooldown = 11;
      } else if (visibleEnemy && bot.gadgetCooldown <= 0) {
        intent.aimTargetX = visibleEnemy.x;
        intent.aimTargetZ = visibleEnemy.z;
        intent.gadgetFire = true;
      }
    }

    // 4. 战斗射击与掩体规避机动
    if (visibleEnemy) {
      intent.aimYaw = dirToYaw(visibleEnemy.x - bot.x, visibleEnemy.z - bot.z);
      intent.aimTargetX = visibleEnemy.x;
      intent.aimTargetZ = visibleEnemy.z;

      if (bot.ammo <= 0 && !bot.reloading) {
        intent.reload = true;
      } else if (!bot.reloading && visibleDist <= weaponSpec.range * 0.95 && !intent.mortarFire) {
        intent.firing = true;
      }

      if (bot.hp < bot.maxHp * 0.42 && bot.rollCooldown <= 0) {
        intent.roll = true;
      }

      // 接战时横向平移走位（保持适度交火距离）
      const toEnemyX = (visibleEnemy.x - bot.x) / Math.max(0.01, visibleDist);
      const toEnemyZ = (visibleEnemy.z - bot.z) / Math.max(0.01, visibleDist);
      const strafeX = -toEnemyZ * mem.strafeSign;
      const strafeZ = toEnemyX * mem.strafeSign;
      const idealRange = bot.weaponId === 'dmr' || bot.characterId === 'support' ? 12 : 6.5;
      const approach = visibleDist > idealRange ? 0.5 : visibleDist < idealRange * 0.65 ? -0.5 : 0;
      intent.moveX = strafeX * 0.8 + toEnemyX * approach;
      intent.moveZ = strafeZ * 0.8 + toEnemyZ * approach;
    } else {
      // 非接战期推进目标点（带简单避障射线绕墙）
      const gx = goalX - bot.x;
      const gz = goalZ - bot.z;
      const gDist = Math.hypot(gx, gz);
      if (gDist > 0.9) {
        const dirX = gx / gDist;
        const dirZ = gz / gDist;
        const baseYaw = dirToYaw(dirX, dirZ);
        intent.aimYaw = baseYaw;

        raycastCovers(bot.x, bot.z, dirX, dirZ, 1.7, world.covers, 'bullets', _hitFwd);
        if (_hitFwd.hit) {
          const leftYaw = baseYaw + 0.85;
          const rightYaw = baseYaw - 0.85;
          raycastCovers(
            bot.x,
            bot.z,
            Math.sin(leftYaw),
            Math.cos(leftYaw),
            2.4,
            world.covers,
            'bullets',
            _hitLeft
          );
          raycastCovers(
            bot.x,
            bot.z,
            Math.sin(rightYaw),
            Math.cos(rightYaw),
            2.4,
            world.covers,
            'bullets',
            _hitRight
          );
          const pickYaw = _hitLeft.dist >= _hitRight.dist ? leftYaw : rightYaw;
          intent.moveX = Math.sin(pickYaw);
          intent.moveZ = Math.cos(pickYaw);
        } else {
          intent.moveX = dirX;
          intent.moveZ = dirZ;
        }
      } else if (bot.ammo < bot.maxAmmo * 0.5 && !bot.reloading) {
        intent.reload = true;
      }
    }

    const mLen = Math.hypot(intent.moveX, intent.moveZ);
    if (mLen > 1) {
      intent.moveX /= mLen;
      intent.moveZ /= mLen;
    }

    return intent;
  }
}
