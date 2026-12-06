import type { WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '@tactical/shared';
import { GameRoom } from './GameRoom.js';

export class RoomManager {
  private readonly rooms = new Map<string, GameRoom>();
  private readonly socketToRoom = new Map<WebSocket, GameRoom>();

  getOrCreateRoom(roomId: string): GameRoom {
    const cleanRoomId = roomId.trim().slice(0, 24) || 'alpha-1';
    let room = this.rooms.get(cleanRoomId);
    if (!room) {
      room = new GameRoom(cleanRoomId, (emptyId) => {
        const target = this.rooms.get(emptyId);
        if (target && target.sessions.size === 0) {
          target.dispose();
          this.rooms.delete(emptyId);
        }
      });
      this.rooms.set(cleanRoomId, room);
    }
    return room;
  }

  handleMessage(ws: WebSocket, rawData: string): void {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(rawData) as ClientMessage;
    } catch {
      this.sendError(ws, 'BAD_JSON', 'Invalid JSON payload');
      return;
    }

    switch (msg.type) {
      case 'ping': {
        const pong: ServerMessage = {
          type: 'pong',
          clientTime: msg.clientTime,
          serverTime: Date.now(),
        };
        ws.send(JSON.stringify(pong));
        break;
      }
      case 'join_room': {
        const prevRoom = this.socketToRoom.get(ws);
        if (prevRoom) {
          prevRoom.handleDisconnect(ws);
        }
        const room = this.getOrCreateRoom(msg.roomId);
        const result = room.joinOrReconnect(ws, {
          playerName: msg.playerName,
          characterId: msg.characterId,
          weaponId: msg.weaponId,
          reconnectToken: msg.reconnectToken,
        });
        if ('errorCode' in result) {
          this.sendError(ws, result.errorCode, result.message);
          return;
        }
        this.socketToRoom.set(ws, room);
        break;
      }
      case 'input_intent': {
        const room = this.socketToRoom.get(ws);
        if (!room) return;
        room.handleInputIntent(ws, msg.intent);
        break;
      }
      case 'add_bot': {
        const room = this.socketToRoom.get(ws);
        if (!room) return;
        room.handleAddBot(ws, msg.team, msg.characterId);
        break;
      }
      case 'fill_bots': {
        const room = this.socketToRoom.get(ws);
        if (!room) return;
        room.handleFillBots(ws);
        break;
      }
      case 'restart_match': {
        const room = this.socketToRoom.get(ws);
        if (!room) return;
        room.handleRestartMatch();
        break;
      }
      case 'switch_map': {
        const room = this.socketToRoom.get(ws);
        if (!room) return;
        room.handleSwitchMap(ws, msg.mapId);
        break;
      }
      default:
        break;
    }
  }

  handleClose(ws: WebSocket): void {
    const room = this.socketToRoom.get(ws);
    if (room) {
      room.handleDisconnect(ws);
      this.socketToRoom.delete(ws);
    }
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getConnectedPlayerCount(): number {
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.getSummary().humanCount;
    }
    return total;
  }

  listPublicRooms(): Array<ReturnType<GameRoom['getSummary']>> {
    const out: Array<ReturnType<GameRoom['getSummary']>> = [];
    for (const room of this.rooms.values()) {
      const summary = room.getSummary();
      if (summary.humanCount > 0 || summary.totalPlayers > 0) {
        out.push(summary);
      }
    }
    out.sort((a, b) => b.humanCount - a.humanCount || a.roomId.localeCompare(b.roomId));
    return out;
  }

  findQuickMatchRoomId(): string {
    for (const room of this.rooms.values()) {
      const s = room.getSummary();
      if (!s.matchEnded && s.humanCount > 0 && s.humanCount < s.maxHumans && s.totalPlayers < 4) {
        return s.roomId;
      }
    }
    for (const room of this.rooms.values()) {
      const s = room.getSummary();
      if (!s.matchEnded && s.humanCount > 0 && s.humanCount < s.maxHumans) {
        return s.roomId;
      }
    }
    const suffix = Math.random().toString(36).slice(2, 6);
    return `match-${suffix}`;
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    const err: ServerMessage = { type: 'error', code, message };
    ws.send(JSON.stringify(err));
  }

  disposeAll(): void {
    for (const room of this.rooms.values()) {
      room.dispose();
    }
    this.rooms.clear();
    this.socketToRoom.clear();
  }
}
