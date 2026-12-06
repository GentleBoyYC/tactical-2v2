import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  FIXED_DT,
  TICK_RATE,
  addPlayerToWorld,
  applyLoadoutSwitch,
  canTeamSeeMortarEmplacement,
  canTeamSeePlayer,
  createWorld,
  isPlayerSpottedByTeamBeacons,
  stepPlayerMotionAndTimers,
  stepWorld,
  type CharacterId,
  type MapId,
  type MortarEmplacementState,
  type PlayerInputIntent,
  type PlayerRosterSummary,
  type ServerMessage,
  type SpotterMarkState,
  type TeamId,
  type VisiblePlayerSnapshot,
  type WeaponId,
  type WorldSimEvent,
  type WorldSnapshotMessage,
  type WorldState,
} from '@tactical/shared';
import { BotBrain } from '../ai/BotBrain.js';
import { AntiCheatGuard, type AntiCheatLogEntry } from '../security/AntiCheatGuard.js';

export interface PlayerSession {
  playerId: string;
  playerName: string;
  team: TeamId;
  reconnectToken: string;
  socket: WebSocket | null;
  connected: boolean;
  botTakeover: boolean;
  disconnectedAt: number;
  lastReceivedSeq: number;
  lastAckSeq: number;
  inputQueue: PlayerInputIntent[];
  lastAimYaw: number;
  windowStartMs: number;
  windowConsumedCount: number;
}

interface TeamSnapshotCache {
  visiblePlayers: VisiblePlayerSnapshot[];
  visibleMortarEmps: MortarEmplacementState[];
  teamMarks: SpotterMarkState[];
  visibleEvents: WorldSimEvent[];
}

const ALL_DISCONNECTED_CLEANUP_MS = 35_000;
const MAX_INPUT_QUEUE_LEN = 12;
const MAX_INPUTS_PER_SEC = 24;

/**
 * 权威房间仿真器（20Hz 固定步长，零 Three.js 依赖）：
 * - 阶段4：低开销 2D 掩体视野剔除（每 Tick 仅按队伍计算 1 次可见掩码，从协议层彻底停止向敌方下发盲区真实坐标）
 * - 阶段4：AntiCheatGuard 限流、防重放、非法向量校验与自动踢出
 * - 阶段3：房主一键补齐 2v2 AI Bot 与掉线托管
 */
export class GameRoom {
  readonly world: WorldState;
  readonly sessions = new Map<string, PlayerSession>();
  readonly antiCheat = new AntiCheatGuard();
  hostPlayerId = '';

  private readonly tokenToPlayerId = new Map<string, string>();
  private readonly socketToPlayerId = new Map<WebSocket, string>();
  private readonly intentBuffer = new Map<string, PlayerInputIntent>();
  private readonly botBrain = new BotBrain();

  // 预分配每队缓存，减少 20Hz 广播时的临时数组分配
  private readonly rosterScratch: PlayerRosterSummary[] = [];
  private readonly blueCache: TeamSnapshotCache = {
    visiblePlayers: [],
    visibleMortarEmps: [],
    teamMarks: [],
    visibleEvents: [],
  };
  private readonly redCache: TeamSnapshotCache = {
    visiblePlayers: [],
    visibleMortarEmps: [],
    teamMarks: [],
    visibleEvents: [],
  };
  private readonly visibleIdSetBlue = new Set<string>();
  private readonly visibleIdSetRed = new Set<string>();

  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextTickTargetMs = 0;
  private playerCounter = 1;
  private botCounter = 1;
  private allDisconnectedSince = 0;
  private disposed = false;

  constructor(
    readonly roomId: string,
    private readonly onEmpty?: (roomId: string) => void
  ) {
    this.world = createWorld([]);
    this.startLoop();
  }

