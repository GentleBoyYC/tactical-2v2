import {
  FIXED_DT,
  SPOTTER_CONFIG,
  createWorld,
  dirToYaw,
  isPlayerSpottedByTeamBeacons,
  stepWorld,
  type CharacterId,
  type MapId,
  type PlayerInputIntent,
  type PlayerRosterSummary,
  type PlayerState,
  type WeaponId,
  type WorldSimEvent,
  type WorldState,
} from '@tactical/shared';
import type {
  GameSession,
  LastKnownGhostState,
  PlayerMetaInfo,
  SessionTelemetry,
} from './GameSession.js';

export interface LocalLoopbackConfig {
  playerName?: string;
  characterId?: CharacterId;
  weaponId?: WeaponId;
  mapId?: MapId;
}

/**
 * 阶段 1/2 本地单机练习与双人协同原型会话：
 * 直接复用 packages/shared 的 20Hz 固定步长仿真器 stepWorld()
 */
export class LocalLoopbackSession implements GameSession {
  world: WorldState;
  readonly localPlayerId = 'local_blue_1';
  private activeMapId: MapId;
  private localName: string;
  private localCharacterId: CharacterId;
  private localWeaponId: WeaponId;
  private accumulator = 0;
  private botPatrolPhase = 0;
  private spotterPingCooldown = 1.6;
  private spotTargetIndex = 0;

  constructor(cfg: LocalLoopbackConfig = {}) {
    this.activeMapId = cfg.mapId ?? 'freight_yard';
    this.localName = cfg.playerName || '你 (迫击炮手)';
    this.localCharacterId = cfg.characterId ?? 'support';
    this.localWeaponId = cfg.weaponId ?? 'dmr';
    this.world = this.createInitialWorld();
  }

  private createInitialWorld(): WorldState {
    return createWorld(
      [
        {
          id: 'local_blue_1',
          name: this.localName,
          team: 'blue',
          characterId: this.localCharacterId,
          weaponId: this.localWeaponId,
          x: -11.5,
          z: 0,
        },
        {
          id: 'ally_spotter_blue',
          name: '观察手队友(蓝)',
          team: 'blue',
          characterId: 'recon',
          weaponId: 'smg',
          isBot: true,
          x: -12.5,
          z: -6.0,
        },
        {
          id: 'target_bunker_camper',
          name: '掩体靶位(红)',
          team: 'red',
          characterId: 'support',
          weaponId: 'dmr',
          isBot: true,
          x: 9.2,
          z: -3.8,
        },
        {
          id: 'target_mid_patrol',
          name: '中路巡逻靶(红)',
          team: 'red',
          characterId: 'recon',
          weaponId: 'smg',
          isBot: true,
          x: 5.2,
          z: 2.0,
        },
      ],
      this.activeMapId
    );
  }

  switchMap(mapId: MapId): void {
    this.activeMapId = mapId;
    this.reset();
  }

  reset(): void {
    this.world = this.createInitialWorld();
    this.accumulator = 0;
    this.botPatrolPhase = 0;
    this.spotterPingCooldown = 1.6;
    this.spotTargetIndex = 0;
  }

  getLocalPlayer(): PlayerState {
    return this.world.players[0]!;
  }

  getPlayerMeta(playerId: string): PlayerMetaInfo | undefined {
    const p = this.world.players.find((pl) => pl.id === playerId);
    if (!p) return undefined;
    const localTeam = this.getLocalPlayer().team;
    return {
      connected: true,
      botControlled: p.isBot,
      spottedByBeacon: isPlayerSpottedByTeamBeacons(this.world, p, localTeam),
    };
  }

  getRoster(): readonly PlayerRosterSummary[] {
    return this.world.players.map((p) => ({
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
      connected: true,
      botControlled: p.isBot,
    }));
  }

  getLastKnownGhosts(): readonly LastKnownGhostState[] {
    return [];
  }

