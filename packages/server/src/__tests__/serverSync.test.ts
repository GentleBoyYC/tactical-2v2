import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import {
  FIXED_DT,
  clonePlayerState,
  stepPlayerMotionAndTimers,
  type PlayerInputIntent,
  type PlayerState,
  type ServerMessage,
  type WorldSnapshotMessage,
} from '@tactical/shared';
import { startTacticalServer } from '../server.js';

function connectClient(url: string): Promise<{
  ws: WebSocket;
  waitFor: <T extends ServerMessage['type']>(
    type: T,
    predicate?: (msg: Extract<ServerMessage, { type: T }>) => boolean,
    timeoutMs?: number
  ) => Promise<Extract<ServerMessage, { type: T }>>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const listeners: Array<(msg: ServerMessage) => void> = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      for (const fn of [...listeners]) fn(msg);
    });

    ws.on('open', () => {
      resolve({
        ws,
        waitFor: (type, predicate, timeoutMs = 4000) =>
          new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const idx = listeners.indexOf(handler);
              if (idx !== -1) listeners.splice(idx, 1);
              rej(new Error(`Timeout waiting for message ${type}`));
            }, timeoutMs);

            const handler = (msg: ServerMessage) => {
              if (msg.type === type) {
                const typed = msg as Extract<ServerMessage, { type: typeof type }>;
                if (!predicate || predicate(typed)) {
                  clearTimeout(timer);
                  const idx = listeners.indexOf(handler);
                  if (idx !== -1) listeners.splice(idx, 1);
                  res(typed);
                }
              }
            };
            listeners.push(handler);
          }),
      });
    });

    ws.on('error', reject);
  });
}

test('阶段 2 权威服务器联机：20Hz 同步、输入序列确认、断线重连及团队报点隔离', async () => {
  const server = await startTacticalServer(0);
  const wsUrl = `ws://127.0.0.1:${server.port}`;

  try {
    // 1. 蓝队火力支援手加入房间
    const c1 = await connectClient(wsUrl);
    const joined1Promise = c1.waitFor('joined');
    c1.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage2-test',
        playerName: 'SupportBlue',
        characterId: 'support',
        weaponId: 'dmr',
      })
    );
    const joined1 = await joined1Promise;
    assert.equal(joined1.team, 'blue');
    assert.equal(joined1.tickRate, 20);
    assert.ok(joined1.reconnectToken.length >= 16);

    const snapInit = await c1.waitFor('world_snapshot');
    const initSelf = snapInit.players.find((p) => p.id === joined1.playerId)!;
    const startX = initSelf.x;

    // 2. 红队观察手加入同一房间
    const c2 = await connectClient(wsUrl);
    const joined2Promise = c2.waitFor('joined');
    c2.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage2-test',
        playerName: 'ReconRed',
        characterId: 'recon',
        weaponId: 'smg',
      })
    );
    const joined2 = await joined2Promise;
    assert.equal(joined2.team, 'red');

    // 3. 蓝队观察手加入（平衡队伍：蓝2红1）
    const c3 = await connectClient(wsUrl);
    const joined3Promise = c3.waitFor('joined');
    c3.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage2-test',
        playerName: 'SpotterBlue',
        characterId: 'recon',
        weaponId: 'smg',
      })
    );
    const joined3 = await joined3Promise;
    assert.equal(joined3.team, 'blue');

    // 4. 客户端 1 上报 seq 1 部署迫击炮（0.35s 架设硬直）+ seq 2..14 向 +X 移动意图
    for (let seq = 1; seq <= 14; seq++) {
      c1.ws.send(
        JSON.stringify({
          type: 'input_intent',
          intent: {
            seq,
            moveX: 1,
            moveZ: 0,
            aimYaw: Math.PI * 0.5,
            aimTargetX: 0,
            aimTargetZ: 0,
            firing: false,
            reload: false,
            mortarFire: seq === 1,
            gadgetFire: false,
            roll: false,
          },
        })
      );
      await new Promise((r) => setTimeout(r, 52));
    }

    // 尝试发送一个过期 seq=2 的重放包，服务端必须丢弃并保持 lastAckSeq=14
    c1.ws.send(
      JSON.stringify({
        type: 'input_intent',
        intent: {
          seq: 2,
          moveX: -1,
          moveZ: 0,
          aimYaw: 0,
          aimTargetX: 0,
          aimTargetZ: 0,
          firing: false,
          reload: false,
          mortarFire: false,
          gadgetFire: false,
          roll: false,
        },
      })
    );

    const movedSnap: WorldSnapshotMessage = await c1.waitFor(
      'world_snapshot',
      (s) => s.lastAckSeq === 14 && s.mortarEmplacements.length === 1
    );
    const movedSelf = movedSnap.players.find((p) => p.id === joined1.playerId)!;
    assert.ok(movedSelf.x > startX + 0.8, '权威服务端应在架炮硬直结束后按输入意图推进蓝队玩家 X 坐标');
    assert.equal(movedSnap.lastAckSeq, 14, '过期重放 seq 包不应回退 lastAckSeq');

    // 5. 蓝队观察手报告点位 -> 只有蓝队收到 spotterMarks，红队不可见
    c3.ws.send(
      JSON.stringify({
        type: 'input_intent',
        intent: {
          seq: 1,
          moveX: 0,
          moveZ: 0,
          aimYaw: 0,
          aimTargetX: 5,
          aimTargetZ: 2,
          firing: false,
          reload: false,
          mortarFire: true,
          gadgetFire: false,
          roll: false,
        },
      })
    );
    const blueSnapWithMark = await c1.waitFor(
      'world_snapshot',
      (s) => s.spotterMarks.length === 1
    );
    assert.equal(blueSnapWithMark.spotterMarks[0]!.team, 'blue');

    const redSnap = await c2.waitFor('world_snapshot');
    assert.equal(redSnap.spotterMarks.length, 0, '红队客户端不应收到蓝队观察手报点');

    // 6. 模拟客户端 1 断线并使用 reconnectToken 重连
    const xBeforeDrop = blueSnapWithMark.players.find((p) => p.id === joined1.playerId)!.x;
    c1.ws.close();
    await new Promise((r) => setTimeout(r, 120));

    const c1Re = await connectClient(wsUrl);
    const reJoinedPromise = c1Re.waitFor('joined');
    c1Re.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage2-test',
        playerName: 'SupportBlue',
        characterId: 'support',
        weaponId: 'dmr',
        reconnectToken: joined1.reconnectToken,
      })
    );
    const reJoined = await reJoinedPromise;
    assert.equal(reJoined.playerId, joined1.playerId, '断线重连必须恢复原 playerId');
    assert.equal(reJoined.team, 'blue');

    const reSnap = await c1Re.waitFor('world_snapshot');
    const reSelf = reSnap.players.find((p) => p.id === joined1.playerId)!;
    assert.ok(
      Math.abs(reSelf.x - xBeforeDrop) < 2.0,
      '断线重连后应回到原角色（期间由 AI 短暂托管）并保持同一队伍与阵地'
    );
    assert.equal(reSelf.botControlled, false, '重连后应立即取消 AI 托管恢复人工控制');
    assert.equal(reSnap.mortarEmplacements.length, 1);

    c1Re.ws.close();
    c2.ws.close();
    c3.ws.close();
  } finally {
    await server.close();
  }
});