  private startLoop(): void {
    const intervalMs = 1000 / TICK_RATE;
    this.nextTickTargetMs = performance.now() + intervalMs;

    const tickFn = () => {
      if (this.disposed) return;

      const now = performance.now();
      let steps = 0;
      while (now >= this.nextTickTargetMs && steps < 3) {
        this.stepTick();
        this.nextTickTargetMs += intervalMs;
        steps++;
      }
      if (this.nextTickTargetMs < now - intervalMs * 4) {
        this.nextTickTargetMs = now + intervalMs;
      }

      const delay = Math.max(1, Math.floor(this.nextTickTargetMs - performance.now()));
      this.timer = setTimeout(tickFn, delay);
    };

    this.timer = setTimeout(tickFn, intervalMs);
  }

  private stepTick(): void {
    const now = Date.now();
    this.intentBuffer.clear();
    const catchUpIntents: Array<{ playerId: string; intent: PlayerInputIntent }> = [];

    let connectedHumanCount = 0;
    for (const s of this.sessions.values()) {
      if (s.connected) connectedHumanCount += 1;
    }

    if (connectedHumanCount > 0) {
      this.allDisconnectedSince = 0;
    } else if (this.sessions.size > 0 || this.world.players.length > 0) {
      if (this.allDisconnectedSince === 0) {
        this.allDisconnectedSince = now;
      } else if (now - this.allDisconnectedSince > ALL_DISCONNECTED_CLEANUP_MS) {
        this.onEmpty?.(this.roomId);
        return;
      }
    }

    for (const s of this.sessions.values()) {
      if (!s.connected) continue;

      if (now - s.windowStartMs >= 1000) {
        s.windowStartMs = now;
        s.windowConsumedCount = 0;
      }

      let mergedFromExtra: PlayerInputIntent | undefined;
      if (s.inputQueue.length >= 3 && s.windowConsumedCount < MAX_INPUTS_PER_SEC) {
        const extra = s.inputQueue.shift();
        if (extra) {
          s.lastAckSeq = extra.seq;
          s.lastAimYaw = extra.aimYaw;
          s.windowConsumedCount += 1;
          catchUpIntents.push({ playerId: s.playerId, intent: extra });
          mergedFromExtra = extra;
        }
      }

      const nextIntent = s.inputQueue.shift();
      if (nextIntent) {
        s.lastAckSeq = nextIntent.seq;
        s.lastAimYaw = nextIntent.aimYaw;
        s.windowConsumedCount += 1;
        if (mergedFromExtra) {
          if (mergedFromExtra.reload) nextIntent.reload = true;
          if (mergedFromExtra.mortarFire) nextIntent.mortarFire = true;
          if (mergedFromExtra.mortarPack) nextIntent.mortarPack = true;
          if (mergedFromExtra.gadgetFire) nextIntent.gadgetFire = true;
        }
        this.intentBuffer.set(s.playerId, nextIntent);
      }
    }

    for (let i = 0; i < this.world.players.length; i++) {
      const p = this.world.players[i]!;
      const session = this.sessions.get(p.id);
      const needsAi = p.isBot || (session !== undefined && !session.connected && session.botTakeover);
      if (needsAi) {
        this.intentBuffer.set(p.id, this.botBrain.decideIntent(this.world, p, FIXED_DT));
      }
    }

    if (this.world.players.length > 0) {
      for (const item of catchUpIntents) {
        const p = this.world.players.find((pl) => pl.id === item.playerId);
        if (p && p.alive) {
          applyLoadoutSwitch(this.world, p, item.intent);
          stepPlayerMotionAndTimers(p, this.world.covers, item.intent, FIXED_DT);
        }
      }
      stepWorld(this.world, this.intentBuffer, FIXED_DT);
      this.broadcastSnapshot();
    }

    if (this.sessions.size === 0 && this.world.players.length === 0) {
      this.onEmpty?.(this.roomId);
    }
  }

  private countTeamPlayers(team: TeamId): number {
    let count = 0;
    for (const p of this.world.players) {
      if (p.team === team) count += 1;
    }
    return count;
  }

  private pickComplementaryCharacter(team: TeamId): CharacterId {
    const teammates = this.world.players.filter((p) => p.team === team);
    const hasSupport = teammates.some((p) => p.characterId === 'support');
    const hasRecon = teammates.some((p) => p.characterId === 'recon');
    if (!hasRecon && hasSupport) return 'recon';
    if (!hasSupport && hasRecon) return 'support';
    if (!hasSupport) return 'support';
    return 'vanguard';
  }