  getTelemetry(): SessionTelemetry {
    const local = this.getLocalPlayer();
    return {
      mode: 'local',
      status: 'local',
      roomId: 'training',
      playerId: local.id,
      team: local.team,
      hostPlayerId: local.id,
      isHost: true,
      overtime: this.world.matchTimeRemaining <= 0 && !this.world.matchEnded,
      pingMs: 0,
      serverTick: this.world.tick,
      pendingInputCount: 0,
      lastReconcileErrM: 0,
    };
  }

  dispose(): void {
    // 无外部网络句柄需要清理
  }

  stepFrame(
    frameDt: number,
    sampleLocalIntent: (localPlayer: PlayerState, world: WorldState, dt: number) => PlayerInputIntent,
    onEvents: (events: readonly WorldSimEvent[]) => void
  ): void {
    const clampedDt = Math.min(0.1, frameDt);
    this.accumulator += clampedDt;

    while (this.accumulator >= FIXED_DT) {
      this.accumulator -= FIXED_DT;
      this.botPatrolPhase += FIXED_DT;

      const localPlayer = this.getLocalPlayer();
      const intents = new Map<string, PlayerInputIntent>();
      intents.set(this.localPlayerId, sampleLocalIntent(localPlayer, this.world, FIXED_DT));

      // 蓝方观察手 AI：前压到中北翼高墙边缘侦察，并周期性向迫击炮手报告红方敌情点位
      const spotter = this.world.players[1];
      if (spotter && spotter.alive) {
        const vantageX = -4.0;
        const vantageZ = -7.8 + Math.sin(this.botPatrolPhase * 0.6) * 1.4;
        const dx = vantageX - spotter.x;
        const dz = vantageZ - spotter.z;
        const moveDist = Math.hypot(dx, dz);

        this.spotterPingCooldown -= FIXED_DT;
        let shouldPing = false;
        let pingX = 9.2;
        let pingZ = -3.8;

        const redTargets = this.world.players.filter((p) => p.team === 'red' && p.alive);
        if (redTargets.length > 0 && this.spotterPingCooldown <= 0) {
          const target = redTargets[this.spotTargetIndex % redTargets.length]!;
          this.spotTargetIndex += 1;
          pingX = target.x;
          pingZ = target.z;
          shouldPing = true;
          this.spotterPingCooldown = SPOTTER_CONFIG.cooldown + 1.5;
        }

        intents.set(spotter.id, {
          seq: this.world.tick + 1,
          moveX: moveDist > 0.35 ? dx / moveDist : 0,
          moveZ: moveDist > 0.35 ? dz / moveDist : 0,
          aimYaw: dirToYaw(pingX - spotter.x, pingZ - spotter.z),
          aimTargetX: pingX,
          aimTargetZ: pingZ,
          firing: false,
          reload: false,
          mortarFire: shouldPing,
          gadgetFire: false,
          roll: false,
        });
      }

      // 红方 2 号在据点东侧外缘巡逻（避免无操作时11秒内提前占满据点打断练习）；红方 1 号蹲在东侧高墙碉堡后测试越墙盲炸
      const patrol = this.world.players[3];
      if (patrol && patrol.alive) {
        const targetZ = Math.sin(this.botPatrolPhase * 0.9) * 4.5;
        const moveZ = Math.max(-1, Math.min(1, targetZ - patrol.z));
        intents.set(patrol.id, {
          seq: this.world.tick + 1,
          moveX: 0,
          moveZ: Math.abs(moveZ) > 0.15 ? moveZ : 0,
          aimYaw: dirToYaw(localPlayer.x - patrol.x, localPlayer.z - patrol.z),
          aimTargetX: localPlayer.x,
          aimTargetZ: localPlayer.z,
          firing: false,
          reload: false,
          mortarFire: false,
          gadgetFire: false,
          roll: false,
        });
      }

      stepWorld(this.world, intents, FIXED_DT);
      if (this.world.events.length > 0) {
        onEvents(this.world.events);
      }
    }
  }
}
