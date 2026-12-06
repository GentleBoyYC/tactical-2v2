import { hasLineOfSight } from '../math/geom2d.js';
import type { MortarEmplacementState, PlayerState, TeamId, WorldState } from '../sim/types.js';
import { isPlayerSpottedByTeamBeacons } from '../sim/worldSim.js';

/**
 * 零堆内存分配的 2v2 团队视野判定：
 * 只要满足以下任一条件，敌方玩家即对 viewerTeam 可见：
 * 1) 被己方任意存活队员视线直视（未被 blocksSight 高墙或烟雾弹圆圈阻挡）
 * 2) 处于开火短暂暴露窗口（exposedTimer > 0，如 0.6s）
 * 3) 处于己方侦察扫描信标覆盖半径内
 */
export function canTeamSeePlayer(
  world: WorldState,
  viewerTeam: TeamId,
  target: PlayerState
): boolean {
  if (target.team === viewerTeam) {
    return true;
  }

  // 已淘汰或正在等待复活的敌方单位无需下发实时隐蔽坐标（但已阵亡位置允许短暂反馈后隐藏）
  if (!target.alive) {
    return false;
  }

  // 1) 开火暴露窗口（0.6秒）
  if (target.exposedTimer > 0) {
    return true;
  }

  // 2) 己方侦察信标点亮覆盖
  if (isPlayerSpottedByTeamBeacons(world, target, viewerTeam)) {
    return true;
  }

  // 3) 己方任意存活队员的 2D 视线连通（团队视野共享）
  const players = world.players;
  for (let i = 0; i < players.length; i++) {
    const ally = players[i]!;
    if (ally.team !== viewerTeam || !ally.alive) continue;
    if (hasLineOfSight(ally.x, ally.z, target.x, target.z, world.covers, world.smokes)) {
      return true;
    }
  }

  return false;
}

/**
 * 判断敌方已部署迫击炮阵地是否对 viewerTeam 可见（己方直视或被侦察信标覆盖）
 */
export function canTeamSeeMortarEmplacement(
  world: WorldState,
  viewerTeam: TeamId,
  emp: MortarEmplacementState
): boolean {
  if (emp.team === viewerTeam) return true;

  for (let i = 0; i < world.beacons.length; i++) {
    const b = world.beacons[i]!;
    if (b.team !== viewerTeam) continue;
    const dx = emp.x - b.x;
    const dz = emp.z - b.z;
    if (dx * dx + dz * dz <= b.radius * b.radius) {
      return true;
    }
  }

  const players = world.players;
  for (let i = 0; i < players.length; i++) {
    const ally = players[i]!;
    if (ally.team !== viewerTeam || !ally.alive) continue;
    if (hasLineOfSight(ally.x, ally.z, emp.x, emp.z, world.covers, world.smokes)) {
      return true;
    }
  }

  return false;
}