  joinOrReconnect(
    ws: WebSocket,
    opts: {
      playerName: string;
      characterId: CharacterId;
      weaponId: WeaponId;
      reconnectToken?: string;
    }
  ): PlayerSession | { errorCode: string; message: string } {
    if (opts.reconnectToken) {
      const existingId = this.tokenToPlayerId.get(opts.reconnectToken);
      const existingSession = existingId ? this.sessions.get(existingId) : undefined;
      if (existingSession) {
        if (existingSession.socket && existingSession.socket !== ws) {
          this.socketToPlayerId.delete(existingSession.socket);
          try {
            existingSession.socket.close(4001, 'Replaced by reconnected session');
          } catch {
            // ignore
          }
        }
        existingSession.socket = ws;
        existingSession.connected = true;
        existingSession.botTakeover = false;
        existingSession.disconnectedAt = 0;
        existingSession.inputQueue.length = 0;
        this.botBrain.forget(existingSession.playerId);
        this.socketToPlayerId.set(ws, existingSession.playerId);
        if (!this.hostPlayerId) {
          this.hostPlayerId = existingSession.playerId;
        }
        this.sendJoinedAndSnapshot(existingSession);
        return existingSession;
      }
    }

    const blueCount = this.countTeamPlayers('blue');
    const redCount = this.countTeamPlayers('red');
    let team: TeamId = blueCount <= redCount ? 'blue' : 'red';

    if (this.world.players.length >= 4) {
      const blueHumans = this.world.players.filter((p) => p.team === 'blue' && !p.isBot).length;
      const redHumans = this.world.players.filter((p) => p.team === 'red' && !p.isBot).length;
      const preferTeam: TeamId = blueHumans <= redHumans ? 'blue' : 'red';
      const botToReplace =
        this.world.players.find((p) => p.isBot && p.team === preferTeam) ??
        this.world.players.find((p) => p.isBot);
      if (!botToReplace) {
        return { errorCode: 'ROOM_FULL', message: 'Room already has 4 human players' };
      }
      team = botToReplace.team;
      this.botBrain.forget(botToReplace.id);
      const idx = this.world.players.findIndex((p) => p.id === botToReplace.id);
      if (idx !== -1) this.world.players.splice(idx, 1);
    }

    const playerId = `p_${this.roomId}_${this.playerCounter++}`;
    const reconnectToken = crypto.randomBytes(12).toString('hex');
    const cleanName = opts.playerName.trim().slice(0, 20) || `玩家${this.playerCounter - 1}`;

    const player = addPlayerToWorld(this.world, {
      id: playerId,
      name: cleanName,
      team,
      characterId: opts.characterId,
      weaponId: opts.weaponId,
      isBot: false,
    });

    if (!this.hostPlayerId) {
      this.hostPlayerId = playerId;
    }

    const session: PlayerSession = {
      playerId,
      playerName: cleanName,
      team,
      reconnectToken,
      socket: ws,
      connected: true,
      botTakeover: false,
      disconnectedAt: 0,
      lastReceivedSeq: 0,
      lastAckSeq: 0,
      inputQueue: [],
      lastAimYaw: player.aimYaw,
      windowStartMs: Date.now(),
      windowConsumedCount: 0,
    };

    this.sessions.set(playerId, session);
    this.tokenToPlayerId.set(reconnectToken, playerId);
    this.socketToPlayerId.set(ws, playerId);
    this.sendJoinedAndSnapshot(session);
    return session;
  }

