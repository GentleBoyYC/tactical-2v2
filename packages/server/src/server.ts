import http from 'node:http';
import { WebSocketServer } from 'ws';
import {
  ARENA_HALF_DEPTH,
  ARENA_HALF_WIDTH,
  TICK_RATE,
  createArenaCovers,
} from '@tactical/shared';
import { RoomManager } from './rooms/RoomManager.js';

export interface TacticalServerInstance {
  port: number;
  roomManager: RoomManager;
  close(): Promise<void>;
}

export function startTacticalServer(port = Number(process.env.PORT ?? 8080)): Promise<TacticalServerInstance> {
  const roomManager = new RoomManager();
  const staticCovers = createArenaCovers();

  const httpServer = http.createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    if (reqPath === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(
        JSON.stringify({
          status: 'ok',
          tickRate: TICK_RATE,
          rooms: roomManager.getRoomCount(),
          players: roomManager.getConnectedPlayerCount(),
        })
      );
      return;
    }
    if (reqPath === '/api/rooms') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          tickRate: TICK_RATE,
          rooms: roomManager.listPublicRooms(),
          quickRoomId: roomManager.findQuickMatchRoomId(),
        })
      );
      return;
    }
    if (reqPath === '/metrics') {
      const mem = process.memoryUsage();
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
      res.end(
        [
          '# HELP tactical_rooms_active Active game rooms in memory',
          '# TYPE tactical_rooms_active gauge',
          `tactical_rooms_active ${roomManager.getRoomCount()}`,
          '# HELP tactical_players_connected Connected human sockets',
          '# TYPE tactical_players_connected gauge',
          `tactical_players_connected ${roomManager.getConnectedPlayerCount()}`,
          '# HELP tactical_memory_rss_bytes Process resident set size in bytes',
          '# TYPE tactical_memory_rss_bytes gauge',
          `tactical_memory_rss_bytes ${mem.rss}`,
          '# HELP tactical_uptime_seconds Process uptime in seconds',
          '# TYPE tactical_uptime_seconds counter',
          `tactical_uptime_seconds ${Math.floor(process.uptime())}`,
        ].join('\n')
      );
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const wss = new WebSocketServer({ server: httpServer, maxPayload: 16 * 1024 });

  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      roomManager.handleMessage(ws, raw.toString());
    });
    ws.on('close', () => {
      roomManager.handleClose(ws);
    });
  });

  return new Promise((resolve) => {
    httpServer.listen(port, () => {
      const addr = httpServer.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(
        `[tactical-server] Authoritative server listening on ws://localhost:${actualPort} (tickRate=${TICK_RATE}Hz, arena=${ARENA_HALF_WIDTH * 2}x${ARENA_HALF_DEPTH * 2}m, covers=${staticCovers.length}, zero-3D-engine)`
      );
      resolve({
        port: actualPort,
        roomManager,
        close: async () => {
          roomManager.disposeAll();
          await new Promise<void>((r) => wss.close(() => r()));
          await new Promise<void>((r) => httpServer.close(() => r()));
        },
      });
    });
  });
}
