import {
  FIXED_DT,
  canTeamSeeMortarEmplacement,
  canTeamSeePlayer,
  createWorld,
  stepWorld,
  type PlayerInputIntent,
  type WorldState,
} from '@tactical/shared';
import { BotBrain } from '../ai/BotBrain.js';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx]!;
}

/**
 * 低配单核服务器并发压测脚本：
 * 同步在同一 Node 线程中并行运行 ROOM_COUNT 场 2v2 对局（含 BotBrain AI 决策 + 20Hz 物理弹道/据点仿真 + 全员 2D 掩体视野剔除），
 * 统计每个 20Hz (50ms) Tick 的单核 CPU 耗时分布与内存开销。
 */
function runStressBenchmark(roomCount = 20, totalTicks = 600): void {
  const worlds: WorldState[] = [];
  const brains: BotBrain[] = [];
  const intentMaps: Array<Map<string, PlayerInputIntent>> = [];

  for (let r = 0; r < roomCount; r++) {
    const w = createWorld([
      { id: `r${r}_b1`, name: 'B1', team: 'blue', characterId: 'support', isBot: true },
      { id: `r${r}_b2`, name: 'B2', team: 'blue', characterId: 'recon', isBot: true },
      { id: `r${r}_r1`, name: 'R1', team: 'red', characterId: 'support', isBot: true },
      { id: `r${r}_r2`, name: 'R2', team: 'red', characterId: 'vanguard', isBot: true },
    ]);
    worlds.push(w);
    brains.push(new BotBrain());
    intentMaps.push(new Map());
  }

  // 预热 V8 JIT 40 Tick
  for (let t = 0; t < 40; t++) {
    for (let r = 0; r < roomCount; r++) {
      const w = worlds[r]!;
      const b = brains[r]!;
      const imap = intentMaps[r]!;
      imap.clear();
      for (let i = 0; i < w.players.length; i++) {
        const p = w.players[i]!;
        imap.set(p.id, b.decideIntent(w, p, FIXED_DT));
      }
      stepWorld(w, imap, FIXED_DT);
      for (let i = 0; i < w.players.length; i++) {
        const p = w.players[i]!;
        canTeamSeePlayer(w, 'blue', p);
        canTeamSeePlayer(w, 'red', p);
      }
    }
  }

  const memBefore = process.memoryUsage();
  const tickDurationsMs: number[] = [];
  let totalVisibilityChecks = 0;

  for (let t = 0; t < totalTicks; t++) {
    const t0 = process.hrtime.bigint();

    for (let r = 0; r < roomCount; r++) {
      const w = worlds[r]!;
      if (w.matchEnded) {
        // 若某局打完立即重开，保证压测全程维持满负载 2v2 对战
        const fresh = createWorld([
          { id: `r${r}_b1`, name: 'B1', team: 'blue', characterId: 'support', isBot: true },
          { id: `r${r}_b2`, name: 'B2', team: 'blue', characterId: 'recon', isBot: true },
          { id: `r${r}_r1`, name: 'R1', team: 'red', characterId: 'support', isBot: true },
          { id: `r${r}_r2`, name: 'R2', team: 'red', characterId: 'vanguard', isBot: true },
        ]);
        worlds[r] = fresh;
      }
      const activeW = worlds[r]!;
      const b = brains[r]!;
      const imap = intentMaps[r]!;
      imap.clear();

      for (let i = 0; i < activeW.players.length; i++) {
        const p = activeW.players[i]!;
        imap.set(p.id, b.decideIntent(activeW, p, FIXED_DT));
      }

      stepWorld(activeW, imap, FIXED_DT);

      // 对蓝/红两队执行全量掩体视野剔除（含烟雾/信标/开火暴露与迫击炮阵地可见性）
      for (let i = 0; i < activeW.players.length; i++) {
        const p = activeW.players[i]!;
        canTeamSeePlayer(activeW, 'blue', p);
        canTeamSeePlayer(activeW, 'red', p);
        totalVisibilityChecks += 2;
      }
      for (let i = 0; i < activeW.mortarEmplacements.length; i++) {
        const emp = activeW.mortarEmplacements[i]!;
        canTeamSeeMortarEmplacement(activeW, 'blue', emp);
        canTeamSeeMortarEmplacement(activeW, 'red', emp);
        totalVisibilityChecks += 2;
      }
    }

    const t1 = process.hrtime.bigint();
    tickDurationsMs.push(Number(t1 - t0) / 1e6);
  }

  const memAfter = process.memoryUsage();
  const sorted = [...tickDurationsMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / sorted.length;
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const p99 = percentile(sorted, 0.99);
  const max = sorted[sorted.length - 1] ?? 0;
  const budgetPct = (mean / 50) * 100;
  const heapDeltaMb = (memAfter.heapUsed - memBefore.heapUsed) / (1024 * 1024);

  console.log('=== 2v2 权威服务器并发性能压测报告 ===');
  console.log(`并发房间数: ${roomCount} 场 (${roomCount * 4} 名活跃实体, 每 Tick 约 ${Math.round(totalVisibilityChecks / totalTicks)} 次 2D 视野裁剪)`);
  console.log(`压测帧数: ${totalTicks} Ticks (等效 20Hz 对局 ${totalTicks / 20} 秒)`);
  console.log(`单核 Tick 耗时 -> Mean: ${mean.toFixed(3)}ms | P50: ${p50.toFixed(3)}ms | P95: ${p95.toFixed(3)}ms | P99: ${p99.toFixed(3)}ms | Max: ${max.toFixed(3)}ms`);
  console.log(`50ms (20Hz) 单核预算占用率: ${budgetPct.toFixed(2)}%`);
  console.log(`堆内存变化 (Heap Delta): ${heapDeltaMb.toFixed(2)} MB | 当前 RSS: ${(memAfter.rss / (1024 * 1024)).toFixed(1)} MB`);

  if (p99 >= 25) {
    console.error(`FAIL: P99 Tick (${p99.toFixed(2)}ms) exceeded 25ms safety target!`);
    process.exit(1);
  }
  console.log('PASS: 低配单核环境下 20 场并发 2v2 + 掩体视野剔除远低于 50ms 帧预算！');
}

const roomsArg = Number(process.env.BENCH_ROOMS ?? 20);
const ticksArg = Number(process.env.BENCH_TICKS ?? 600);
runStressBenchmark(roomsArg, ticksArg);
