import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  type PlayerState,
  type WorldState,
} from '@tactical/shared';
import type { LastKnownGhostState } from '../net/GameSession.js';

/**
 * 战术雷达小地图（严格仅渲染服务端授权下发的可见实体与 1.5s 残影，绝无客户端透视）：
 * 专门辅助后方迫击炮手观察全图掩体、队友站位、中央据点与远端观察手报点。
 */
export class TacticalMinimap {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly w: number;
  private readonly h: number;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.w = canvas.width;
    this.h = canvas.height;
    this.ctx = canvas.getContext('2d');
  }

  private toMapX(worldX: number): number {
    return ((worldX + ARENA_HALF_WIDTH) / (ARENA_HALF_WIDTH * 2)) * this.w;
  }

  private toMapY(worldZ: number): number {
    return ((worldZ + ARENA_HALF_DEPTH) / (ARENA_HALF_DEPTH * 2)) * this.h;
  }

  render(
    world: WorldState,
    local: PlayerState,
    ghosts: readonly LastKnownGhostState[]
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.w;
    const h = this.h;
    const scaleX = w / (ARENA_HALF_WIDTH * 2);
    const scaleY = h / (ARENA_HALF_DEPTH * 2);

    ctx.clearRect(0, 0, w, h);

    // 1. 背景网格
    ctx.fillStyle = 'rgba(9, 15, 26, 0.85)';
    ctx.fillRect(0, 0, w, h);

    // 2. 中央据点圆环
    const cp = world.capturePoint;
    const cpx = this.toMapX(cp.x);
    const cpy = this.toMapY(cp.z);
    const cpr = cp.radius * scaleX;
    ctx.beginPath();
    ctx.arc(cpx, cpy, cpr, 0, Math.PI * 2);
    ctx.fillStyle = cp.contested
      ? 'rgba(245, 158, 11, 0.2)'
      : cp.controllingTeam === 'blue'
        ? 'rgba(34, 211, 238, 0.16)'
        : cp.controllingTeam === 'red'
          ? 'rgba(251, 113, 133, 0.16)'
          : 'rgba(148, 163, 184, 0.1)';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = cp.contested
      ? '#f59e0b'
      : cp.controllingTeam === 'blue'
        ? '#22d3ee'
        : cp.controllingTeam === 'red'
          ? '#fb7185'
          : '#64748b';
    ctx.stroke();

    // 3. 掩体与高墙
    for (const c of world.covers) {
      if (c.id.startsWith('wall_')) continue;
      const x = this.toMapX(c.minX);
      const y = this.toMapY(c.minZ);
      const bw = (c.maxX - c.minX) * scaleX;
      const bh = (c.maxZ - c.minZ) * scaleY;
      ctx.fillStyle =
        c.kind === 'high_wall'
          ? '#475569'
          : c.kind === 'deployable'
            ? '#14b8a6'
            : '#d97706';
      ctx.fillRect(x, y, bw, bh);
    }

    // 4. 烟雾与侦察信标
    for (const s of world.smokes) {
      ctx.beginPath();
      ctx.arc(this.toMapX(s.x), this.toMapY(s.z), s.radius * scaleX, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(203, 213, 225, 0.35)';
      ctx.fill();
    }
    for (const b of world.beacons) {
      ctx.beginPath();
      ctx.arc(this.toMapX(b.x), this.toMapY(b.z), b.radius * scaleX, 0, Math.PI * 2);
      ctx.strokeStyle =
        b.team === 'blue' ? 'rgba(34, 211, 238, 0.55)' : 'rgba(251, 113, 133, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 5. 迫击炮红圈预警
    for (const m of world.mortars) {
      ctx.beginPath();
      ctx.arc(this.toMapX(m.targetX), this.toMapY(m.targetZ), m.radius * scaleX, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
      ctx.fill();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // 6. 已部署迫击炮阵地
    for (const emp of world.mortarEmplacements) {
      const mx = this.toMapX(emp.x);
      const my = this.toMapY(emp.z);
      ctx.fillStyle = emp.team === 'blue' ? '#67e8f9' : '#fda4af';
      ctx.beginPath();
      ctx.moveTo(mx, my - 4.5);
      ctx.lineTo(mx + 4, my + 3.5);
      ctx.lineTo(mx - 4, my + 3.5);
      ctx.closePath();
      ctx.fill();
    }

    // 7. 己方观察手报点标记（菱形高亮点）
    for (const mark of world.spotterMarks) {
      if (mark.team !== local.team) continue;
      const sx = this.toMapX(mark.x);
      const sy = this.toMapY(mark.z);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(Math.PI * 0.25);
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(-4, -4, 8, 8);
      ctx.restore();
    }

    // 8. 1.5s 最后目击残影
    for (const g of ghosts) {
      const gx = this.toMapX(g.x);
      const gy = this.toMapY(g.z);
      const alpha = Math.max(0.2, g.remainingSec / g.durationSec);
      ctx.strokeStyle = `rgba(251, 113, 133, ${alpha.toFixed(2)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(gx, gy, 3.6, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 9. 可见队员
    for (const p of world.players) {
      if (!p.alive) continue;
      const px = this.toMapX(p.x);
      const py = this.toMapY(p.z);
      const isSelf = p.id === local.id;
      ctx.beginPath();
      ctx.arc(px, py, isSelf ? 4.0 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = p.team === 'blue' ? '#22d3ee' : '#fb7185';
      ctx.fill();
      if (isSelf) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }
    }
  }
}