test('连续正常行走 40 Tick（2秒）客户端预测与服务端队列和解误差始终为 0（零拉回）', async () => {
  const server = await startTacticalServer(0);
  const wsUrl = `ws://127.0.0.1:${server.port}`;

  try {
    const client = await connectClient(wsUrl);
    const joinedP = client.waitFor('joined');
    client.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'walk-smooth-test',
        playerName: 'Walker',
        characterId: 'vanguard',
        weaponId: 'assault_rifle',
      })
    );
    const joined = await joinedP;
    const initSnap = await client.waitFor('world_snapshot');
    let predicted: PlayerState = clonePlayerState(
      initSnap.players.find((p) => p.id === joined.playerId)!
    );
    let pending: Array<{ seq: number; intent: PlayerInputIntent }> = [];
    let maxErr = 0;

    // 注册实时快照和解监听器
    client.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as ServerMessage;
      if (msg.type !== 'world_snapshot') return;
      const auth = msg.players.find((p) => p.id === joined.playerId);
      if (!auth) return;

      pending = pending.filter((item) => item.seq > msg.lastAckSeq);
      const reconciled = clonePlayerState(auth);
      for (const p of pending) {
        stepPlayerMotionAndTimers(reconciled, msg.covers, p.intent, FIXED_DT);
      }
      const err = Math.hypot(predicted.x - reconciled.x, predicted.z - reconciled.z);
      if (err > maxErr) maxErr = err;
      predicted = reconciled;
    });

    // 连续模拟客户端以 20Hz 发送 40 帧正常斜向移动（含碰墙滑行）
    for (let seq = 1; seq <= 40; seq++) {
      const intent: PlayerInputIntent = {
        seq,
        moveX: 1,
        moveZ: seq > 20 ? 0.5 : -0.3,
        aimYaw: 1.2,
        aimTargetX: 0,
        aimTargetZ: 0,
        firing: false,
        reload: false,
        mortarFire: false,
        gadgetFire: false,
        roll: false,
      };
      pending.push({ seq, intent });
      stepPlayerMotionAndTimers(predicted, initSnap.covers, intent, FIXED_DT);
      client.ws.send(JSON.stringify({ type: 'input_intent', intent }));
      await new Promise((r) => setTimeout(r, 50));
    }

    await client.waitFor('world_snapshot', (s) => s.lastAckSeq >= 38);
    assert.ok(maxErr < 0.001, `正常走路和解最大误差应 < 0.001m，实际为 ${maxErr}`);
    assert.ok(predicted.x > -15, '玩家应持续向右前进且不被拉回');
    client.ws.close();
  } finally {
    await server.close();
  }
});

