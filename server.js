'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Xiangqi = require('./public/chess.js');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DATA_FILE = path.join(__dirname, 'data', 'rooms.json');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MAX_BODY_BYTES = 16 * 1024;
const ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const JOIN_CLAIM_GRACE_MS = 5000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function safeHashEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

function validClientToken(token) {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

function generateRoomId(rooms) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    if (!rooms.has(id)) return id;
  }
  throw new Error('暂时无法生成房间号，请稍后重试');
}

function createRoom(id, now, redToken) {
  return {
    id,
    createdAt: now,
    updatedAt: now,
    tokenHashes: { red: hashToken(redToken), black: null },
    phase: 'waiting',
    board: Xiangqi.createInitialBoard(),
    turn: Xiangqi.RED,
    winner: null,
    reason: null,
    lastMove: null,
    history: [],
    revision: 1,
    rematchVotes: [],
    drawOffer: null,
    blackJoinedAt: null,
    blackEverConnected: false,
    _connections: { red: 0, black: 0 },
    _clients: new Set(),
  };
}

function publicState(room) {
  const status = room.phase === 'playing'
    ? Xiangqi.getGameStatus(room.board, room.turn)
    : { check: Xiangqi.inCheck(room.board, room.turn) };

  return {
    roomId: room.id,
    revision: room.revision,
    updatedAt: room.updatedAt,
    game: {
      board: room.board,
      turn: room.turn,
      phase: room.phase,
      winner: room.winner,
      reason: room.reason,
      lastMove: room.lastMove,
      history: room.history,
      drawOffer: room.drawOffer,
      rematchVotes: room.rematchVotes,
      inCheck: status.check,
    },
    players: {
      red: { joined: true, connected: room._connections.red > 0 },
      black: {
        joined: Boolean(room.tokenHashes.black),
        connected: room._connections.black > 0,
      },
    },
  };
}

function securityHeaders(contentType) {
  const headers = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  };
  return headers;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...securityHeaders('application/json; charset=utf-8'),
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  const code = error instanceof HttpError ? error.code : 'INTERNAL_ERROR';
  const message = error instanceof HttpError ? error.message : '服务器开小差了，请稍后再试';
  if (!(error instanceof HttpError)) console.error(error);
  sendJson(res, status, { error: { code, message } });
}

async function readJson(req) {
  const declaredLength = Number(req.headers['content-length'] || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    throw new HttpError(413, 'BODY_TOO_LARGE', '请求内容过大');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'BODY_TOO_LARGE', '请求内容过大');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'INVALID_JSON', '请求内容不是有效的 JSON');
  }
}

