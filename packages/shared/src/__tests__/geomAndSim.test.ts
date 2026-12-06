import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTURE_POINT_CONFIG,
  FAIR_CAMERA_CONFIG,
  FIXED_DT,
  MORTAR_CONFIG,
  PLAYER_RADIUS,
  TEAM_SPAWNS,
  canTeamSeePlayer,
  clonePlayerState,
  computeFairCameraParams,
  createArenaCovers,
  createRaycastHit,
  createWorld,
  dirToYaw,
  evalMortarParabolaY,
  hasLineOfSight,
  raycastCovers,
  resolveCircleArena,
  stepPlayerMotionAndTimers,
  stepWorld,
  type PlayerInputIntent,
} from '../index.js';

function makeIdleIntent(seq: number, overrides: Partial<PlayerInputIntent> = {}): PlayerInputIntent {
  return {
    seq,
    moveX: 0,
    moveZ: 0,
    aimYaw: 0,
    aimTargetX: 0,
    aimTargetZ: 0,
    firing: false,
    reload: false,
    mortarFire: false,
    gadgetFire: false,
    roll: false,
    ...overrides,
  };
}

test('2D 圆形-AABB 碰撞推离确保角色无法穿墙', () => {
  const covers = createArenaCovers();
  const out = { x: 0, z: 0 };
  // mid_bunker_w_top 中心在 (-6.8, -3.8), 宽 1.4, 深 3.8 => minX=-7.5, maxX=-6.1
  resolveCircleArena(-6.8, -3.8, PLAYER_RADIUS, covers, 24, 17, out);
  const insideX = out.x > -7.5 - PLAYER_RADIUS + 1e-4 && out.x < -6.1 + PLAYER_RADIUS - 1e-4;
  const insideZ = out.z > -5.7 - PLAYER_RADIUS + 1e-4 && out.z < -1.9 + PLAYER_RADIUS - 1e-4;
  assert.equal(insideX && insideZ, false, '角色中心必须被推出墙体碰撞范围之外');
});

test('Slab 射线与视线：高墙挡枪线和视野，半高掩体挡枪线不挡视野，烟雾挡视野', () => {
  const covers = createArenaCovers();
  const hit = createRaycastHit();

  // 穿过 mid_crate_n (x=0, z=-6.2, 半高掩体)
  const bulletBlocked = raycastCovers(-5, -6.2, 1, 0, 12, covers, 'bullets', hit);
  assert.equal(bulletBlocked, true, '半高掩体必须阻挡子弹射线');

  const sightOverHalfCover = hasLineOfSight(-5, -6.2, 5, -6.2, covers, []);
  assert.equal(sightOverHalfCover, true, '半高掩体不应阻挡俯视视线');

  // 穿过 mid_bunker_w_top (x=-6.8, z=-3.8, 高墙)
  const sightThroughWall = hasLineOfSight(-10, -3.8, -2, -3.8, covers, []);
  assert.equal(sightThroughWall, false, '高墙必须阻挡视线');

  // 空旷处被烟雾阻断视线
  const smokeBlocked = hasLineOfSight(
    -4,
    0,
    4,
    0,
    covers,
    [{ id: 1, ownerId: 'p1', team: 'blue', x: 0, z: 0, radius: 4.0, remainingTime: 5, duration: 7 }]
  );
  assert.equal(smokeBlocked, false, '烟雾弹圆圈必须阻挡视线');
});

