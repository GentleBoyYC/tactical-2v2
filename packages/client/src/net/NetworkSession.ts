import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  FIXED_DT,
  LAST_KNOWN_GHOST_DURATION,
  PLAYER_RADIUS,
  WEAPON_SPECS,
  applyLoadoutSwitch,
  clonePlayerState,
  createPlayerState,
  createRaycastHit,
  createWorld,
  lerpAngle,
  raycastCovers,
  resolveCircleArena,
  stepPlayerMotionAndTimers,
  type CharacterId,
  type ClientMessage,
  type PlayerInputIntent,
  type PlayerRosterSummary,
  type PlayerState,
  type ServerMessage,
  type TeamId,
  type WeaponId,
  type WorldSimEvent,
  type WorldSnapshotMessage,
  type WorldState,
} from '@tactical/shared';
import type { IWebSocketAdapter, PlatformAdapter } from '../platform/PlatformAdapter.js';
import type {
  GameSession,
  LastKnownGhostState,
  PlayerMetaInfo,
  SessionTelemetry,
} from './GameSession.js';

export interface OnlineConnectConfig {
  wsUrl: string;
  roomId: string;
  playerName: string;
  characterId: CharacterId;
  weaponId: WeaponId;
}

/**
 * 自动推导联机 WebSocket 地址：
 * - HTTPS 页面走 wss://<host>/ws（匹配 Nginx SSL 反代）
 * - 云服务器 80 端口 HTTP 部署走 ws://<host>/ws（无需对外暴露 8080）
 * - 本地 Vite 开发端口 (5173/4173) 走 ws://<hostname>:8080
 */
export function resolveDefaultWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://localhost:8080';
  if (window.location.protocol === 'https:') {
    return `wss://${window.location.host}/ws`;
  }
  const port = window.location.port;
  if (!port || port === '80') {
    return `ws://${window.location.host}/ws`;
  }
  const host = window.location.hostname || 'localhost';
  return `ws://${host}:8080`;
}

interface PendingInputEntry {
  seq: number;
  intent: PlayerInputIntent;
}

interface SnapshotFrame {
  recvTimeMs: number;
  simTime: number;
  playersById: Map<string, PlayerState>;
}

const INTERP_DELAY_SEC = 0.095; // ~1.9 个服务器Tick的插值缓冲窗口
const STORAGE_TOKEN_PREFIX = 'tactical_reconnect_';
const _predRayHit = createRaycastHit();
const _clampPos = { x: 0, z: 0 };

/**
 * 阶段 2 联机网络会话：
 * - 客户端只向权威服务器发送带 seq 的输入意图 (input_intent)
 * - 本地使用 shared 同一套 stepPlayerMotionAndTimers() 进行 0ms 延迟预测
 * - 收到服务器 20Hz 快照后：剔除 <= lastAckSeq 的输入，对未确认输入重放和解并平滑纠偏
 * - 对远端实体采用双快照时间窗口平滑插值
 * - 支持携带 reconnectToken 断线自动重连 / 刷新页面恢复原局位置与队伍
 */
export class NetworkSession implements GameSession {
  readonly world: WorldState;

  private ws: IWebSocketAdapter | null = null;
  private status: SessionTelemetry['status'] = 'connecting';
  private errorMessage: string | undefined;
  private localPlayerId = 'pending_local';
  private localTeam: TeamId = 'blue';
  private hostPlayerId = '';
  private overtime = false;
  private reconnectToken: string | undefined;
  private readonly playerMeta = new Map<string, PlayerMetaInfo>();
  private roster: PlayerRosterSummary[] = [];
  private readonly lastSeenEnemies = new Map<
    string,
    { name: string; team: TeamId; characterId: CharacterId; x: number; z: number; aimYaw: number }
  >();
  private readonly lastKnownGhosts = new Map<string, LastKnownGhostState>();

  private accumulator = 0;
  private localSeq = 1;
  private serverTick = 0;
  private pingMs = 0;
  private lastReconcileErrM = 0;

  private predictedLocal: PlayerState;
  private reconcileOffsetX = 0;
  private reconcileOffsetZ = 0;
  private pendingInputs: PendingInputEntry[] = [];