  handleAddBot(
    ws: WebSocket,
    requestedTeam?: TeamId,
    requestedChar?: CharacterId
  ): { ok: boolean; reason?: string } {
    const playerId = this.socketToPlayerId.get(ws);
    if (!playerId || playerId !== this.hostPlayerId) {
      this.sendError(ws, 'NOT_HOST', 'Only room host can add bots');
      return { ok: false, reason: 'NOT_HOST' };
    }

    const blueCount = this.countTeamPlayers('blue');
    const redCount = this.countTeamPlayers('red');
    if (blueCount >= 2 && redCount >= 2) {
      return { ok: false, reason: 'ROOM_FULL' };
    }

    let team: TeamId;
    if (requestedTeam && this.countTeamPlayers(requestedTeam) < 2) {
      team = requestedTeam;
    } else {
      team = blueCount <= redCount ? 'blue' : 'red';
    }

    if (this.countTeamPlayers(team) >= 2) {
      return { ok: false, reason: 'TEAM_FULL' };
    }

    const charId = requestedChar ?? this.pickComplementaryCharacter(team);
    const botNum = this.botCounter++;
    const roleTag =
      charId === 'support' ? '炮手' : charId === 'recon' ? '观察' : '突击';
    const teamTag = team === 'blue' ? '蓝' : '红';

    addPlayerToWorld(this.world, {
      id: `bot_${this.roomId}_${botNum}`,
      name: `AI-${roleTag}(${teamTag})`,
      team,
      characterId: charId,
      isBot: true,
    });

    this.broadcastSnapshot();
    return { ok: true };
  }

  handleFillBots(ws: WebSocket): void {
    const playerId = this.socketToPlayerId.get(ws);
    if (!playerId || playerId !== this.hostPlayerId) {
      this.sendError(ws, 'NOT_HOST', 'Only room host can fill bots');
      return;
    }

    while (this.countTeamPlayers('blue') < 2) {
      const res = this.handleAddBot(ws, 'blue');
      if (!res.ok) break;
    }
    while (this.countTeamPlayers('red') < 2) {
      const res = this.handleAddBot(ws, 'red');
      if (!res.ok) break;
    }
  }

  private sendJoinedAndSnapshot(session: PlayerSession): void {
    if (!session.socket || session.socket.readyState !== 1) return;
    const msg: ServerMessage = {
      type: 'joined',
      playerId: session.playerId,
      team: session.team,
      roomId: this.roomId,
      reconnectToken: session.reconnectToken,
      tickRate: TICK_RATE,
      hostPlayerId: this.hostPlayerId,
    };
    session.socket.send(JSON.stringify(msg));
    this.prepareTeamVisibilityCaches();
    session.socket.send(JSON.stringify(this.buildSnapshotForSession(session)));
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    if (ws.readyState !== 1) return;
    const err: ServerMessage = { type: 'error', code, message };
    ws.send(JSON.stringify(err));
  }

  handleInputIntent(ws: WebSocket, intent: PlayerInputIntent): void {
    const playerId = this.socketToPlayerId.get(ws);
    if (!playerId) return;
    const session = this.sessions.get(playerId);
    if (!session) return;

    const check = this.antiCheat.validateIntent(
      this.roomId,
      playerId,
      intent,
      session.lastReceivedSeq,
      session.lastAimYaw
    );

    if (!check.accepted) {
      if (check.kick) {
        this.sendError(ws, 'ANTICHEAT_KICK', check.reason);
        this.handleDisconnect(ws);
        try {
          ws.close(4003, 'Anti-cheat policy violation');
        } catch {
          // ignore
        }
      }
      return;
    }

    const sanitized = check.sanitized;
    session.lastReceivedSeq = sanitized.seq;

    if (session.inputQueue.length >= MAX_INPUT_QUEUE_LEN) {
      const dropped = session.inputQueue.shift();
      if (dropped) {
        if (dropped.reload) sanitized.reload = true;
        if (dropped.mortarFire) sanitized.mortarFire = true;
        if (dropped.mortarPack) sanitized.mortarPack = true;
        if (dropped.gadgetFire) sanitized.gadgetFire = true;
        if (dropped.roll) sanitized.roll = true;
        if (dropped.switchWeapon && !sanitized.switchWeapon) {
          sanitized.switchWeapon = dropped.switchWeapon;
        }
        if (dropped.switchCharacter && !sanitized.switchCharacter) {
          sanitized.switchCharacter = dropped.switchCharacter;
        }
      }
    }

    session.inputQueue.push(sanitized);
  }