test('迫击炮阵地部署 + 观察手报点协同越墙轰炸：只有火力支援手可部署迫击炮，观察手负责标记点位', () => {
  const world = createWorld([
    {
      id: 'blue_mortar',
      name: 'BlueSupport',
      team: 'blue',
      characterId: 'support',
      weaponId: 'dmr',
      x: -10.5,
      z: -3.8,
    },
    {
      id: 'blue_spotter',
      name: 'BlueSpotter',
      team: 'blue',
      characterId: 'recon',
      weaponId: 'smg',
      x: -3.0,
      z: -8.5,
    },
    {
      id: 'red_1',
      name: 'RedCamper',
      team: 'red',
      characterId: 'support',
      weaponId: 'dmr',
      x: -4.2,
      z: -3.8,
    },
  ]);

  const support = world.players[0]!;
  const spotter = world.players[1]!;
  const red = world.players[2]!;
  const initialRedHp = red.hp;

  // 朝正东 (+X) 开枪，中间隔着 mid_bunker_w_top (x=-6.8, z=-3.8)
  const aimYaw = dirToYaw(red.x - support.x, red.z - support.z);
  const intents = new Map<string, PlayerInputIntent>();
  intents.set(support.id, makeIdleIntent(1, { aimYaw, firing: true }));
  stepWorld(world, intents, FIXED_DT);

  assert.equal(red.hp, initialRedHp, '高墙后敌人不应受到水平枪械子弹伤害');

  // 1) support 部署迫击炮阵地，同时 recon 观察手进行激光报点
  intents.set(support.id, makeIdleIntent(2, { aimYaw, mortarFire: true }));
  intents.set(
    spotter.id,
    makeIdleIntent(2, {
      aimYaw: dirToYaw(red.x - spotter.x, red.z - spotter.z),
      aimTargetX: red.x - 0.5,
      aimTargetZ: red.z,
      mortarFire: true,
    })
  );
  stepWorld(world, intents, FIXED_DT);

  assert.equal(world.mortarEmplacements.length, 1, '火力支援手应成功部署 1 台迫击炮阵地');
  assert.equal(world.spotterMarks.length, 1, '观察手应成功发送 1 个报点坐标');
  assert.equal(world.spotterMarks[0]!.lockedEnemyId, red.id, '观察手报点应自动锁定附近敌方目标');

  // 等待阵地架设完成 (setupDuration = 0.7s -> 15 ticks)
  for (let i = 0; i < 16; i++) {
    intents.set(support.id, makeIdleIntent(3 + i, { aimYaw }));
    intents.delete(spotter.id);
    stepWorld(world, intents, FIXED_DT);
  }

  // 2) 炮手依据观察手报告点位开炮
  const mark = world.spotterMarks[0]!;
  intents.set(
    support.id,
    makeIdleIntent(20, {
      aimYaw,
      aimTargetX: mark.x,
      aimTargetZ: mark.z,
      mortarFire: true,
    })
  );
  stepWorld(world, intents, FIXED_DT);
  assert.equal(world.mortars.length, 1, '迫击炮弹应从已部署阵地成功发射');
  assert.ok(
    evalMortarParabolaY(0.5, MORTAR_CONFIG.peakHeight) > 10,
    '抛物线中段高度应高于高墙'
  );

  // 步进至引爆时间之后
  const ticksNeeded = Math.ceil(MORTAR_CONFIG.flightDuration / FIXED_DT) + 1;
  for (let i = 0; i < ticksNeeded; i++) {
    intents.set(support.id, makeIdleIntent(21 + i, { aimYaw }));
    stepWorld(world, intents, FIXED_DT);
  }

  assert.equal(world.mortars.length, 0, '迫击炮弹到达落点后应引爆并清除');
  assert.ok(red.hp < initialRedHp, '高墙后敌人必须受到迫击炮范围伤害');
});

test('中央据点占领与僵持争夺状态机', () => {
  const world = createWorld([
    {
      id: 'blue_1',
      name: 'Blue',
      team: 'blue',
      characterId: 'vanguard',
      x: CAPTURE_POINT_CONFIG.x,
      z: CAPTURE_POINT_CONFIG.z,
    },
    {
      id: 'red_1',
      name: 'Red',
      team: 'red',
      characterId: 'recon',
      x: 15,
      z: 0,
    },
  ]);

  const intents = new Map<string, PlayerInputIntent>();
  for (let i = 0; i < 20; i++) {
    stepWorld(world, intents, FIXED_DT);
  }
  assert.ok(world.capturePoint.blueProgress > 8, '仅蓝方在据点内时应积累蓝方占领进度');
  assert.equal(world.capturePoint.contested, false);

  // 红方进入据点触发僵持
  const prevProgress = world.capturePoint.blueProgress;
  world.players[1]!.x = CAPTURE_POINT_CONFIG.x + 1.5;
  world.players[1]!.z = CAPTURE_POINT_CONFIG.z;
  for (let i = 0; i < 10; i++) {
    stepWorld(world, intents, FIXED_DT);
  }
  assert.equal(world.capturePoint.contested, true, '双方同时在据点内应进入僵持状态');
  assert.equal(world.capturePoint.blueProgress, prevProgress, '僵持期间占领进度必须暂停');
});

