'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server.js');

const RED_TOKEN = 'a'.repeat(64);
const BLACK_TOKEN = 'b'.repeat(64);
const OTHER_TOKEN = 'c'.repeat(64);

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers: {
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json();
  return { status: response.status, payload, headers: response.headers };
}

function firstSseState(baseUrl, roomId, token) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/api/rooms/${roomId}/events?token=${token}`, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE 返回 ${res.statusCode}`));
        return;
      }
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        const match = buffer.match(/event: state\ndata: (.+)\n\n/);
        if (match) {
          req.destroy();
          resolve(JSON.parse(match[1]));
        }
      });
    });
    req.setTimeout(3000, () => {
      req.destroy();
      reject(new Error('等待 SSE 状态超时'));
    });
    req.on('error', (error) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
  });
}

test('完整双人流程：创建、加入、实时落子、求和、认输、再战与持久化', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyou-xiangqi-'));
  const dataFile = path.join(directory, 'rooms.json');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  let server = createApp({ dataFile });
  let baseUrl = await listen(server);
  t.after(async () => {
    if (server.listening) await close(server);
  });

  const created = await request(baseUrl, '/api/rooms', {
    method: 'POST',
    body: { token: RED_TOKEN },
  });
  assert.equal(created.status, 201);
  assert.equal(created.payload.color, 'red');
  assert.equal(created.payload.state.game.phase, 'waiting');
  const roomId = created.payload.roomId;
  assert.match(roomId, /^\d{4}$/);

  const joined = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: BLACK_TOKEN },
  });
  assert.equal(joined.status, 200);
  assert.equal(joined.payload.color, 'black');
  assert.equal(joined.payload.state.game.phase, 'playing');
  assert.equal(joined.payload.state.revision, 2);

  const joinedAgain = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: BLACK_TOKEN },
  });
  assert.equal(joinedAgain.status, 200);
  assert.equal(joinedAgain.payload.color, 'black');
  assert.equal(joinedAgain.payload.state.revision, joined.payload.state.revision);

  const full = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: OTHER_TOKEN },
  });
  assert.equal(full.status, 409);
  assert.equal(full.payload.error.code, 'ROOM_FULL');

  const streamed = await firstSseState(baseUrl, roomId, RED_TOKEN);
  assert.equal(streamed.players.red.connected, true);
  assert.equal(streamed.players.black.joined, true);

  const fullAfterConnect = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: OTHER_TOKEN },
  });
  assert.equal(fullAfterConnect.status, 409);
  assert.equal(fullAfterConnect.payload.error.code, 'ROOM_FULL');

  let revision = streamed.revision;
  const redMove = await request(baseUrl, `/api/rooms/${roomId}/move`, {
    method: 'POST',
    body: {
      token: RED_TOKEN,
      expectedRevision: revision,
      from: { file: 7, rank: 7 },
      to: { file: 4, rank: 7 },
    },
  });
  assert.equal(redMove.status, 200);
  assert.equal(redMove.payload.state.game.turn, 'black');
  assert.equal(redMove.payload.state.game.history[0].notation, '炮二平五');
  revision = redMove.payload.state.revision;

  const outOfTurn = await request(baseUrl, `/api/rooms/${roomId}/move`, {
    method: 'POST',
    body: {
      token: RED_TOKEN,
      expectedRevision: revision,
      from: { file: 0, rank: 9 },
      to: { file: 0, rank: 8 },
    },
  });
  assert.equal(outOfTurn.status, 409);
  assert.equal(outOfTurn.payload.error.code, 'NOT_YOUR_TURN');

  const illegalMove = await request(baseUrl, `/api/rooms/${roomId}/move`, {
    method: 'POST',
    body: {
      token: BLACK_TOKEN,
      expectedRevision: revision,
      from: { file: 0, rank: 3 },
      to: { file: 0, rank: 2 },
    },
  });
  assert.equal(illegalMove.status, 422);
  assert.equal(illegalMove.payload.error.code, 'ILLEGAL_MOVE');

  const blackMove = await request(baseUrl, `/api/rooms/${roomId}/move`, {
    method: 'POST',
    body: {
      token: BLACK_TOKEN,
      expectedRevision: revision,
      from: { file: 0, rank: 3 },
      to: { file: 0, rank: 4 },
    },
  });
  assert.equal(blackMove.status, 200);
  revision = blackMove.payload.state.revision;

  const offered = await request(baseUrl, `/api/rooms/${roomId}/draw`, {
    method: 'POST',
    body: { token: RED_TOKEN, expectedRevision: revision, drawAction: 'offer' },
  });
  assert.equal(offered.status, 200);
  assert.equal(offered.payload.state.game.drawOffer, 'red');
  revision = offered.payload.state.revision;

  const declined = await request(baseUrl, `/api/rooms/${roomId}/draw`, {
    method: 'POST',
    body: { token: BLACK_TOKEN, expectedRevision: revision, drawAction: 'decline' },
  });
  assert.equal(declined.status, 200);
  assert.equal(declined.payload.state.game.drawOffer, null);
  revision = declined.payload.state.revision;

  const resigned = await request(baseUrl, `/api/rooms/${roomId}/resign`, {
    method: 'POST',
    body: { token: RED_TOKEN, expectedRevision: revision },
  });
  assert.equal(resigned.status, 200);
  assert.equal(resigned.payload.state.game.phase, 'finished');
  assert.equal(resigned.payload.state.game.winner, 'black');
  assert.equal(resigned.payload.state.game.reason, 'resignation');
  revision = resigned.payload.state.revision;

  const redRematch = await request(baseUrl, `/api/rooms/${roomId}/rematch`, {
    method: 'POST',
    body: { token: RED_TOKEN, expectedRevision: revision },
  });
  assert.equal(redRematch.status, 200);
  assert.equal(redRematch.payload.state.game.phase, 'finished');
  assert.deepEqual(redRematch.payload.state.game.rematchVotes, ['red']);
  revision = redRematch.payload.state.revision;

  const blackRematch = await request(baseUrl, `/api/rooms/${roomId}/rematch`, {
    method: 'POST',
    body: { token: BLACK_TOKEN, expectedRevision: revision },
  });
  assert.equal(blackRematch.status, 200);
  assert.equal(blackRematch.payload.state.game.phase, 'playing');
  assert.equal(blackRematch.payload.state.game.history.length, 0);
  assert.equal(blackRematch.payload.state.game.turn, 'red');
  revision = blackRematch.payload.state.revision;

  const persisted = fs.readFileSync(dataFile, 'utf8');
  assert.equal(persisted.includes(RED_TOKEN), false);
  assert.equal(persisted.includes(BLACK_TOKEN), false);

  await close(server);
  server = createApp({ dataFile });
  baseUrl = await listen(server);

  const restored = await request(baseUrl, `/api/rooms/${roomId}`, { token: RED_TOKEN });
  assert.equal(restored.status, 200);
  assert.equal(restored.payload.color, 'red');
  assert.equal(restored.payload.state.revision, revision);
  assert.equal(restored.payload.state.game.phase, 'playing');

  await close(server);
});

