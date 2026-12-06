import type { CoverBox, MapId, TeamId, Vec2 } from '../sim/types.js';

export const ARENA_HALF_WIDTH = 24;
export const ARENA_HALF_DEPTH = 17;

export const CAPTURE_POINT_CONFIG = {
  x: 0,
  z: 0,
  radius: 4.4,
};

export interface MapSpec {
  id: MapId;
  displayName: string;
  subtitle: string;
}

export const MAP_SPECS: Record<MapId, MapSpec> = {
  freight_yard: {
    id: 'freight_yard',
    displayName: '货运枢纽',
    subtitle: '对称碉堡与柏油货场',
  },
  oil_depot: {
    id: 'oil_depot',
    displayName: '炼油前哨',
    subtitle: '储油罐交错与混凝土防线',
  },
};

export const TEAM_SPAWNS: Record<TeamId, Vec2[]> = {
  blue: [
    { x: -19.5, z: -4.5 },
    { x: -19.5, z: 4.5 },
  ],
  red: [
    { x: 19.5, z: 4.5 },
    { x: 19.5, z: -4.5 },
  ],
};

function makeBox(
  id: string,
  kind: CoverBox['kind'],
  cx: number,
  cz: number,
  w: number,
  d: number,
  destructible = false,
  maxHp = 0
): CoverBox {
  const isHigh = kind === 'high_wall';
  return {
    id,
    kind,
    minX: cx - w * 0.5,
    minZ: cz - d * 0.5,
    maxX: cx + w * 0.5,
    maxZ: cz + d * 0.5,
    height: isHigh ? 3.2 : 1.15,
    blocksMove: true,
    blocksBullets: true,
    blocksSight: isHigh,
    destructible,
    maxHp,
    hp: maxHp,
  };
}

/**
 * 对称 2v2 战术竞技场（支持「货运枢纽 freight_yard」与「炼油前哨 oil_depot」双图切换）：
 * - 外围高墙边界限制
 * - 中央据点周边高墙掩体（阻挡子弹和视线，但不阻挡迫击炮抛物线）
 * - 可破坏半高防撞墩/军需木箱/垃圾箱掩体
 */
