import type {
  CharacterId,
  MapId,
  PlayerInputIntent,
  PlayerRosterSummary,
  PlayerState,
  TeamId,
  WorldSimEvent,
  WorldState,
} from '@tactical/shared';

export interface SessionTelemetry {
  mode: 'local' | 'online';
  status: 'local' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  roomId: string;
  playerId: string;
  team: TeamId;
  hostPlayerId: string;
  isHost: boolean;
  overtime: boolean;
  pingMs: number;
  serverTick: number;
  pendingInputCount: number;
  lastReconcileErrM: number;
  errorMessage?: string;
}

export interface PlayerMetaInfo {
  connected: boolean;
  botControlled: boolean;
  spottedByBeacon: boolean;
}

export interface LastKnownGhostState {
  playerId: string;
  name: string;
  team: TeamId;
  characterId: CharacterId;
  x: number;
  z: number;
  aimYaw: number;
  remainingSec: number;
  durationSec: number;
}

export interface GameSession {
  readonly world: WorldState;
  getLocalPlayer(): PlayerState;
  getPlayerMeta(playerId: string): PlayerMetaInfo | undefined;
  getRoster(): readonly PlayerRosterSummary[];
  getLastKnownGhosts(): readonly LastKnownGhostState[];
  getTelemetry(): SessionTelemetry;
  stepFrame(
    frameDt: number,
    sampleLocalIntent: (localPlayer: PlayerState, world: WorldState, dt: number) => PlayerInputIntent,
    onEvents: (events: readonly WorldSimEvent[]) => void
  ): void;
  addBot?(team?: TeamId, characterId?: CharacterId): void;
  fillBots?(): void;
  switchMap?(mapId: MapId): void;
  reset(): void;
  dispose(): void;
}
