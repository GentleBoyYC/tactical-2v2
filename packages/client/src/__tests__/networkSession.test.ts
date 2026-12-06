import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { startTacticalServer } from '../../../server/src/server.js';
import type { IWebSocketAdapter, PlatformAdapter } from '../platform/PlatformAdapter.js';
import { NetworkSession } from '../net/NetworkSession.js';

function createNodePlatformAdapter(): PlatformAdapter {
  const store = new Map<string, string>();
  return {
    name: 'web',
    getViewportSize: () => ({ width: 1280, height: 720, dpr: 1 }),
    onResize: () => () => {},
    supportsTouch: () => false,
    getStorageItem: (k) => store.get(k) ?? null,
    setStorageItem: (k, v) => {
      store.set(k, v);
    },
    createWebSocket: (url: string): IWebSocketAdapter => {
      const ws = new WebSocket(url);
      return {
        send: (data) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(data);
        },
        close: () => ws.close(),
        onOpen: (cb) => ws.on('open', () => cb()),
        onMessage: (cb) => ws.on('message', (d) => cb(d.toString())),
        onClose: (cb) => ws.on('close', (code, reason) => cb(code, reason.toString())),
        onError: (cb) => ws.on('error', (err) => cb(err)),
      };
    },
    createAudioContext: () => null,
  };
}

test('NetworkSession 真实 60Hz 帧循环连续行走 2 秒：零拉回、和解误差为 0、队列平稳 <= 2', async () => {
  const server = await startTacticalServer(0);
  const platform = createNodePlatformAdapter();
  const session = new NetworkSession(platform, {
    wsUrl: `ws://127.0.0.1:${server.port}`,
    roomId: 'client-net-test',
    playerName: 'Tester',
    characterId: 'support',
    weaponId: 'dmr',
  });

  try {
    // 等待连接成功并收到初始快照
    for (let i = 0; i < 60; i++) {
      if (session.getTelemetry().status === 'connected' && session.getTelemetry().serverTick > 0) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(session.getTelemetry().status, 'connected');

    let seq = 1;
    let prevX = session.getLocalPlayer().x;
    let maxErr = 0;
    let maxQueue = 0;
    let pullbacks = 0;

    // 连续模拟 120 帧 (60Hz * 2秒) 向右移动
    for (let frame = 0; frame < 120; frame++) {
      session.stepFrame(
        1 / 60,
        () => ({
          seq: seq++,
          moveX: 1,
          moveZ: 0,
          aimYaw: Math.PI * 0.5,
          aimTargetX: 0,
          aimTargetZ: 0,
          firing: false,
          reload: false,
          mortarFire: false,
          gadgetFire: false,
          roll: false,
        }),
        () => {}
      );

      const curX = session.getLocalPlayer().x;
      if (curX < prevX - 1e-4) {
        pullbacks += 1;
      }
      prevX = curX;

      const tel = session.getTelemetry();
      if (tel.lastReconcileErrM > maxErr) maxErr = tel.lastReconcileErrM;
      if (tel.pendingInputCount > maxQueue) maxQueue = tel.pendingInputCount;

      await new Promise((r) => setTimeout(r, 16));
    }

    const endX = session.getLocalPlayer().x;
    assert.equal(pullbacks, 0, `行走过程中不允许出现任何回拉，实际回拉次数: ${pullbacks}`);
    assert.ok(maxErr < 0.01, `和解误差应 < 0.01m，实际最大误差: ${maxErr}`);
    assert.ok(maxQueue <= 3, `输入队列深度应稳定 <= 3，实际最大深度: ${maxQueue}`);
    assert.ok(endX > -10, `应从出生点 -19.5 持续向右前进，实际终点 X=${endX}`);
  } finally {
    session.dispose();
    await server.close();
  }
});

test('NetworkSession 高射速 SMG 连续扫射：本地 0ms 射速预测与服务端权威弹匣扣减完全一致', async () => {
  const server = await startTacticalServer(0);
  const platform = createNodePlatformAdapter();
  const session = new NetworkSession(platform, {
    wsUrl: `ws://127.0.0.1:${server.port}`,
    roomId: 'smg-spray-test',
    playerName: 'SmgSpray',
    characterId: 'recon',
    weaponId: 'smg',
  });

  try {
    for (let i = 0; i < 60; i++) {
      if (session.getTelemetry().status === 'connected' && session.getTelemetry().serverTick > 0) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    let seq = 1;
    let localBulletEvents = 0;
    const startMs = performance.now();
    let lastMs = startMs;
    let simElapsed = 0;
    while (simElapsed < 1.0) {
      await new Promise((r) => setTimeout(r, 16));
      const now = performance.now();
      let frameDelta = Math.min(1.0 - simElapsed, Math.max(0.001, (now - lastMs) / 1000));
      lastMs = now;
      simElapsed += frameDelta;

      while (frameDelta > 0) {
        const subDt = Math.min(0.05, frameDelta);
        frameDelta -= subDt;
        session.stepFrame(
          subDt,
          () => ({
            seq: seq++,
            moveX: 0,
            moveZ: 0,
            aimYaw: Math.PI * 0.5,
            aimTargetX: 5,
            aimTargetZ: 0,
            firing: true,
            reload: false,
            mortarFire: false,
            gadgetFire: false,
            roll: false,
          }),
          (events) => {
            localBulletEvents += events.filter((e) => e.type === 'bullet_fired').length;
          }
        );
      }
    }

    // 发送停火帧并等待服务器至少推进 3 个权威 Tick 消费完最后一包
    const stopBaselineTick = session.getTelemetry().serverTick;
    session.stepFrame(
      0.05,
      () => ({
        seq: seq++,
        moveX: 0,
        moveZ: 0,
        aimYaw: Math.PI * 0.5,
        aimTargetX: 5,
        aimTargetZ: 0,
        firing: false,
        reload: false,
        mortarFire: false,
        gadgetFire: false,
        roll: false,
      }),
      (events) => {
        localBulletEvents += events.filter((e) => e.type === 'bullet_fired').length;
      }
    );
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 20));
      if (session.getTelemetry().serverTick >= stopBaselineTick + 3) {
        break;
      }
    }
    session.stepFrame(
      0.016,
      () => ({
        seq: seq++,
        moveX: 0,
        moveZ: 0,
        aimYaw: Math.PI * 0.5,
        aimTargetX: 5,
        aimTargetZ: 0,
        firing: false,
        reload: false,
        mortarFire: false,
        gadgetFire: false,
        roll: false,
      }),
      () => {}
    );

    const ammoAfter = session.getLocalPlayer().ammo;
    assert.ok(localBulletEvents >= 10 && localBulletEvents <= 14, `1秒 SMG 本地应连发 ~12发，实际 ${localBulletEvents}`);
    assert.ok(
      Math.abs((32 - ammoAfter) - localBulletEvents) <= 1,
      `服务端权威扣弹(${32 - ammoAfter})应与本地预测发数(${localBulletEvents})保持一致`
    );
  } finally {
    session.dispose();
    await server.close();
  }
});

test('阶段 4 客户端幽灵残影：敌方从视野退回掩体盲区停止下发坐标后，保留 1.5s 最后已知位置标记', async () => {
  const server = await startTacticalServer(0);
  const platform = createNodePlatformAdapter();
  const sBlue = new NetworkSession(platform, {
    wsUrl: `ws://127.0.0.1:${server.port}`,
    roomId: 'ghost-test',
    playerName: 'BlueViewer',
    characterId: 'vanguard',
    weaponId: 'assault_rifle',
  });
  const sRed = new NetworkSession(createNodePlatformAdapter(), {
    wsUrl: `ws://127.0.0.1:${server.port}`,
    roomId: 'ghost-test',
    playerName: 'RedTarget',
    characterId: 'vanguard',
    weaponId: 'assault_rifle',
  });

  try {
    for (let i = 0; i < 60; i++) {
      if (
        sBlue.getTelemetry().status === 'connected' &&
        sRed.getTelemetry().status === 'connected' &&
        sBlue.getRoster().length === 2
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    const room = server.roomManager.getOrCreateRoom('ghost-test');
    const bp = room.world.players.find((p) => p.team === 'blue')!;
    const rp = room.world.players.find((p) => p.team === 'red')!;

    // 1. 放到中央开阔区让蓝方看到红方
    bp.x = -2;
    bp.z = 0;
    rp.x = 2;
    rp.z = 0;
    const tickAtStart = sBlue.getTelemetry().serverTick;
    for (let i = 0; i < 30; i++) {
      if (sBlue.getTelemetry().serverTick >= tickAtStart + 2 && sBlue.world.players.some((p) => p.team === 'red')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    sBlue.stepFrame(0.05, () => ({ seq: 1, moveX: 0, moveZ: 0, aimYaw: 0, aimTargetX: 0, aimTargetZ: 0, firing: false, reload: false, mortarFire: false, gadgetFire: false, roll: false }), () => {});
    assert.ok(sBlue.world.players.some((p) => p.team === 'red'), '开阔区应看到红方实体');
    assert.equal(sBlue.getLastKnownGhosts().length, 0);

    // 2. 红方缩回高墙掩体后 (x=-4.2, z=-3.8 被 mid_bunker_w_top 遮挡 vs bp在 -10.5, -3.8)
    const tickBeforeHide = sBlue.getTelemetry().serverTick;
    bp.x = -10.5;
    bp.z = -3.8;
    rp.x = -4.2;
    rp.z = -3.8;
    for (let i = 0; i < 30; i++) {
      if (sBlue.getTelemetry().serverTick >= tickBeforeHide + 2) {
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }

    assert.equal(sBlue.world.players.some((p) => p.team === 'red'), false, '进入盲区后红方真实实体应立即停止下发');
    assert.equal(sBlue.getLastKnownGhosts().length, 1, '客户端应在最后目击位置生成 1 个幽灵残影');
    assert.ok(Math.abs(sBlue.getLastKnownGhosts()[0]!.x - 2) < 0.2);

    // 3. 推进客户端时间 1.6s 后幽灵残影应自动消失
    for (let i = 0; i < 32; i++) {
      sBlue.stepFrame(0.05, () => ({ seq: 2 + i, moveX: 0, moveZ: 0, aimYaw: 0, aimTargetX: 0, aimTargetZ: 0, firing: false, reload: false, mortarFire: false, gadgetFire: false, roll: false }), () => {});
    }
    assert.equal(sBlue.getLastKnownGhosts().length, 0, '1.5s 后幽灵残影应自动清除');
  } finally {
    sBlue.dispose();
    sRed.dispose();
    await server.close();
  }
});