  private readonly snapshotHistory: SnapshotFrame[] = [];
  private readonly queuedEvents: WorldSimEvent[] = [];
  private latestSnapshotRecvMs = 0;
  private latestSnapshotSimTime = 0;

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private disposed = false;

  // 在 60Hz+ 采样期内暂存边沿触发动作，确保每次 20Hz 上报不会漏键
  private latchedReload = false;
  private latchedMortarFire = false;
  private latchedMortarPack = false;
  private latchedGadgetFire = false;
  private latchedRoll = false;
  private latchedWeapon: WeaponId | undefined;
  private latchedCharacter: CharacterId | undefined;

  constructor(
    private readonly platform: PlatformAdapter,
    private readonly cfg: OnlineConnectConfig
  ) {
    this.world = createWorld([]);
    this.predictedLocal = createPlayerState({
      id: this.localPlayerId,
      name: cfg.playerName,
      team: 'blue',
      characterId: cfg.characterId,
      weaponId: cfg.weaponId,
    });
    this.world.players.push(this.predictedLocal);

    const saved = this.platform.getStorageItem(STORAGE_TOKEN_PREFIX + cfg.roomId);
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as { token?: string; playerId?: string };
        if (parsed.token) this.reconnectToken = parsed.token;
      } catch {
        // ignore invalid storage
      }
    }

    this.connect();
  }

  private connect(): void {
    if (this.disposed) return;
    this.status = this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting';
    this.errorMessage = undefined;

    const ws = this.platform.createWebSocket(this.cfg.wsUrl);
    this.ws = ws;

    ws.onOpen(() => {
      if (this.disposed || this.ws !== ws) return;
      this.reconnectAttempt = 0;
      const joinMsg: ClientMessage = {
        type: 'join_room',
        roomId: this.cfg.roomId,
        playerName: this.cfg.playerName,
        characterId: this.cfg.characterId,
        weaponId: this.cfg.weaponId,
        reconnectToken: this.reconnectToken,
      };
      ws.send(JSON.stringify(joinMsg));

      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.status === 'connected') {
          const ping: ClientMessage = { type: 'ping', clientTime: Date.now() };
          this.ws?.send(JSON.stringify(ping));
        }
      }, 2000);
    });

    ws.onMessage((raw) => {
      if (this.disposed || this.ws !== ws) return;
      try {
        const msg = JSON.parse(raw) as ServerMessage;
        this.handleServerMessage(msg);
      } catch {
        // ignore malformed packet
      }
    });

    ws.onError(() => {
      if (this.disposed || this.ws !== ws) return;
      this.errorMessage = 'WebSocket 连接异常';
    });

    ws.onClose(() => {
      if (this.disposed || this.ws !== ws) return;
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    this.status = 'reconnecting';
    this.reconnectAttempt += 1;
    const delayMs = Math.min(4000, 700 * this.reconnectAttempt);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  private handleServerMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case 'joined': {
        this.status = 'connected';
        this.errorMessage = undefined;
        this.localPlayerId = msg.playerId;
        this.localTeam = msg.team;
        this.hostPlayerId = msg.hostPlayerId;
        this.reconnectToken = msg.reconnectToken;
        this.platform.setStorageItem(
          STORAGE_TOKEN_PREFIX + msg.roomId,
          JSON.stringify({ token: msg.reconnectToken, playerId: msg.playerId })
        );
        this.ws?.send(JSON.stringify({ type: 'ping', clientTime: Date.now() }));
        break;
      }
      case 'pong': {
        this.pingMs = Math.max(1, Date.now() - msg.clientTime);
        break;
      }
      case 'error': {
        this.status = 'error';
        this.errorMessage = msg.message;
        break;
      }
      case 'world_snapshot': {
        this.applyServerSnapshot(msg);
        break;
      }
    }
  }

  private applyServerSnapshot(snap: WorldSnapshotMessage): void {
    this.serverTick = snap.tick;
    this.overtime = Boolean(snap.overtime);
    if (snap.hostPlayerId) this.hostPlayerId = snap.hostPlayerId;
    if (snap.mapId) this.world.mapId = snap.mapId;
    this.world.tick = snap.tick;
    this.world.simTime = snap.simTime;
    this.world.matchTimeRemaining = snap.matchTimeRemaining;
    this.world.matchEnded = snap.matchEnded;
    this.world.winner = snap.winner;
    this.world.winReason = snap.winReason;
    this.world.capturePoint = snap.capturePoint;
    this.world.covers = snap.covers;
    this.world.mortarEmplacements = snap.mortarEmplacements;
    this.world.spotterMarks = snap.spotterMarks;
    this.world.mortars = snap.mortars;
    this.world.smokes = snap.smokes;
    this.world.beacons = snap.beacons;

    if (snap.events.length > 0) {
      // 本端开火的视听表现已由本地 0ms 预测立即触发，此处仅透传远端玩家射击及权威命中/技能/击杀事件，避免双倍枪声与重叠弹道
      for (const ev of snap.events) {
        if (ev.type === 'bullet_fired' && ev.playerId === this.localPlayerId) {
          continue;
        }
        this.queuedEvents.push(ev);
      }
    }

    const nowMs = performance.now();
    this.latestSnapshotRecvMs = nowMs;
    this.latestSnapshotSimTime = snap.simTime;

    const playersById = new Map<string, PlayerState>();
    this.playerMeta.clear();
    for (const p of snap.players) {
      playersById.set(p.id, clonePlayerState(p));
      this.playerMeta.set(p.id, {
        connected: p.connected ?? true,
        botControlled: Boolean(p.botControlled),
        spottedByBeacon: Boolean(p.spottedByBeacon),
      });
    }
    if (snap.roster) {
      this.roster = snap.roster;
    }

    // 阶段 4：敌方进入掩体盲区停止下发真实坐标时，在其最后暴露位置生成 1.5s 幽灵残影标记
    const killedIds = new Set<string>();
    for (const ev of snap.events) {
      if (ev.type === 'player_killed') killedIds.add(ev.targetId);
    }

    for (const p of snap.players) {
      if (p.team !== this.localTeam && p.alive) {
        this.lastKnownGhosts.delete(p.id);
        this.lastSeenEnemies.set(p.id, {
          name: p.name,
          team: p.team,
          characterId: p.characterId,
          x: p.x,
          z: p.z,
          aimYaw: p.aimYaw,
        });
      }
    }

    const rosterById = new Map<string, PlayerRosterSummary>();
    for (const r of this.roster) rosterById.set(r.id, r);

    for (const [eid, prev] of this.lastSeenEnemies.entries()) {
      const stillVisible = playersById.has(eid);
      const rEntry = rosterById.get(eid);
      if (killedIds.has(eid) || (rEntry && !rEntry.alive)) {
        this.lastSeenEnemies.delete(eid);
        this.lastKnownGhosts.delete(eid);
        continue;
      }
      if (!stillVisible) {
        this.lastKnownGhosts.set(eid, {
          playerId: eid,
          name: prev.name,
          team: prev.team,
          characterId: prev.characterId,
          x: prev.x,
          z: prev.z,
          aimYaw: prev.aimYaw,
          remainingSec: LAST_KNOWN_GHOST_DURATION,
          durationSec: LAST_KNOWN_GHOST_DURATION,
        });
        this.lastSeenEnemies.delete(eid);
      }
    }
    this.snapshotHistory.push({
      recvTimeMs: nowMs,
      simTime: snap.simTime,
      playersById,
    });
    if (this.snapshotHistory.length > 14) {
      this.snapshotHistory.shift();
    }

    // 重构本地玩家列表并执行状态和解
    const authLocal = playersById.get(this.localPlayerId);
    if (authLocal) {
      // 保留高于服务端确认序号的序列号，确保断线重连后 seq 严格单调递增
      if (snap.lastAckSeq >= this.localSeq) {
        this.localSeq = snap.lastAckSeq + 1;
      }
      this.pendingInputs = this.pendingInputs.filter((item) => item.seq > snap.lastAckSeq);

      const reconciled = clonePlayerState(authLocal);
      if (reconciled.alive) {
        for (const pending of this.pendingInputs) {
          applyLoadoutSwitch(this.world, reconciled, pending.intent);
          stepPlayerMotionAndTimers(reconciled, snap.covers, pending.intent, FIXED_DT);
          this.stepPredictedFireCosmetic(reconciled, snap.covers, pending.intent, false);
        }
      }

      const errX = this.predictedLocal.x - reconciled.x;
      const errZ = this.predictedLocal.z - reconciled.z;
      const errDist = Math.hypot(errX, errZ);
      this.lastReconcileErrM = errDist;

      this.predictedLocal = reconciled;
      if (errDist > 2.5 || !reconciled.alive) {
        // 出生复活或大幅纠偏直接瞬移对齐
        this.reconcileOffsetX = 0;
        this.reconcileOffsetZ = 0;
      } else if (errDist > 0.02) {
        this.reconcileOffsetX = Math.max(-1.2, Math.min(1.2, errX));
        this.reconcileOffsetZ = Math.max(-1.2, Math.min(1.2, errZ));
      }
    }

    // 同步 world.players 集合成员
    this.world.players = snap.players.map((p) =>
      p.id === this.localPlayerId ? clonePlayerState(this.predictedLocal) : clonePlayerState(p)
    );
  }

  private latchInput(intent: PlayerInputIntent): void {
    if (intent.reload) this.latchedReload = true;
    if (intent.mortarFire) this.latchedMortarFire = true;
    if (intent.mortarPack) this.latchedMortarPack = true;
    if (intent.gadgetFire) this.latchedGadgetFire = true;
    if (intent.roll) this.latchedRoll = true;
    if (intent.switchWeapon) this.latchedWeapon = intent.switchWeapon;
    if (intent.switchCharacter) this.latchedCharacter = intent.switchCharacter;
  }

  private consumeLatched(base: PlayerInputIntent): PlayerInputIntent {
    const out: PlayerInputIntent = {
      ...base,
      seq: this.localSeq++,
      reload: base.reload || this.latchedReload,
      mortarFire: base.mortarFire || this.latchedMortarFire,
      mortarPack: base.mortarPack || this.latchedMortarPack,
      gadgetFire: base.gadgetFire || this.latchedGadgetFire,
      roll: base.roll || this.latchedRoll,
      switchWeapon: base.switchWeapon ?? this.latchedWeapon,
      switchCharacter: base.switchCharacter ?? this.latchedCharacter,
    };
    this.latchedReload = false;
    this.latchedMortarFire = false;
    this.latchedMortarPack = false;
    this.latchedGadgetFire = false;
    this.latchedRoll = false;
    this.latchedWeapon = undefined;
    this.latchedCharacter = undefined;
    return out;
  }

  getLocalPlayer(): PlayerState {
    const inWorld = this.world.players.find((p) => p.id === this.localPlayerId);
    return inWorld ?? this.predictedLocal;
  }

  getPlayerMeta(playerId: string): PlayerMetaInfo | undefined {
    return this.playerMeta.get(playerId);
  }

  getRoster(): readonly PlayerRosterSummary[] {
    return this.roster;
  }

  getLastKnownGhosts(): readonly LastKnownGhostState[] {
    return Array.from(this.lastKnownGhosts.values());
  }

  getTelemetry(): SessionTelemetry {
    return {
      mode: 'online',
      status: this.status,
      roomId: this.cfg.roomId,
      playerId: this.localPlayerId,
      team: this.localTeam,
      hostPlayerId: this.hostPlayerId,
      isHost: this.hostPlayerId !== '' && this.hostPlayerId === this.localPlayerId,
      overtime: this.overtime,
      pingMs: this.pingMs,
      serverTick: this.serverTick,
      pendingInputCount: this.pendingInputs.length,
      lastReconcileErrM: this.lastReconcileErrM,
      errorMessage: this.errorMessage,
    };
  }

  addBot(team?: TeamId, characterId?: CharacterId): void {
    if (this.status !== 'connected' || !this.ws) return;
    const msg: ClientMessage = { type: 'add_bot', team, characterId };
    this.ws.send(JSON.stringify(msg));
  }

  fillBots(): void {
    if (this.status !== 'connected' || !this.ws) return;
    const msg: ClientMessage = { type: 'fill_bots' };
    this.ws.send(JSON.stringify(msg));
  }

  stepFrame(
    frameDt: number,
    sampleLocalIntent: (localPlayer: PlayerState, world: WorldState, dt: number) => PlayerInputIntent,
    onEvents: (events: readonly WorldSimEvent[]) => void
  ): void {
    const clampedDt = Math.min(0.1, frameDt);

    // 1. 消费服务器下发事件
    if (this.queuedEvents.length > 0) {
      const batch = this.queuedEvents.splice(0, this.queuedEvents.length);
      onEvents(batch);
    }

    // 未完成房间加入前不提前预测移动，防止连上瞬间回弹
    if (this.status !== 'connected' || !this.ws) {
      this.accumulator = 0;
      return;
    }

    this.accumulator += clampedDt;

    // 2. 每渲染帧采样边沿按键以免漏输入
    const rawIntent = sampleLocalIntent(this.predictedLocal, this.world, clampedDt);
    this.latchInput(rawIntent);

    // 3. 20Hz 固定步长发送输入意图 + 本地预测步进（单帧最多步进 2 帧防卡顿突发爆队列）
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < 2) {
      this.accumulator -= FIXED_DT;
      steps++;
      const tickIntent = this.consumeLatched(rawIntent);

      const msg: ClientMessage = { type: 'input_intent', intent: tickIntent };
      this.ws.send(JSON.stringify(msg));

      this.pendingInputs.push({ seq: tickIntent.seq, intent: tickIntent });
      if (this.pendingInputs.length > 60) {
        this.pendingInputs.shift();
      }

      if (this.predictedLocal.alive) {
        applyLoadoutSwitch(this.world, this.predictedLocal, tickIntent);
        const isMoving = stepPlayerMotionAndTimers(
          this.predictedLocal,
          this.world.covers,
          tickIntent,
          FIXED_DT
        );
        const firedNow = this.stepPredictedFireCosmetic(
          this.predictedLocal,
          this.world.covers,
          tickIntent,
          true
        );
        this.predictedLocal.animState =
          this.predictedLocal.mortarCastTimer > 0
            ? 'mortar_cast'
            : this.predictedLocal.reloading
              ? 'reload'
              : firedNow || this.predictedLocal.fireCooldown > 0
                ? 'fire'
                : isMoving || this.predictedLocal.rollTimer > 0
                  ? 'move'
                  : 'aim';
      }
    }
    if (this.accumulator >= FIXED_DT) {
      this.accumulator = 0;
    }

    // 刷新本帧内新增的本地预测开火视听事件
    if (this.queuedEvents.length > 0) {
      const batch = this.queuedEvents.splice(0, this.queuedEvents.length);
      onEvents(batch);
    }

    // 4. 平滑衰减服务器和解纠偏偏移
    const decay = Math.exp(-clampedDt * 15);
    this.reconcileOffsetX *= decay;
    this.reconcileOffsetZ *= decay;
    if (Math.abs(this.reconcileOffsetX) < 0.003) this.reconcileOffsetX = 0;
    if (Math.abs(this.reconcileOffsetZ) < 0.003) this.reconcileOffsetZ = 0;

    // 4.5 推进最后目击残影衰减倒计时 (1.5s)
    for (const [id, g] of this.lastKnownGhosts.entries()) {
      g.remainingSec -= clampedDt;
      if (g.remainingSec <= 0) {
        this.lastKnownGhosts.delete(id);
      }
    }

    // 5. 更新 world.players：本地玩家应用平滑预测位置，远端玩家应用双快照平滑插值
    const renderSimTime =
      this.latestSnapshotSimTime +
      (performance.now() - this.latestSnapshotRecvMs) / 1000 -
      INTERP_DELAY_SEC;

    for (let i = 0; i < this.world.players.length; i++) {
      const p = this.world.players[i]!;
      if (p.id === this.localPlayerId) {
        const rawX = this.predictedLocal.x + this.reconcileOffsetX;
        const rawZ = this.predictedLocal.z + this.reconcileOffsetZ;
        if (p.alive) {
          resolveCircleArena(
            rawX,
            rawZ,
            PLAYER_RADIUS,
            this.world.covers,
            ARENA_HALF_WIDTH,
            ARENA_HALF_DEPTH,
            _clampPos
          );
          p.x = _clampPos.x;
          p.z = _clampPos.z;
        } else {
          p.x = rawX;
          p.z = rawZ;
        }
        p.vx = this.predictedLocal.vx;
        p.vz = this.predictedLocal.vz;
        p.aimYaw = this.predictedLocal.aimYaw;
        p.animState = this.predictedLocal.animState;
        continue;
      }
      this.interpolateRemotePlayer(p, renderSimTime);
    }
  }

  private stepPredictedFireCosmetic(
    p: PlayerState,
    covers: WorldState['covers'],
    intent: PlayerInputIntent,
    emitEvents: boolean
  ): boolean {
    if (
      !intent.firing ||
      !p.alive ||
      p.reloading ||
      p.mortarCastTimer > 0 ||
      p.rollTimer > 0 ||
      p.ammo <= 0 ||
      p.fireCooldown > 0
    ) {
      return false;
    }
    const spec = WEAPON_SPECS[p.weaponId];
    let firedAny = false;
    let shots = 0;
    while (p.ammo > 0 && p.fireCooldown <= 0 && shots < 3) {
      const subTickDelaySec =
        p.fireCooldown < 0 ? Math.max(0, Math.min(FIXED_DT, FIXED_DT + p.fireCooldown)) : 0;
      p.ammo -= 1;
      p.fireCooldown += spec.fireInterval;
      firedAny = true;
      shots += 1;

      if (emitEvents) {
        const dx = Math.sin(p.aimYaw);
        const dz = Math.cos(p.aimYaw);
        const startX = p.x + dx * 0.55;
        const startZ = p.z + dz * 0.55;
        raycastCovers(startX, startZ, dx, dz, spec.range, covers, 'bullets', _predRayHit);
        this.queuedEvents.push({
          type: 'bullet_fired',
          playerId: p.id,
          team: p.team,
          weaponId: p.weaponId,
          startX,
          startZ,
          endX: startX + dx * _predRayHit.dist,
          endZ: startZ + dz * _predRayHit.dist,
          hitEntityId: null,
          hitCoverId: _predRayHit.hit ? _predRayHit.coverId : null,
          tracerSpeed: spec.tracerSpeed,
          subTickDelaySec,
        });
      }
    }
    return firedAny;
  }

  private interpolateRemotePlayer(target: PlayerState, renderSimTime: number): void {
    if (this.snapshotHistory.length === 0) return;

    let snapA: SnapshotFrame | null = null;
    let snapB: SnapshotFrame | null = null;
    for (let i = 0; i < this.snapshotHistory.length; i++) {
      const s = this.snapshotHistory[i]!;
      if (s.simTime <= renderSimTime) {
        snapA = s;
      } else {
        snapB = s;
        break;
      }
    }

    if (snapA && snapB) {
      const pA = snapA.playersById.get(target.id);
      const pB = snapB.playersById.get(target.id);
      if (pA && pB && snapB.simTime > snapA.simTime) {
        const jumpSq = (pB.x - pA.x) ** 2 + (pB.z - pA.z) ** 2;
        if (jumpSq > 25) {
          target.x = pB.x;
          target.z = pB.z;
          target.aimYaw = pB.aimYaw;
        } else {
          const t = Math.max(
            0,
            Math.min(1, (renderSimTime - snapA.simTime) / (snapB.simTime - snapA.simTime))
          );
          target.x = pA.x + (pB.x - pA.x) * t;
          target.z = pA.z + (pB.z - pA.z) * t;
          if (target.alive) {
            resolveCircleArena(
              target.x,
              target.z,
              PLAYER_RADIUS,
              this.world.covers,
              ARENA_HALF_WIDTH,
              ARENA_HALF_DEPTH,
              _clampPos
            );
            target.x = _clampPos.x;
            target.z = _clampPos.z;
          }
          target.aimYaw = lerpAngle(pA.aimYaw, pB.aimYaw, t);
        }
        return;
      }
    }

    const latest = this.snapshotHistory[this.snapshotHistory.length - 1]!;
    const pLatest = latest.playersById.get(target.id);
    if (pLatest) {
      target.x = pLatest.x;
      target.z = pLatest.z;
      target.aimYaw = pLatest.aimYaw;
    }
  }

  switchMap(mapId: 'freight_yard' | 'oil_depot'): void {
    if (this.status === 'connected' && this.ws) {
      const msg: ClientMessage = { type: 'switch_map', mapId };
      this.ws.send(JSON.stringify(msg));
    }
  }

  reset(): void {
    if (this.status === 'connected' && this.ws) {
      const msg: ClientMessage = { type: 'restart_match' };
      this.ws.send(JSON.stringify(msg));
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }
}