test('16:9 与 20:9 双端视野公平性相机计算：核心半径一致且超宽屏不可无限制扩大视野', () => {
  const cam16x9 = computeFairCameraParams(
    16 / 9,
    FAIR_CAMERA_CONFIG.coreVisibleRadius,
    FAIR_CAMERA_CONFIG.cameraPitchDeg,
    FAIR_CAMERA_CONFIG.refFovYDeg,
    FAIR_CAMERA_CONFIG.refVisibleDepthRadius
  );
  const cam20x9 = computeFairCameraParams(
    20 / 9,
    FAIR_CAMERA_CONFIG.coreVisibleRadius,
    FAIR_CAMERA_CONFIG.cameraPitchDeg,
    FAIR_CAMERA_CONFIG.refFovYDeg,
    FAIR_CAMERA_CONFIG.refVisibleDepthRadius
  );

  assert.ok(
    cam16x9.visibleRadiusX >= FAIR_CAMERA_CONFIG.coreVisibleRadius - 1e-6 &&
      cam16x9.visibleRadiusZ >= FAIR_CAMERA_CONFIG.coreVisibleRadius - 1e-6,
    '16:9 必须完整覆盖核心逻辑半径'
  );
  assert.ok(
    cam20x9.visibleRadiusX >= FAIR_CAMERA_CONFIG.coreVisibleRadius - 1e-6 &&
      cam20x9.visibleRadiusZ >= FAIR_CAMERA_CONFIG.coreVisibleRadius - 1e-6,
    '20:9 必须完整覆盖核心逻辑半径'
  );
  assert.ok(
    cam20x9.visibleRadiusX / cam16x9.visibleRadiusX < 1.15,
    '20:9 超宽屏相对 16:9 的横向增益应受到严格压缩，不得按比例暴涨'
  );
});

test('客户端预测函数 stepPlayerMotionAndTimers 与服务端 stepWorld 运动学完全同源一致', () => {
  const world = createWorld([
    { id: 'p1', name: 'P1', team: 'blue', characterId: 'vanguard', weaponId: 'assault_rifle', x: -12, z: 0 },
  ]);
  const predicted = clonePlayerState(world.players[0]!);
  const intents = new Map<string, PlayerInputIntent>();

  for (let seq = 1; seq <= 15; seq++) {
    const intent = makeIdleIntent(seq, {
      moveX: 0.8,
      moveZ: 0.6,
      aimYaw: 0.9,
      roll: seq === 4,
    });
    intents.set('p1', intent);
    stepWorld(world, intents, FIXED_DT);
    stepPlayerMotionAndTimers(predicted, world.covers, intent, FIXED_DT);
  }

  const auth = world.players[0]!;
  assert.ok(Math.abs(predicted.x - auth.x) < 1e-9, '预测 X 坐标必须与权威仿真完全一致');
  assert.ok(Math.abs(predicted.z - auth.z) < 1e-9, '预测 Z 坐标必须与权威仿真完全一致');
  assert.ok(Math.abs(predicted.rollCooldown - auth.rollCooldown) < 1e-9);
});

test('高射速 SMG 在 20Hz 下通过 Sub-Tick 余数累计保持真实 ~705 RPM 射速且无丢帧抖动', () => {
  const world = createWorld([
    { id: 'smg_1', name: 'SMG', team: 'blue', characterId: 'recon', weaponId: 'smg', x: 0, z: 0 },
  ]);
  const intents = new Map<string, PlayerInputIntent>();
  let totalShots = 0;

  // 持续按住开火 20 Tick (1.0 秒)：SMG 理论射速 1 / 0.085 ≈ 11.76 发/秒（1.0秒内应发射 12 发，而非量化成 10 发）
  for (let tick = 1; tick <= 20; tick++) {
    intents.set('smg_1', makeIdleIntent(tick, { aimYaw: 0, firing: true }));
    stepWorld(world, intents, FIXED_DT);
    totalShots += world.events.filter((e) => e.type === 'bullet_fired').length;
    assert.equal(world.players[0]!.animState, 'fire', '连续扫射期间动画状态应稳定为 fire 不闪烁');
  }

  assert.equal(totalShots, 12, `1秒内 SMG 应精确打出 12 发，实际为 ${totalShots}`);
});