  handleSwitchMap(ws: WebSocket, mapId: MapId): void {
    const playerId = this.socketToPlayerId.get(ws);
    if (!playerId || playerId !== this.hostPlayerId) {
      this.sendError(ws, 'NOT_HOST', 'Only room host can switch map');
      return;
    }
    if (mapId !== 'freight_yard' && mapId !== 'oil_depot') return;
    this.handleRestartMatch(mapId);
  }

  handleRestartMatch(nextMapId?: MapId): void {
    const targetMap: MapId = nextMapId ?? this.world.mapId ?? 'freight_yard';
    const preservedPlayers = this.world.players.map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      characterId: p.characterId,
      weaponId: p.weaponId,
      isBot: p.isBot,
    }));
    const fresh = createWorld(preservedPlayers, targetMap);
    this.world.mapId = targetMap;
    this.world.tick = fresh.tick;
    this.world.simTime = fresh.simTime;
    this.world.matchTimeRemaining = fresh.matchTimeRemaining;
    this.world.matchEnded = fresh.matchEnded;
    this.world.winner = fresh.winner;
    this.world.winReason = fresh.winReason;
    this.world.capturePoint = fresh.capturePoint;
    this.world.players = fresh.players;
    this.world.covers = fresh.covers;
    this.world.mortarEmplacements = [];
    this.world.spotterMarks = [];
    this.world.mortars = [];
    this.world.smokes = [];
    this.world.beacons = [];
    this.world.events = [];
    for (const s of this.sessions.values()) {
      s.inputQueue.length = 0;
    }
    this.broadcastSnapshot();
  }

  handleDisconnect(ws: WebSocket): void {
    const playerId = this.socketToPlayerId.get(ws);
    if (!playerId) return;
    this.socketToPlayerId.delete(ws);
    const session = this.sessions.get(playerId);
    if (!session) return;
    session.socket = null;
    session.connected = false;
    session.botTakeover = true;
    session.disconnectedAt = Date.now();
    session.inputQueue.length = 0;
  }

  getSummary(): {
    roomId: string;
    mapId: MapId;
    totalPlayers: number;
    humanCount: number;
    maxHumans: number;
    matchTimeRemaining: number;
    matchEnded: boolean;
  } {
    let humanCount = 0;
    for (const s of this.sessions.values()) {
      if (s.connected) humanCount += 1;
    }
    return {
      roomId: this.roomId,
      mapId: this.world.mapId ?? 'freight_yard',
      totalPlayers: this.world.players.length,
      humanCount,
      maxHumans: 4,
      matchTimeRemaining: Math.round(this.world.matchTimeRemaining),
      matchEnded: this.world.matchEnded,
    };
  }

  getSecurityLogs(): readonly AntiCheatLogEntry[] {
    return this.antiCheat.logs;
  }

  /**
   * 每 Tick 为蓝/红两队各计算一次低开销 2D 掩体视野裁剪结果（零重型网格、复用数组）
   */
  prepareTeamVisibilityCaches(): void {
    this.rosterScratch.length = 0;
    this.blueCache.visiblePlayers.length = 0;
    this.blueCache.visibleMortarEmps.length = 0;
    this.blueCache.teamMarks.length = 0;
    this.blueCache.visibleEvents.length = 0;

    this.redCache.visiblePlayers.length = 0;
    this.redCache.visibleMortarEmps.length = 0;
    this.redCache.teamMarks.length = 0;
    this.redCache.visibleEvents.length = 0;

    this.visibleIdSetBlue.clear();
    this.visibleIdSetRed.clear();

    const players = this.world.players;
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!;
      const pSession = this.sessions.get(p.id);
      const connected = pSession ? pSession.connected : true;
      const botControlled =
        p.isBot || (pSession !== undefined && !pSession.connected && pSession.botTakeover);

      this.rosterScratch.push({
        id: p.id,
        name: p.name,
        team: p.team,
        characterId: p.characterId,
        alive: p.alive,
        eliminated: p.eliminated,
        respawnsLeft: p.respawnsLeft,
        kills: p.kills,
        deaths: p.deaths,
        damageDealt: p.damageDealt,
        shotsFired: p.shotsFired,
        shotsHit: p.shotsHit,
        captureSec: p.captureSec,
        isBot: p.isBot,
        connected,
        botControlled,
      });

      if (canTeamSeePlayer(this.world, 'blue', p)) {
        this.visibleIdSetBlue.add(p.id);
        this.blueCache.visiblePlayers.push({
          ...p,
          visibleToViewer: true,
          connected,
          botControlled,
          spottedByBeacon: isPlayerSpottedByTeamBeacons(this.world, p, 'blue'),
        });
      }

      if (canTeamSeePlayer(this.world, 'red', p)) {
        this.visibleIdSetRed.add(p.id);
        this.redCache.visiblePlayers.push({
          ...p,
          visibleToViewer: true,
          connected,
          botControlled,
          spottedByBeacon: isPlayerSpottedByTeamBeacons(this.world, p, 'red'),
        });
      }
    }

    const emps = this.world.mortarEmplacements;
    for (let i = 0; i < emps.length; i++) {
      const emp = emps[i]!;
      if (canTeamSeeMortarEmplacement(this.world, 'blue', emp)) {
        this.blueCache.visibleMortarEmps.push(emp);
      }
      if (canTeamSeeMortarEmplacement(this.world, 'red', emp)) {
        this.redCache.visibleMortarEmps.push(emp);
      }
    }

    const marks = this.world.spotterMarks;
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i]!;
      if (m.team === 'blue') this.blueCache.teamMarks.push(m);
      else this.redCache.teamMarks.push(m);
    }

    // 对不可见敌方隐藏未暴露位置事件（例如隐藏在掩体后部署阵地/掩体），防事件层面透视
    const events = this.world.events;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.type === 'mortar_deployed') {
        if (ev.emplacement.team === 'blue' || this.visibleIdSetBlue.has(ev.emplacement.ownerId)) {
          this.blueCache.visibleEvents.push(ev);
        }
        if (ev.emplacement.team === 'red' || this.visibleIdSetRed.has(ev.emplacement.ownerId)) {
          this.redCache.visibleEvents.push(ev);
        }
        continue;
      }
      if (ev.type === 'spotter_marked') {
        if (ev.mark.team === 'blue') this.blueCache.visibleEvents.push(ev);
        else this.redCache.visibleEvents.push(ev);
        continue;
      }
      this.blueCache.visibleEvents.push(ev);
      this.redCache.visibleEvents.push(ev);
    }
  }

  buildSnapshotForTeam(team: TeamId, lastAckSeq: number): WorldSnapshotMessage {
    const cache = team === 'blue' ? this.blueCache : this.redCache;
    return {
      type: 'world_snapshot',
      mapId: this.world.mapId ?? 'freight_yard',
      tick: this.world.tick,
      simTime: this.world.simTime,
      matchTimeRemaining: this.world.matchTimeRemaining,
      overtime: this.world.matchTimeRemaining <= 0 && !this.world.matchEnded,
      matchEnded: this.world.matchEnded,
      winner: this.world.winner,
      winReason: this.world.winReason,
      hostPlayerId: this.hostPlayerId,
      lastAckSeq,
      capturePoint: this.world.capturePoint,
      players: cache.visiblePlayers,
      roster: this.rosterScratch,
      covers: this.world.covers,
      mortarEmplacements: cache.visibleMortarEmps,
      spotterMarks: cache.teamMarks,
      mortars: this.world.mortars,
      smokes: this.world.smokes,
      beacons: this.world.beacons,
      events: cache.visibleEvents,
    };
  }

  private buildSnapshotForSession(session: PlayerSession): WorldSnapshotMessage {
    return this.buildSnapshotForTeam(session.team, session.lastAckSeq);
  }

  private broadcastSnapshot(): void {
    this.prepareTeamVisibilityCaches();
    for (const session of this.sessions.values()) {
      if (!session.connected || !session.socket || session.socket.readyState !== 1) {
        continue;
      }
      session.socket.send(JSON.stringify(this.buildSnapshotForSession(session)));
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const s of this.sessions.values()) {
      try {
        s.socket?.close();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
    this.socketToPlayerId.clear();
  }
}
