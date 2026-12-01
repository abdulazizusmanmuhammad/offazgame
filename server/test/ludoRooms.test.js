import assert from "node:assert/strict";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { RoomManager } from "../src/roomManager.js";
import { createMultiplayerServer } from "../src/server.js";

async function startHarness({ rollDie = () => 6 } = {}) {
  const playerStore = new PlayerStore(":memory:");
  const roomManager = new RoomManager({
    rollDie,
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
    service, roomManager, playerStore, connect,
    async close() {
      for (const socket of clients) socket.disconnect();
      await new Promise((resolve) => service.io.close(resolve));
      playerStore.close();
    },
  };
}

function request(socket, eventName, payload) {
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
      reject(new Error("Timed out waiting for synchronized Ludo state."));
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

test("Ludo synchronizes server dice and moves, reconnects, awards once, and rematches", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const hostAccount = (await request(host, "auth:register", { username: "LudoHost01", password: "correct horse battery" })).player;
    const hostToken = (await request(host, "auth:login", { username: "LudoHost01", password: "correct horse battery" })).token;
    const guestSession = await request(guest, "auth:register", { username: "LudoGuest01", password: "correct horse battery" });
    const created = await request(host, "room:create", { authToken: hostToken, gameId: "ludo" });
    const joined = await request(guest, "room:join", { authToken: guestSession.token, roomCode: created.room.code });
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.room.game.players.length, 2);
    assert.deepEqual(started.room.game.players.map(({ color }) => color), ["red", "yellow"]);
    assert.equal(started.room.game.currentPlayerId, created.session.playerId);

    const outOfTurn = await request(guest, "game:move", { roomCode: created.room.code, action: "roll" });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");

    const rollSync = waitForRoom(guest, (room) => room.game?.turnCount === 1);
    const rolled = await request(host, "game:move", { roomCode: created.room.code, action: "roll", dieValue: 1 });
    assert.equal(rolled.room.game.dieValue, 6, "client-supplied dice are ignored");
    assert.deepEqual(rolled.room.game.legalTokenIndexes, [0, 1, 2, 3]);
    assert.equal((await rollSync).game.dieValue, 6);

    const invalidToken = await request(host, "game:move", { roomCode: created.room.code, action: "move", tokenIndex: 4 });
    assert.equal(invalidToken.ok, false);
    assert.equal(invalidToken.error.code, "INVALID_TOKEN");
    const moveSync = waitForRoom(guest, (room) => room.game?.moveCount === 1);
    const moved = await request(host, "game:move", { roomCode: created.room.code, action: "move", tokenIndex: 0 });
    assert.equal(moved.room.game.players[0].tokens[0], 0);
    assert.equal(moved.room.game.currentPlayerId, created.session.playerId, "a six grants another roll");
    assert.equal((await moveSync).game.players[0].tokens[0], 0);

    const disconnectSync = waitForRoom(host, (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "reconnecting"));
    guest.disconnect();
    const disconnected = await disconnectSync;
    assert.equal(disconnected.game.players.find(({ playerId }) => playerId === joined.session.playerId).tokens[0], -1);
    const resumedSocket = await harness.connect();
    const reconnectSync = waitForRoom(host, (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "connected"));
    const resumed = await request(resumedSocket, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.room.game.players[0].tokens[0], 0);
    await reconnectSync;

    const room = harness.roomManager.rooms.get(created.room.code);
    room.game = {
      ...room.game,
      status: "playing",
      phase: "roll",
      currentPlayerId: created.session.playerId,
      dieValue: null,
      legalTokenIndexes: [],
      winnerPlayerId: null,
      winnerColor: null,
      players: room.game.players.map((player) => ({
        ...player,
        tokens: player.playerId === created.session.playerId ? [58, 58, 58, 52] : [-1, -1, -1, -1],
      })),
    };
    const winSync = waitForRoom(resumedSocket, (updated) => updated.game?.status === "won");
    await request(host, "game:move", { roomCode: created.room.code, action: "roll" });
    const won = await request(host, "game:move", { roomCode: created.room.code, action: "move", tokenIndex: 3 });
    assert.equal(won.room.game.winnerPlayerId, created.session.playerId);
    assert.equal((await winSync).game.status, "won");

    harness.roomManager.recordCompletedMatch(room, room.game);
    assert.equal(harness.playerStore.getWallet(hostAccount.id).balance, 50);
    assert.equal(harness.playerStore.getWallet(guestSession.player.id).balance, 0);
    assert.equal(harness.playerStore.getLeaderboard({ gameId: "ludo" }).entries.find(({ id }) => id === hostAccount.id).points, 20);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);

    await request(host, "game:rematch", { roomCode: created.room.code });
    const rematch = await request(resumedSocket, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.status, "playing");
    assert.deepEqual(rematch.room.game.players[0].tokens, [-1, -1, -1, -1]);
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);

    const abandoned = await request(resumedSocket, "game:surrender", { roomCode: created.room.code });
    assert.equal(abandoned.room.game.status, "abandoned");
    assert.equal(harness.playerStore.db.prepare("SELECT COUNT(*) AS count FROM matches").get().count, 1);
  } finally {
    await harness.close();
  }
});

test("Ludo quick match pairs two real sockets and can be cancelled", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    const firstQueued = await request(first, "ludo:matchmaking:join", { playerName: "QueueOne" });
    assert.equal(firstQueued.queued, true);
    const foundEvent = new Promise((resolve) => first.once("ludo:matchmaking:found", resolve));
    const paired = await request(second, "ludo:matchmaking:join", { playerName: "QueueTwo" });
    assert.equal(paired.queued, false);
    assert.equal(paired.room.gameId, "ludo");
    assert.equal(paired.room.status, "started");
    const found = await foundEvent;
    assert.equal(found.session.playerId, paired.room.game.players[0].playerId);
    assert.deepEqual(new Set(paired.room.game.players.map(({ playerId }) => playerId)).size, 2);

    const third = await harness.connect();
    assert.equal((await request(third, "ludo:matchmaking:join", { playerName: "QueueThree" })).queued, true);
    assert.equal((await request(third, "ludo:matchmaking:cancel", {})).cancelled, true);
  } finally {
    await harness.close();
  }
});