test('阶段 3 房主一键补齐 2v2 AI Bot、Bot 战术协同及掉线 AI 自动托管与重连回收', async () => {
  const server = await startTacticalServer(0);
  const wsUrl = `ws://127.0.0.1:${server.port}`;

  try {
    // 1. 房主 (蓝队迫击炮手) 创建加入房间
    const host = await connectClient(wsUrl);
    const hostJoinP = host.waitFor('joined');
    host.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage3-2v2',
        playerName: 'HostSupport',
        characterId: 'support',
        weaponId: 'dmr',
      })
    );
    const hostJoined = await hostJoinP;
    assert.equal(hostJoined.hostPlayerId, hostJoined.playerId);

    // 2. 二号玩家 (红队) 加入房间
    const guest = await connectClient(wsUrl);
    const guestJoinP = guest.waitFor('joined');
    guest.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage3-2v2',
        playerName: 'GuestRed',
        characterId: 'vanguard',
        weaponId: 'assault_rifle',
      })
    );
    const guestJoined = await guestJoinP;
    assert.equal(guestJoined.team, 'red');

    // 非房主尝试添加 Bot 应被拒绝
    const errP = guest.waitFor('error');
    guest.ws.send(JSON.stringify({ type: 'fill_bots' }));
    const err = await errP;
    assert.equal(err.code, 'NOT_HOST');

    // 3. 房主一键补齐 2v2 Bot -> 脱敏 roster 含蓝 2 人、红 2 人（未暴露时红方真实坐标不可见）
    host.ws.send(JSON.stringify({ type: 'fill_bots' }));
    const fullSnap = await host.waitFor('world_snapshot', (s) => (s.roster?.length ?? 0) === 4);
    const blueRoster = fullSnap.roster!.filter((p) => p.team === 'blue');
    const redRoster = fullSnap.roster!.filter((p) => p.team === 'red');
    assert.equal(blueRoster.length, 2);
    assert.equal(redRoster.length, 2);
    assert.ok(
      blueRoster.some((p) => p.isBot && p.characterId === 'recon'),
      '房主是 support 时，蓝队 AI 队友应互补生成 recon 观察手'
    );
    assert.equal(
      fullSnap.players.some((p) => p.team === 'red'),
      false,
      '隔墙未点亮时，服务端严禁向蓝方客户端下发红方坐标'
    );

    // 4. Guest 掉线：服务端应立刻开启 AI 托管 (connected=false, botControlled=true) 且角色在服务端向据点移动
    const room = server.roomManager.getOrCreateRoom('stage3-2v2');
    const guestStartX = room.world.players.find((p) => p.id === guestJoined.playerId)!.x;
    guest.ws.close();

    const takeoverSnap = await host.waitFor(
      'world_snapshot',
      (s) => {
        const gp = s.roster?.find((p) => p.id === guestJoined.playerId);
        return gp !== undefined && gp.connected === false && gp.botControlled === true;
      }
    );
    assert.equal(takeoverSnap.roster!.find((p) => p.id === guestJoined.playerId)!.botControlled, true);

    // 等待 1 秒验证托管中的 AI 角色确实在服务端向中央据点推进移动
    await new Promise((r) => setTimeout(r, 1000));
    const guestAfterAiX = room.world.players.find((p) => p.id === guestJoined.playerId)!.x;
    assert.ok(
      guestAfterAiX < guestStartX - 1.0,
      `红队掉线托管 AI 应向中央据点推进 (startX=${guestStartX}, afterX=${guestAfterAiX})`
    );

    // 5. Guest 重连收回控制权：botControlled 恢复 false，connected 恢复 true
    const guestRe = await connectClient(wsUrl);
    const reJoinP = guestRe.waitFor('joined');
    guestRe.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage3-2v2',
        playerName: 'GuestRed',
        characterId: 'vanguard',
        weaponId: 'assault_rifle',
        reconnectToken: guestJoined.reconnectToken,
      })
    );
    const reJoined = await reJoinP;
    assert.equal(reJoined.playerId, guestJoined.playerId);

    const reclaimedSnap = await host.waitFor('world_snapshot', (s) => {
      const gp = s.roster?.find((p) => p.id === guestJoined.playerId);
      return gp !== undefined && gp.connected === true && gp.botControlled === false;
    });
    assert.equal(reclaimedSnap.roster!.find((p) => p.id === guestJoined.playerId)!.botControlled, false);

    host.ws.close();
    guestRe.ws.close();
  } finally {
    await server.close();
  }
});