test('从未连接到棋盘的黑方占位可在宽限期后被新玩家接管', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyou-xiangqi-claim-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const server = createApp({ dataFile: path.join(directory, 'rooms.json') });
  const baseUrl = await listen(server);
  t.after(async () => {
    if (server.listening) await close(server);
  });

  const created = await request(baseUrl, '/api/rooms', {
    method: 'POST',
    body: { token: RED_TOKEN },
  });
  const roomId = created.payload.roomId;
  const firstJoin = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: BLACK_TOKEN },
  });
  assert.equal(firstJoin.status, 200);

  const immediateOther = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: OTHER_TOKEN },
  });
  assert.equal(immediateOther.status, 409);

  const room = server.appContext.rooms.get(roomId);
  room.blackJoinedAt = Date.now() - 6000;
  const reclaimed = await request(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    body: { token: OTHER_TOKEN },
  });
  assert.equal(reclaimed.status, 200);
  assert.equal(reclaimed.payload.color, 'black');
  assert.equal(reclaimed.payload.state.game.phase, 'playing');

  const oldToken = await request(baseUrl, `/api/rooms/${roomId}`, { token: BLACK_TOKEN });
  assert.equal(oldToken.status, 401);
  const newToken = await request(baseUrl, `/api/rooms/${roomId}`, { token: OTHER_TOKEN });
  assert.equal(newToken.status, 200);
  assert.equal(newToken.payload.color, 'black');

  await close(server);
});

test('静态页面、健康检查和非法身份均按预期响应', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yiyou-xiangqi-static-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const server = createApp({ dataFile: path.join(directory, 'rooms.json') });
  const baseUrl = await listen(server);
  t.after(() => close(server));

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await home.text(), /弈友象棋/);

  const health = await request(baseUrl, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.payload.ok, true);

  const created = await request(baseUrl, '/api/rooms', {
    method: 'POST',
    body: { token: RED_TOKEN },
  });
  const invalid = await request(baseUrl, `/api/rooms/${created.payload.roomId}`, {
    token: OTHER_TOKEN,
  });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.payload.error.code, 'INVALID_TOKEN');

  const traversal = await fetch(`${baseUrl}/..%2Fserver.js`);
  assert.equal(traversal.status, 403);
});
