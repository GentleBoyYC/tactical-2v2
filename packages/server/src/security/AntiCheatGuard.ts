import type { PlayerInputIntent } from '@tactical/shared';

export type AntiCheatViolationKind =
  | 'RATE_LIMIT'
  | 'REPLAY_SEQ'
  | 'INVALID_INTENT'
  | 'SPEED_VECTOR'
  | 'SEQ_SPOOF_JUMP';

export interface AntiCheatLogEntry {
  timestamp: number;
  roomId: string;
  playerId: string;
  kind: AntiCheatViolationKind;
  anomalyScore: number;
  detail: string;
}

interface PlayerGuardState {
  windowStartMs: number;
  rawPacketsInWindow: number;
  anomalyScore: number;
  lastDecayMs: number;
}

const MAX_RAW_PACKETS_PER_SEC = 42;
const KICK_ANOMALY_THRESHOLD = 15;
const MAX_LOGS_RETAINED = 200;

/**
 * 服务端反作弊守卫：
 * - 包速率限流（防加速/泛洪）
 * - seq 严格单调防重放 & 异常大跳检测
 * - 运动意图合法性校验（丢弃 NaN/Infinity 及极端超限向量）
 * - 异常行为累计积分触发自动踢出并留存审计日志
 */
export class AntiCheatGuard {
  private readonly states = new Map<string, PlayerGuardState>();
  readonly logs: AntiCheatLogEntry[] = [];

  private getState(playerId: string, nowMs: number): PlayerGuardState {
    let st = this.states.get(playerId);
    if (!st) {
      st = {
        windowStartMs: nowMs,
        rawPacketsInWindow: 0,
        anomalyScore: 0,
        lastDecayMs: nowMs,
      };
      this.states.set(playerId, st);
    }
    if (nowMs - st.windowStartMs >= 1000) {
      st.windowStartMs = nowMs;
      st.rawPacketsInWindow = 0;
    }
    if (nowMs - st.lastDecayMs >= 5000) {
      const steps = Math.floor((nowMs - st.lastDecayMs) / 5000);
      st.anomalyScore = Math.max(0, st.anomalyScore - steps);
      st.lastDecayMs = nowMs;
    }
    return st;
  }

  private recordViolation(
    roomId: string,
    playerId: string,
    st: PlayerGuardState,
    kind: AntiCheatViolationKind,
    weight: number,
    detail: string,
    nowMs: number
  ): { accepted: false; kick: boolean; reason: string } {
    st.anomalyScore += weight;
    const entry: AntiCheatLogEntry = {
      timestamp: nowMs,
      roomId,
      playerId,
      kind,
      anomalyScore: st.anomalyScore,
      detail,
    };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS_RETAINED) {
      this.logs.shift();
    }
    const kick = st.anomalyScore >= KICK_ANOMALY_THRESHOLD;
    return {
      accepted: false,
      kick,
      reason: kick ? `Anti-cheat kick (${kind}): ${detail}` : detail,
    };
  }

  validateIntent(
    roomId: string,
    playerId: string,
    intent: PlayerInputIntent,
    lastReceivedSeq: number,
    lastAimYaw: number,
    nowMs = Date.now()
  ):
    | { accepted: true; sanitized: PlayerInputIntent }
    | { accepted: false; kick: boolean; reason: string } {
    const st = this.getState(playerId, nowMs);

    // 1. 原始发包速率限制（正常客户端 20Hz，宽容波动上限 42/s）
    st.rawPacketsInWindow += 1;
    if (st.rawPacketsInWindow > MAX_RAW_PACKETS_PER_SEC) {
      return this.recordViolation(
        roomId,
        playerId,
        st,
        'RATE_LIMIT',
        3,
        `packets=${st.rawPacketsInWindow}/s > ${MAX_RAW_PACKETS_PER_SEC}`,
        nowMs
      );
    }

    // 2. 序列号严格单调递增（防重放与乱序注入）
    if (!Number.isInteger(intent.seq) || intent.seq <= 0 || intent.seq <= lastReceivedSeq) {
      return this.recordViolation(
        roomId,
        playerId,
        st,
        'REPLAY_SEQ',
        2,
        `seq=${intent.seq} <= lastReceivedSeq=${lastReceivedSeq}`,
        nowMs
      );
    }
    if (lastReceivedSeq > 0 && intent.seq - lastReceivedSeq > 250) {
      return this.recordViolation(
        roomId,
        playerId,
        st,
        'SEQ_SPOOF_JUMP',
        4,
        `seq jump ${lastReceivedSeq} -> ${intent.seq}`,
        nowMs
      );
    }

    // 3. 数值有限性校验（防 NaN/Infinity 污染仿真状态）
    if (
      !Number.isFinite(intent.moveX) ||
      !Number.isFinite(intent.moveZ) ||
      !Number.isFinite(intent.aimTargetX) ||
      !Number.isFinite(intent.aimTargetZ)
    ) {
      return this.recordViolation(
        roomId,
        playerId,
        st,
        'INVALID_INTENT',
        4,
        'Non-finite coordinates or movement vector',
        nowMs
      );
    }

    // 4. 恶意超大移动向量检测（正常摇杆/WASD 最大模长为 sqrt(2)≈1.414）
    const moveMag = Math.hypot(intent.moveX, intent.moveZ);
    if (moveMag > 2.2) {
      return this.recordViolation(
        roomId,
        playerId,
        st,
        'SPEED_VECTOR',
        3,
        `moveMag=${moveMag.toFixed(2)} exceeds limit`,
        nowMs
      );
    }

    let mx = intent.moveX;
    let mz = intent.moveZ;
    if (moveMag > 1) {
      mx /= moveMag;
      mz /= moveMag;
    }

    const sanitized: PlayerInputIntent = {
      seq: intent.seq,
      moveX: mx,
      moveZ: mz,
      aimYaw: Number.isFinite(intent.aimYaw) ? intent.aimYaw : lastAimYaw,
      aimTargetX: intent.aimTargetX,
      aimTargetZ: intent.aimTargetZ,
      firing: Boolean(intent.firing),
      reload: Boolean(intent.reload),
      mortarFire: Boolean(intent.mortarFire),
      mortarPack: Boolean(intent.mortarPack),
      gadgetFire: Boolean(intent.gadgetFire),
      roll: Boolean(intent.roll),
      switchWeapon: intent.switchWeapon,
      switchCharacter: intent.switchCharacter,
    };

    return { accepted: true, sanitized };
  }

  forget(playerId: string): void {
    this.states.delete(playerId);
  }
}