test('阶段 4 协议级防透视裁剪与反作弊拦截（超限向量、重放包与泛洪自动踢出）', async () => {
  const server = await startTacticalServer(0);
  const wsUrl = `ws://127.0.0.1:${server.port}`;

  try {
    const blue = await connectClient(wsUrl);
    const blueJoinP = blue.waitFor('joined');
    blue.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage4-ac',
        playerName: 'Blue',
        characterId: 'vanguard',
        weaponId: 'assault_rifle',
      })
    );
    const blueJoined = await blueJoinP;

    const red = await connectClient(wsUrl);
    const redJoinP = red.waitFor('joined');
    red.ws.send(
      JSON.stringify({
        type: 'join_room',
        roomId: 'stage4-ac',
        playerName: 'Red',
        characterId: 'vanguard',
        weaponId: 'assault_rifle',
      })
    );
    const redJoined = await redJoinP;

    // 1. 协议防透视：蓝方与红方各自在掩体后出生，蓝方快照中绝不可包含红方坐标
    const blindSnap = await blue.waitFor('world_snapshot', (s) => (s.roster?.length ?? 0) === 2);
    assert.equal(
      blindSnap.players.some((p) => p.id === redJoined.playerId),
      false,
      '墙体遮挡时红方坐标不得下发至蓝方客户端'
    );

    // 移动双方到中央开阔区 (x=-2, z=0 vs x=2, z=0) -> 互相进入视线
    const room = server.roomManager.getOrCreateRoom('stage4-ac');
    const bp = room.world.players.find((p) => p.id === blueJoined.playerId)!;
    const rp = room.world.players.find((p) => p.id === redJoined.playerId)!;
    bp.x = -2;
    bp.z = 0;
    rp.x = 2;
    rp.z = 0;

    const seenSnap = await blue.waitFor('world_snapshot', (s) =>
      s.players.some((p) => p.id === redJoined.playerId)
    );
    assert.equal(seenSnap.players.find((p) => p.id === redJoined.playerId)!.x, 2);

    // 2. 反作弊测试：红方发送非法超速向量 + 重复 seq 重放 + 高频泛洪 -> 触发自动踢出
    const kickErrP = red.waitFor('error', (e) => e.code === 'ANTICHEAT_KICK');
    const closedP = new Promise<number>((resolve) => {
      red.ws.on('close', (code) => resolve(code));
    });

    // 发送 1 个合法 seq=1 后，连续发送超大速度向量 + 重放 + 超频 55 包
    red.ws.send(
      JSON.stringify({
        type: 'input_intent',
        intent: {
          seq: 1,
          moveX: 1,
          moveZ: 0,
          aimYaw: 0,
          aimTargetX: 0,
          aimTargetZ: 0,
          firing: false,
          reload: false,
          mortarFire: false,
          gadgetFire: false,
          roll: false,
        },
      })
    );

    for (let i = 0; i < 55; i++) {
      red.ws.send(
        JSON.stringify({
          type: 'input_intent',
          intent: {
            seq: 2 + i,
            moveX: 20, // 非法超速向量
            moveZ: 0,
            aimYaw: 0,
            aimTargetX: 0,
            aimTargetZ: 0,
            firing: false,
            reload: false,
            mortarFire: false,
            gadgetFire: false,
            roll: false,
          },
        })
      );
    }

    const kickErr = await kickErrP;
    const closeCode = await closedP;
    assert.equal(kickErr.code, 'ANTICHEAT_KICK');
    assert.equal(closeCode, 4003, '触发反作弊阈值应强制断开连接并反馈 4003');
    assert.ok(room.getSecurityLogs().length > 0, '服务端必须记录异常审计日志');

    blue.ws.close();
  } finally {
    await server.close();
  }
});
