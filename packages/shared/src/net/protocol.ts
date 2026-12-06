import type {
  CapturePointState,
  CharacterId,
  CoverBox,
  MapId,
  MortarEmplacementState,
  MortarShellState,
  PlayerInputIntent,
  PlayerState,
  ReconBeaconState,
  SmokeCloudState,
  SpotterMarkState,
  TeamId,
  WeaponId,
  WorldSimEvent,
} from '../sim/types.js';

export type ClientMessage =
  | {
      type: 'join_room';
      roomId: string;
      playerName: string;
      characterId: CharacterId;
      weaponId: WeaponId;
      reconnectToken?: string;
    }
  | {
      type: 'add_bot';
      team?: TeamId;
      characterId?: CharacterId;
    }
  | {
      type: 'fill_bots';
    }
  | {
      type: 'start_match';
    }
  | {
      type: 'restart_match';
    }
  | {
      type: 'switch_map';
      mapId: MapId;
    }
  | {
      type: 'input_intent';
      intent: PlayerInputIntent;
    }
  | {
      type: 'ping';
      clientTime: number;
    };

export interface VisiblePlayerSnapshot extends PlayerState {
  /** 阶段4视野剔除标记：若为 false，仅在特殊调试用；正常裁剪后不可见敌人将从数组移除 */
  visibleToViewer: boolean;
  /** 连接状态标记 */
  connected?: boolean;
  /** 是否正由服务端 AI 托管（AI Bot 或掉线托管玩家） */
  botControlled?: boolean;
  /** 阶段3：是否被己方侦察信标点亮 */
  spottedByBeacon?: boolean;
}

export interface PlayerRosterSummary {
  id: string;
  name: string;
  team: TeamId;
  characterId: CharacterId;
  alive: boolean;
  eliminated: boolean;
  respawnsLeft: number;
  kills: number;
  deaths: number;
  damageDealt?: number;
  shotsFired?: number;
  shotsHit?: number;
  captureSec?: number;
  isBot: boolean;
  connected: boolean;
  botControlled: boolean;
}

export interface WorldSnapshotMessage {
  type: 'world_snapshot';
  mapId?: MapId;
  tick: number;
  simTime: number;
  matchTimeRemaining: number;
  overtime?: boolean;
  matchEnded: boolean;
  winner: TeamId | 'draw' | null;
  winReason: 'capture' | 'elimination' | 'timeout' | null;
  hostPlayerId?: string;
  lastAckSeq: number;
  capturePoint: CapturePointState;
  /** 仅包含通过掩体视野检测的可见玩家真实坐标（不可见敌方已从协议层彻底剔除） */
  players: VisiblePlayerSnapshot[];
  /** 不含坐标的脱敏战绩/编制摘要，供比分板与队伍人数显示 */
  roster?: PlayerRosterSummary[];
  covers: CoverBox[];
  mortarEmplacements: MortarEmplacementState[];
  spotterMarks: SpotterMarkState[];
  mortars: MortarShellState[];
  smokes: SmokeCloudState[];
  beacons: ReconBeaconState[];
  events: WorldSimEvent[];
}

export type ServerMessage =
  | {
      type: 'joined';
      playerId: string;
      team: TeamId;
      roomId: string;
      reconnectToken: string;
      tickRate: number;
      hostPlayerId: string;
    }
  | WorldSnapshotMessage
  | {
      type: 'pong';
      clientTime: number;
      serverTime: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };
