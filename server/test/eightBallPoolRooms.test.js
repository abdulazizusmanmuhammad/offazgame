import assert from "node:assert/strict";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { RoomManager } from "../src/roomManager.js";
import { createMultiplayerServer } from "../src/server.js";

async function startHarness() {
  const playerStore = new PlayerStore(":memory:");
  const roomManager = new RoomManager({
    reconnectGraceMs: 2_000,
    onMatchCompleted: (match) => playerStore.recordCompletedMatch(match),
  });
  const service = createMultiplayerServer({
    playerStore,
    roomManager,
    config: {
      host: "127.0.0.1",
      port: 0,
      clientOrigins: ["http://localhost:5173"],
      roomCodeLength: 6,
      playerReconnectGraceMs: 2_000,
      databasePath: ":memory:",
    },
  });
  await new Promise((resolve, reject) => {
    service.httpServer.once("error", reject);
    service.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${service.httpServer.address().port}`;
  const clients = new Set();
  async function connect() {
    const socket = createClient(url, { forceNew: true, reconnection: false, transports: ["websocket"] });
    clients.add(socket);
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    return socket;
  }
  return {
    service,
    roomManager,
    playerStore,
    connect,
    async close() {
      for (const socket of clients) socket.disconnect();
      await new Promise((resolve) => service.io.close(resolve));
      playerStore.close();
    },
  };
}

function request(socket, eventName, payload = {}) {
  return new Promise((resolve, reject) => {
    socket.timeout(3_000).emit(eventName, payload, (timeoutError, response) => {
      if (timeoutError) reject(timeoutError);
      else resolve(response);
    });
  });
}

function waitForRoom(socket, predicate, timeoutMs = 3_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("room:updated", onUpdate);
      reject(new Error("Timed out waiting for synchronized pool state."));
    }, timeoutMs);
    const onUpdate = (room) => {
      if (!predicate(room)) return;
      clearTimeout(timer);
      socket.off("room:updated", onUpdate);
      resolve(room);
    };
    socket.on("room:updated", onUpdate);
  });
}

function setSimpleLegalTable(room, cue, targetNumber, targetPosition) {
  room.game = {
    ...room.game,
    status: "playing",
    phase: "aiming",
    currentPlayerId: room.game.players[0].playerId,
    ballInHand: false,
    winnerPlayerId: null,
    finishReason: null,
    shotCount: 1,
    players: room.game.players.map((player) => ({ ...player, group: null })),
    balls: room.game.balls.map((ball) => {
      if (ball.kind === "cue") return { ...ball, ...cue, vx: 0, vy: 0, pocketed: false };
      if (ball.number === targetNumber) return { ...ball, ...targetPosition, vx: 0, vy: 0, pocketed: false };
      return { ...ball, vx: 0, vy: 0, pocketed: true };
    }),
    pendingTransition: null,
    animationEndsAt: null,
    lastShot: null,
  };
}

test("Pool shots synchronize, reject illegal turns, reconnect, reward once, and rematch", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const hostRegistered = await request(host, "auth:register", { username: "PoolHost01", password: "correct horse battery" });
    const guestRegistered = await request(guest, "auth:register", { username: "PoolGuest01", password: "correct horse battery" });
    const created = await request(host, "room:create", { authToken: hostRegistered.token, gameId: "8-ball-pool" });
    const joined = await request(guest, "room:join", { authToken: guestRegistered.token, roomCode: created.room.code });
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.room.game.balls.length, 16);
    assert.deepEqual(started.room.game.players.map(({ group }) => group), [null, null]);

    const room = harness.roomManager.rooms.get(created.room.code);
    setSimpleLegalTable(room, { x: 400, y: 180 }, 1, { x: 400, y: 240 });
    const outOfTurn = await request(guest, "game:move", { roomCode: room.code, action: "shot", angle: Math.PI / 2, power: 1 });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");

    const shotSync = waitForRoom(guest, (updated) => updated.game?.shotCount === 2);
    const shot = await request(host, "game:move", {
      roomCode: room.code,
      action: "shot",
      angle: Math.PI / 2,
      power: 1,
      balls: [{ id: "cue", x: 20, y: 20, pocketed: true }],
      winnerPlayerId: guestRegistered.player.id,
      pocketedNumbers: [8],
    });
    assert.equal(shot.ok, true);
    assert.equal(shot.room.game.status, "playing");
    assert.equal(shot.room.game.shotCount, 2);
    assert.equal(shot.room.game.lastShot.firstBallHit, 1);
    assert.equal(shot.room.game.lastShot.foulReason, null);
    const synchronized = await shotSync;
    assert.deepEqual(synchronized.game.balls, shot.room.game.balls);
    assert.deepEqual(synchronized.game.lastShot.frames, shot.room.game.lastShot.frames);
    assert.equal(synchronized.game.winnerPlayerId, null, "client-supplied winner is ignored");

    const movingReject = await request(host, "game:move", { roomCode: room.code, action: "shot", angle: 0, power: 0.5 });
    assert.equal(movingReject.ok, false);
    assert.equal(movingReject.error.code, "BALLS_MOVING");

    const disconnectedUpdate = waitForRoom(host, (updated) => updated.players.some((player) => player.id === joined.session.playerId && player.status === "reconnecting"));
    guest.disconnect();
    await disconnectedUpdate;
    const resumedGuest = await harness.connect();
    const reconnectSync = waitForRoom(host, (updated) => updated.players.some((player) => player.id === joined.session.playerId && player.status === "connected"));
    const resumed = await request(resumedGuest, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.room.game.lastShot.id, shot.room.game.lastShot.id);
    assert.deepEqual(resumed.room.game.lastShot.frames, shot.room.game.lastShot.frames);
    await reconnectSync;

    harness.roomManager.finishPoolShot(room.code, room.game.lastShot.id);
    assert.equal(room.game.phase, "aiming");

    setSimpleLegalTable(room, { x: 500, y: 130 }, 8, { x: 500, y: 80 });
    room.game.players = room.game.players.map((player, index) => ({ ...player, group: index === 0 ? "solids" : "stripes" }));
    room.game.balls = room.game.balls.map((ball) => (
      ball.number > 0 && ball.number < 8 ? { ...ball, pocketed: true } : ball
    ));
    const winSync = waitForRoom(resumedGuest, (updated) => updated.game?.status === "won");
    const won = await request(host, "game:move", {
      roomCode: room.code,
      action: "shot",
      angle: -Math.PI / 2,
      power: 0.5,
      winnerPlayerId: guestRegistered.player.id,
      coins: 999_999,
    });
    assert.equal(won.ok, true);
    assert.equal(won.room.game.status, "won");
    assert.equal(won.room.game.winnerPlayerId, created.session.playerId);
    assert.equal(won.room.game.finishReason, "legal_eight_ball");
    assert.equal((await winSync).game.winnerPlayerId, created.session.playerId);
    assert.equal(harness.playerStore.getWallet(hostRegistered.player.id).balance, 50);
    assert.equal(harness.playerStore.getWallet(guestRegistered.player.id).balance, 0);
    assert.equal(harness.playerStore.getLeaderboard({ gameId: "8-ball-pool" }).entries.find(({ id }) => id === hostRegistered.player.id).points, 20);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM coin_transactions WHERE player_id = ?").get(hostRegistered.player.id).count, 1);

    const duplicate = await request(host, "game:move", { roomCode: room.code, action: "shot", angle: 0, power: 0.5 });
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.error.code, "GAME_NOT_ACTIVE");
    assert.equal(harness.playerStore.getWallet(hostRegistered.player.id).balance, 50);
    harness.roomManager.finishPoolShot(room.code, room.game.lastShot.id);

    await request(host, "game:rematch", { roomCode: room.code });
    const rematch = await request(resumedGuest, "game:rematch", { roomCode: room.code });
    assert.equal(rematch.ok, true);
    assert.equal(rematch.room.game.status, "playing");
    assert.equal(rematch.room.game.balls.length, 16);
    assert.equal(rematch.room.game.shotCount, 0);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);
  } finally {
    await harness.close();
  }
});

test("Pool quick-match pairs two authenticated, distinct players and supports cancellation", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    const third = await harness.connect();
    const firstAccount = await request(first, "auth:register", { username: "QueuePool01", password: "correct horse battery" });
    const secondAccount = await request(second, "auth:register", { username: "QueuePool02", password: "correct horse battery" });
    const thirdAccount = await request(third, "auth:register", { username: "QueuePool03", password: "correct horse battery" });

    const firstQueued = await request(first, "pool:matchmaking:join", { authToken: firstAccount.token });
    assert.equal(firstQueued.ok, true);
    assert.equal(firstQueued.queued, true);
    const foundEvent = new Promise((resolve) => first.once("pool:matchmaking:found", resolve));
    const paired = await request(second, "pool:matchmaking:join", { authToken: secondAccount.token });
    assert.equal(paired.queued, false);
    assert.equal(paired.room.gameId, "8-ball-pool");
    assert.equal(paired.room.status, "started");
    const found = await foundEvent;
    assert.equal(found.session.playerId, paired.room.game.players[0].playerId);
    assert.equal(new Set(paired.room.game.players.map(({ playerId }) => playerId)).size, 2);
    assert.deepEqual(new Set(paired.room.game.players.map(({ playerName }) => playerName)), new Set(["QueuePool01", "QueuePool02"]));

    assert.equal((await request(third, "pool:matchmaking:join", { authToken: thirdAccount.token })).queued, true);
    assert.equal((await request(third, "pool:matchmaking:cancel")).cancelled, true);
  } finally {
    await harness.close();
  }
});