test('每人 5 次复活边界条件：前 5 次阵亡读秒复活，第 6 次阵亡彻底淘汰并判对方胜出', () => {
  const world = createWorld([
    { id: 'b1', name: 'B1', team: 'blue', characterId: 'vanguard', x: -10, z: 0 },
    { id: 'r1', name: 'R1', team: 'red', characterId: 'vanguard', x: 10, z: 0 },
  ]);
  const intents = new Map<string, PlayerInputIntent>();
  const r1 = world.players[1]!;
  assert.equal(r1.respawnsLeft, 5, '初始剩余复活次数必须为 5');

  // 循环击杀 5 次并等待每次 4 秒复活
  for (let death = 1; death <= 5; death++) {
    r1.spawnProtectTimer = 0;
    // 用足够大伤害或连续射击使其阵亡
    while (r1.alive) {
      world.players[0]!.x = r1.x - 4;
      world.players[0]!.z = r1.z;
      world.players[0]!.fireCooldown = 0;
      world.players[0]!.ammo = 24;
      intents.set('b1', makeIdleIntent(world.tick + 1, { aimYaw: dirToYaw(1, 0), firing: true }));
      stepWorld(world, intents, FIXED_DT);
    }
    assert.equal(r1.alive, false);
    assert.equal(r1.respawnsLeft, 5 - death, `第 ${death} 次阵亡后剩余复活应为 ${5 - death}`);
    assert.equal(r1.eliminated, false, '仍有复活或刚消耗最后1次复活进入读秒时不应判彻底淘汰');
    assert.equal(world.matchEnded, false);

    // 等待 4.0s 复活完成 (81 ticks)
    intents.clear();
    for (let t = 0; t < 82; t++) {
      stepWorld(world, intents, FIXED_DT);
    }
    assert.equal(r1.alive, true, `第 ${death} 次阵亡后应成功复活`);
    assert.ok(r1.spawnProtectTimer > 0, '复活后应带有出生保护时间');
  }

  // 第 6 次阵亡：respawnsLeft === 0，彻底淘汰并结束对局判蓝方胜出
  r1.spawnProtectTimer = 0;
  while (r1.alive) {
    world.players[0]!.x = r1.x - 4;
    world.players[0]!.z = r1.z;
    world.players[0]!.fireCooldown = 0;
    world.players[0]!.ammo = 24;
    intents.set('b1', makeIdleIntent(world.tick + 1, { aimYaw: dirToYaw(1, 0), firing: true }));
    stepWorld(world, intents, FIXED_DT);
  }

  assert.equal(r1.alive, false);
  assert.equal(r1.respawnsLeft, 0);
  assert.equal(r1.eliminated, true, '第 6 次阵亡后必须标记为彻底淘汰');
  assert.equal(world.matchEnded, true, '红方全体淘汰且无剩余复活次数应立即结束对局');
  assert.equal(world.winner, 'blue');
  assert.equal(world.winReason, 'elimination');
});

test('阶段 4 掩体视野剔除规则：团队视野共享、烟雾阻断、开火 0.6s 暴露与侦察信标点亮', () => {
  const world = createWorld([
    { id: 'b1', name: 'B1', team: 'blue', characterId: 'support', x: -10.5, z: -4.2 },
    { id: 'b2', name: 'B2', team: 'blue', characterId: 'recon', x: -10.5, z: -2.4 },
    { id: 'r1', name: 'R1', team: 'red', characterId: 'support', x: -4.2, z: -4.2 },
  ]);
  const b2 = world.players[1]!;
  const r1 = world.players[2]!;

  // 1) b1 和 r1 之间隔着 mid_bunker_w_top (-6.8, -3.8)，b2 在左下隔着 mid_bunker_w_bot (-6.8, 3.8)
  assert.equal(canTeamSeePlayer(world, 'blue', r1), false, '高墙盲区内的敌人不可见');

  // 2) r1 开火：进入 0.6s 暴露窗口 -> 蓝方全队可见，0.6s 结束后立刻恢复不可见
  const intents = new Map<string, PlayerInputIntent>();
  intents.set('r1', makeIdleIntent(1, { aimYaw: 0, firing: true }));
  stepWorld(world, intents, FIXED_DT);
  assert.equal(canTeamSeePlayer(world, 'blue', r1), true, '开火瞬间应进入 0.6s 暴露窗口');

  intents.clear();
  for (let i = 0; i < 13; i++) {
    stepWorld(world, intents, FIXED_DT);
  }
  assert.equal(canTeamSeePlayer(world, 'blue', r1), false, '0.6s 暴露期结束后躲在掩体后的敌人必须立刻不可见');

  // 3) 团队视野共享：b2 绕到中路开阔区 (-3.5, -1.5) 看到 r1 -> 整支蓝队均可见
  b2.x = -3.5;
  b2.z = -1.5;
  assert.equal(canTeamSeePlayer(world, 'blue', r1), true, '队友 b2 看到敌人时，全队共享该视野');

  // 4) 烟雾弹阻断 b2 视线 -> r1 重新不可见
  world.smokes.push({
    id: 99,
    ownerId: 'r1',
    team: 'red',
    x: -3.8,
    z: -2.6,
    radius: 2.0,
    remainingTime: 5,
    duration: 7,
  });
  assert.equal(canTeamSeePlayer(world, 'blue', r1), false, '烟雾弹阻断视线后应立刻剔除敌人视野');

  // 5) 侦察信标覆盖：即使有高墙与烟雾，进入蓝队信标半径内的敌人仍被全队点亮
  world.beacons.push({
    id: 100,
    ownerId: 'b2',
    team: 'blue',
    x: -4.2,
    z: -4.0,
    radius: 4.5,
    remainingTime: 8,
    duration: 9,
  });
  assert.equal(canTeamSeePlayer(world, 'blue', r1), true, '己方侦察信标覆盖范围内的敌人应被点亮共享');
});