export function createArenaCovers(mapId: MapId = 'freight_yard'): CoverBox[] {
  const perimeter: CoverBox[] = [
    makeBox('wall_north', 'high_wall', 0, -17.5, 50, 1.0),
    makeBox('wall_south', 'high_wall', 0, 17.5, 50, 1.0),
    makeBox('wall_west', 'high_wall', -24.5, 0, 1.0, 36),
    makeBox('wall_east', 'high_wall', 24.5, 0, 1.0, 36),
  ];

  if (mapId === 'oil_depot') {
    return [
      ...perimeter,
      // 四角重型储油罐高墙掩体（环绕中央据点，阻挡射线视野且适合迫击炮越顶轰炸）
      makeBox('tank_nw', 'high_wall', -6.8, -5.8, 2.5, 2.5),
      makeBox('tank_sw', 'high_wall', -6.8, 5.8, 2.5, 2.5),
      makeBox('tank_ne', 'high_wall', 6.8, -5.8, 2.5, 2.5),
      makeBox('tank_se', 'high_wall', 6.8, 5.8, 2.5, 2.5),

      // 据点东西前沿混凝土防撞路障（可破坏半高掩体）
      makeBox('barrier_mid_w', 'half_cover', -3.6, -1.5, 1.2, 2.6, true, 220),
      makeBox('barrier_mid_e', 'half_cover', 3.6, 1.5, 1.2, 2.6, true, 220),
      makeBox('barrier_lane_w', 'half_cover', -9.8, 0, 1.3, 3.4, true, 220),
      makeBox('barrier_lane_e', 'half_cover', 9.8, 0, 1.3, 3.4, true, 220),

      // 南北侧翼钢制工业垃圾箱掩体（半高可破坏）
      makeBox('dumpster_n', 'half_cover', 0, -10.8, 3.0, 1.6, true, 200),
      makeBox('dumpster_s', 'half_cover', 0, 10.8, 3.0, 1.6, true, 200),

      // 四隅外侧高墙防线（构筑绕后包夹盲区）
      makeBox('baffle_wing_nw', 'high_wall', -12.6, -9.8, 4.4, 1.3),
      makeBox('baffle_wing_se', 'high_wall', 12.6, 9.8, 4.4, 1.3),
      makeBox('baffle_wing_sw', 'high_wall', -12.6, 9.8, 4.4, 1.3),
      makeBox('baffle_wing_ne', 'high_wall', 12.6, -9.8, 4.4, 1.3),

      // 双方出生点前压掩体（防出生点直架 + 木箱/铁桶细节）
      makeBox('baffle_spawn_w', 'high_wall', -15.2, 0, 1.3, 5.2),
      makeBox('baffle_spawn_e', 'high_wall', 15.2, 0, 1.3, 5.2),
      makeBox('crate_oil_wn', 'half_cover', -14.0, -5.6, 1.8, 1.3, false, 0),
      makeBox('crate_oil_es', 'half_cover', 14.0, 5.6, 1.8, 1.3, false, 0),
      makeBox('barrel_oil_ws', 'half_cover', -14.0, 5.6, 1.4, 1.4, false, 0),
      makeBox('barrel_oil_en', 'half_cover', 14.0, -5.6, 1.4, 1.4, false, 0),
    ];
  }

  return [
    ...perimeter,
    // 中央据点东西侧对称“凹”字型高墙碉堡
    makeBox('mid_bunker_w_top', 'high_wall', -6.8, -3.8, 1.4, 3.8),
    makeBox('mid_bunker_w_bot', 'high_wall', -6.8, 3.8, 1.4, 3.8),
    makeBox('mid_bunker_e_top', 'high_wall', 6.8, -3.8, 1.4, 3.8),
    makeBox('mid_bunker_e_bot', 'high_wall', 6.8, 3.8, 1.4, 3.8),

    // 中央南北入口对称半高混凝土路障（可破坏）
    makeBox('mid_crate_n', 'half_cover', 0, -6.2, 3.2, 1.1, true, 200),
    makeBox('mid_crate_s', 'half_cover', 0, 6.2, 3.2, 1.1, true, 200),

    // 侧翼通道分隔高墙
    makeBox('flank_wall_nw', 'high_wall', -10.5, -10.5, 5.2, 1.4),
    makeBox('flank_wall_ne', 'high_wall', 10.5, -10.5, 5.2, 1.4),
    makeBox('flank_wall_sw', 'high_wall', -10.5, 10.5, 5.2, 1.4),
    makeBox('flank_wall_se', 'high_wall', 10.5, 10.5, 5.2, 1.4),

    // 两侧翼中段半高掩体（工业箱/路障）
    makeBox('flank_crate_n', 'half_cover', 0, -12.8, 2.6, 1.2, true, 180),
    makeBox('flank_crate_s', 'half_cover', 0, 12.8, 2.6, 1.2, true, 180),

    // 己方与敌方前压过渡高墙与军需木箱
    makeBox('spawn_baffle_w', 'high_wall', -14.2, 0, 1.3, 6.4),
    makeBox('spawn_baffle_e', 'high_wall', 14.2, 0, 1.3, 6.4),
    makeBox('spawn_crate_wn', 'half_cover', -13.5, -6.8, 2.0, 1.1, false, 0),
    makeBox('spawn_crate_ws', 'half_cover', -13.5, 6.8, 2.0, 1.1, false, 0),
    makeBox('spawn_crate_en', 'half_cover', 13.5, -6.8, 2.0, 1.1, false, 0),
    makeBox('spawn_crate_es', 'half_cover', 13.5, 6.8, 2.0, 1.1, false, 0),
  ];
}