function createApp(options = {}) {
  const dataFile = options.dataFile || DEFAULT_DATA_FILE;
  const rooms = new Map();

  if (fs.existsSync(dataFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      if (Array.isArray(saved)) {
        saved.forEach((record) => {
          if (!record || typeof record.id !== 'string' || !record.tokenHashes) return;
          rooms.set(record.id, {
            ...record,
            blackJoinedAt: record.blackJoinedAt || Date.now(),
            blackEverConnected: record.blackEverConnected ?? Boolean(record.tokenHashes.black),
            _connections: { red: 0, black: 0 },
            _clients: new Set(),
          });
        });
      }
    } catch (error) {
      console.error('读取房间数据失败，将使用空数据启动：', error.message);
    }
  }

  function persistRooms() {
    const serializable = Array.from(rooms.values()).map((room) => {
      const { _connections, _clients, ...record } = room;
      return record;
    });
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true });
      const temporary = `${dataFile}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(serializable), 'utf8');
      fs.renameSync(temporary, dataFile);
    } catch (error) {
      console.error('保存房间数据失败：', error.message);
    }
  }

  function broadcast(room) {
    if (!rooms.has(room.id)) return;
    const payload = `event: state\ndata: ${JSON.stringify(publicState(room))}\n\n`;
    for (const client of room._clients) {
      try {
        client.res.write(payload);
      } catch {
        // The close handler will remove stale connections.
      }
    }
  }

  function commit(room) {
    room.revision += 1;
    room.updatedAt = Date.now();
    persistRooms();
    broadcast(room);
  }

  function authenticate(room, token) {
    if (!validClientToken(token)) return null;
    const digest = hashToken(token);
    if (safeHashEqual(room.tokenHashes.red, digest)) return Xiangqi.RED;
    if (safeHashEqual(room.tokenHashes.black, digest)) return Xiangqi.BLACK;
    return null;
  }

  function requireRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) throw new HttpError(404, 'ROOM_NOT_FOUND', '没有找到这个房间，可能已经过期');
    return room;
  }

  function requirePlayer(room, token) {
    const role = authenticate(room, token);
    if (!role) throw new HttpError(401, 'INVALID_TOKEN', '本局身份已失效，请重新进入房间');
    return role;
  }

  function requireCurrentRevision(room, body) {
    if (body.expectedRevision !== undefined && body.expectedRevision !== room.revision) {
      throw new HttpError(409, 'STATE_CHANGED', '棋局已经更新，请按最新局面重新落子');
    }
  }

  function removeClient(room, client) {
    if (!client || !room._clients.delete(client)) return;
    room._connections[client.role] = Math.max(0, room._connections[client.role] - 1);
    broadcast(room);
  }

  async function handleEvents(req, res, room) {
    const token = new URL(req.url, 'http://localhost').searchParams.get('token');
    const role = authenticate(room, token);
    if (!role) throw new HttpError(401, 'INVALID_TOKEN', '本局身份已失效，请重新进入房间');

    res.writeHead(200, {
      ...securityHeaders('text/event-stream; charset=utf-8'),
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');

    const client = { res, role };
    room._clients.add(client);
    room._connections[role] += 1;
    if (role === Xiangqi.BLACK && !room.blackEverConnected) {
      room.blackEverConnected = true;
      persistRooms();
    }
    broadcast(room);

    const close = () => removeClient(room, client);
    req.on('close', close);
    res.on('error', close);
  }

  async function handleApi(req, res, url) {
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, rooms: rooms.size });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rooms') {
      const body = await readJson(req);
      const redToken = validClientToken(body.token) ? body.token : randomToken();
      const roomId = generateRoomId(rooms);
      const room = createRoom(roomId, Date.now(), redToken);
      rooms.set(roomId, room);
      persistRooms();
      sendJson(res, 201, {
        roomId,
        token: redToken,
        color: Xiangqi.RED,
        state: publicState(room),
      });
      return;
    }

    const match = pathname.match(/^\/api\/rooms\/(\d{4})(?:\/(join|move|resign|draw|rematch|events))?$/);
    if (!match) throw new HttpError(404, 'NOT_FOUND', '接口不存在');

    const roomId = match[1].toUpperCase();
    const action = match[2] || '';
    const room = requireRoom(roomId);

    if (req.method === 'GET' && action === 'events') {
      await handleEvents(req, res, room);
      return;
    }

    if (req.method === 'GET' && action === '') {
      const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') || url.searchParams.get('token');
      const role = requirePlayer(room, token);
      sendJson(res, 200, { roomId, color: role, state: publicState(room) });
      return;
    }

    if (req.method !== 'POST' || action === '') throw new HttpError(404, 'NOT_FOUND', '接口不存在');
    const body = await readJson(req);

    if (action === 'join') {
      const suppliedToken = validClientToken(body.token) ? body.token : randomToken();
      if (room.tokenHashes.black) {
        const isSamePlayer = safeHashEqual(room.tokenHashes.black, hashToken(suppliedToken));
        const staleUnconnectedClaim = !room.blackEverConnected && room.history.length === 0 &&
          Date.now() - (room.blackJoinedAt || 0) >= JOIN_CLAIM_GRACE_MS;

        if (!isSamePlayer && !staleUnconnectedClaim) {
          throw new HttpError(409, 'ROOM_FULL', '这个房间已经有两位棋手了');
        }
        if (isSamePlayer) {
          sendJson(res, 200, {
            roomId,
            token: suppliedToken,
            color: Xiangqi.BLACK,
            state: publicState(room),
          });
          return;
        }

        // The previous black claim never reached an open board. Replace that
        // abandoned seat so a failed mobile request cannot fill the room.
        room.tokenHashes.black = hashToken(suppliedToken);
        room.blackJoinedAt = Date.now();
        room.blackEverConnected = false;
        room.updatedAt = Date.now();
        room.revision += 1;
        persistRooms();
        broadcast(room);
        sendJson(res, 200, {
          roomId,
          token: suppliedToken,
          color: Xiangqi.BLACK,
          state: publicState(room),
        });
        return;
      }

      room.tokenHashes.black = hashToken(suppliedToken);
      room.blackJoinedAt = Date.now();
      room.blackEverConnected = false;
      room.phase = 'playing';
      room.turn = Xiangqi.RED;
      room.updatedAt = Date.now();
      room.revision += 1;
      persistRooms();
      broadcast(room);
      sendJson(res, 200, {
        roomId,
        token: suppliedToken,
        color: Xiangqi.BLACK,
        state: publicState(room),
      });
      return;
    }

    const role = requirePlayer(room, body.token);

    if (action === 'move') {
      if (room.phase !== 'playing') {
        throw new HttpError(409, 'GAME_NOT_PLAYING', room.phase === 'waiting' ? '等待另一位棋手加入' : '本局已经结束');
      }
      if (room.turn !== role) throw new HttpError(409, 'NOT_YOUR_TURN', '还没轮到你走棋');
      requireCurrentRevision(room, body);

      const from = { file: Number(body.from?.file), rank: Number(body.from?.rank) };
      const to = { file: Number(body.to?.file), rank: Number(body.to?.rank) };
      const result = Xiangqi.validateMove(room.board, role, from, to);
      if (!result.valid) throw new HttpError(422, 'ILLEGAL_MOVE', result.error);

      const notation = Xiangqi.toNotation(room.board, from, to);
      room.board = result.board;
      room.lastMove = { from, to, color: role, piece: result.piece, captured: result.captured || null };
      room.history.push({
        moveNumber: Math.floor(room.history.length / 2) + 1,
        color: role,
        piece: result.piece,
        captured: result.captured || null,
        from,
        to,
        notation,
      });
      room.drawOffer = null;
      room.rematchVotes = [];

      const status = Xiangqi.getGameStatus(result.board, Xiangqi.opposite(role));
      if (status.phase === 'finished') {
        room.phase = 'finished';
        room.winner = status.winner;
        room.reason = status.reason;
      } else {
        room.turn = Xiangqi.opposite(role);
      }
      commit(room);
      sendJson(res, 200, { color: role, state: publicState(room) });
      return;
    }

    if (action === 'resign') {
      if (room.phase !== 'playing') throw new HttpError(409, 'GAME_NOT_PLAYING', '当前没有正在进行的一局');
      requireCurrentRevision(room, body);
      room.phase = 'finished';
      room.winner = Xiangqi.opposite(role);
      room.reason = 'resignation';
      room.drawOffer = null;
      commit(room);
      sendJson(res, 200, { color: role, state: publicState(room) });
      return;
    }

    if (action === 'draw') {
      if (room.phase !== 'playing') throw new HttpError(409, 'GAME_NOT_PLAYING', '当前没有正在进行的一局');
      requireCurrentRevision(room, body);
      if (body.drawAction === 'offer') {
        if (room.drawOffer) throw new HttpError(409, 'DRAW_PENDING', '已经有一个求和请求');
        room.drawOffer = role;
      } else if (body.drawAction === 'accept' || body.drawAction === 'decline') {
        if (!room.drawOffer) throw new HttpError(409, 'NO_DRAW_OFFER', '对方没有发起求和');
        if (room.drawOffer === role) throw new HttpError(409, 'NOT_OPPONENT', '等待对方回应求和');
        if (body.drawAction === 'accept') {
          room.phase = 'finished';
          room.winner = null;
          room.reason = 'agreement';
        }
        room.drawOffer = null;
      } else {
        throw new HttpError(400, 'INVALID_ACTION', '无效的求和操作');
      }
      commit(room);
      sendJson(res, 200, { color: role, state: publicState(room) });
      return;
    }

    if (action === 'rematch') {
      if (room.phase !== 'finished') throw new HttpError(409, 'GAME_NOT_FINISHED', '本局还没有结束');
      requireCurrentRevision(room, body);
      if (!room.rematchVotes.includes(role)) room.rematchVotes.push(role);
      if (room.rematchVotes.length === 2) {
        room.board = Xiangqi.createInitialBoard();
        room.turn = Xiangqi.RED;
        room.phase = 'playing';
        room.winner = null;
        room.reason = null;
        room.lastMove = null;
        room.history = [];
        room.rematchVotes = [];
        room.drawOffer = null;
      }
      commit(room);
      sendJson(res, 200, { color: role, state: publicState(room) });
      return;
    }

    throw new HttpError(404, 'NOT_FOUND', '接口不存在');
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持该请求方式');
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, 'BAD_PATH', '路径格式不正确');
    }
    if (pathname === '/') pathname = '/index.html';
    const relative = pathname.replace(/^\/+/, '');
    const filePath = path.resolve(PUBLIC_DIR, relative);
    if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
      throw new HttpError(403, 'FORBIDDEN', '不能访问该文件');
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new HttpError(404, 'NOT_FOUND', '页面不存在');
    }
    if (!stat.isFile()) throw new HttpError(404, 'NOT_FOUND', '页面不存在');

    const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    const headers = {
      ...securityHeaders(contentType),
      'Cache-Control': 'no-cache',
      'Content-Length': stat.size,
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(filePath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else serveStatic(req, res, url);
    } catch (error) {
      if (!res.headersSent) sendError(res, error);
      else res.end();
    }
  });

  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const client of room._clients) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          removeClient(room, client);
        }
      }
    }
  }, 20000);
  heartbeat.unref();

  const cleanup = setInterval(() => {
    const cutoff = Date.now() - ROOM_TTL_MS;
    let changed = false;
    for (const [roomId, room] of rooms) {
      if (room.updatedAt < cutoff && room._clients.size === 0) {
        rooms.delete(roomId);
        changed = true;
      }
    }
    if (changed) persistRooms();
  }, 60 * 60 * 1000);
  cleanup.unref();

  server.on('close', () => {
    clearInterval(heartbeat);
    clearInterval(cleanup);
  });

  server.appContext = { rooms, persistRooms };
  return server;
}

if (require.main === module) {
  const server = createApp({
    dataFile: process.env.ROOM_DATA_FILE || DEFAULT_DATA_FILE,
  });
  server.listen(PORT, HOST, () => {
    console.log(`弈友象棋已启动：http://localhost:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