test('双地图对称掩体配置：货运枢纽与炼油前哨均保证出生点畅通与高墙视线阻断', () => {
  const freight = createWorld(
    [
      { id: 'b1', name: 'B1', team: 'blue', characterId: 'support' },
      { id: 'r1', name: 'R1', team: 'red', characterId: 'support' },
    ],
    'freight_yard'
  );
  const oil = createWorld(
    [
      { id: 'b1', name: 'B1', team: 'blue', characterId: 'support' },
      { id: 'r1', name: 'R1', team: 'red', characterId: 'support' },
    ],
    'oil_depot'
  );

  assert.equal(freight.mapId, 'freight_yard');
  assert.equal(oil.mapId, 'oil_depot');
  assert.equal(freight.covers.length, 22);
  assert.ok(oil.covers.some((c) => c.id === 'tank_nw' && c.blocksSight));

  // 炼油前哨左上储油罐 (-6.8, -5.8) 必须能阻断穿罐视线
  assert.equal(
    hasLineOfSight(-10.5, -5.8, -3.0, -5.8, oil.covers, oil.smokes),
    false,
    '炼油前哨储油罐高墙应阻断视线'
  );

  // 确保两张地图中红蓝出生点均不与掩体碰撞重叠
  for (const mapCovers of [freight.covers, oil.covers]) {
    for (const spawn of [...TEAM_SPAWNS.blue, ...TEAM_SPAWNS.red]) {
      const out = { x: 0, z: 0 };
      resolveCircleArena(spawn.x, spawn.z, PLAYER_RADIUS, mapCovers, 24, 17, out);
      assert.ok(
        Math.hypot(out.x - spawn.x, out.z - spawn.z) < 0.01,
        '出生点不应与任何掩体重叠'
      );
    }
  }
});

test('防穿模回归：贴脸部署便携掩体不陷人且高速翻滚不会穿透 0.7m 薄掩体', () => {
  const world = createWorld([
    { id: 'sup', name: 'Support', team: 'blue', characterId: 'support', x: -3.0, z: 0 },
    { id: 'enemy', name: 'Enemy', team: 'red', characterId: 'vanguard', x: 8.0, z: 0 },
  ]);
  const sup = world.players[0]!;
  const intents = new Map<string, PlayerInputIntent>();

  // 1) 支援兵贴着极近坐标部署便携掩体：掩体不能套在玩家自身上
  intents.set(
    'sup',
    makeIdleIntent(1, {
      aimYaw: dirToYaw(1, 0),
      aimTargetX: sup.x + 0.1,
      aimTargetZ: 0,
      gadgetFire: true,
    })
  );
  stepWorld(world, intents, FIXED_DT);

  const shield = world.covers.find((c) => c.kind === 'deployable');
  assert.ok(shield, '应成功部署便携防弹掩体');
  const shieldCenterX = (shield.minX + shield.maxX) * 0.5;
  assert.ok(sup.x < shield.minX - PLAYER_RADIUS + 0.05, '玩家必须位于自建掩体外侧而不应陷入内部');

  // 2) 开启高速翻滚正对 0.7m 薄防弹掩体强行撞击多帧，绝不能穿到掩体另一侧
  intents.set(
    'sup',
    makeIdleIntent(2, {
      moveX: 1,
      moveZ: 0,
      aimYaw: dirToYaw(1, 0),
      roll: true,
    })
  );
  stepWorld(world, intents, FIXED_DT);

  for (let i = 0; i < 8; i++) {
    intents.set(
      'sup',
      makeIdleIntent(3 + i, {
        moveX: 1,
        moveZ: 0,
        aimYaw: dirToYaw(1, 0),
      })
    );
    stepWorld(world, intents, FIXED_DT);
    assert.ok(
      sup.x <= shield.minX - PLAYER_RADIUS + 0.01 && sup.x < shieldCenterX,
      `高速翻滚不得穿透薄掩体 (tick=${i}, sup.x=${sup.x}, minX=${shield.minX})`
    );
  }
});
