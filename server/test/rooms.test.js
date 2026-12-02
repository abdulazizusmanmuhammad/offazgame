import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { io as createClient } from "socket.io-client";
import { PlayerStore } from "../src/playerStore.js";
import { createMultiplayerServer } from "../src/server.js";

async function startHarness() {
  const playerStore = new PlayerStore(":memory:");
  const service = createMultiplayerServer({
    playerStore,
    config: {
      host: "127.0.0.1",
      port: 0,
      clientOrigins: ["http://localhost:5173"],
      roomCodeLength: 6,
      playerReconnectGraceMs: 250,
      databasePath: ":memory:",
    },
  });
  await new Promise((resolve, reject) => {
    service.httpServer.once("error", reject);
    service.httpServer.listen(0, "127.0.0.1", resolve);
  });

  const address = service.httpServer.address();
  const url = `http://127.0.0.1:${address.port}`;
  const clients = new Set();

  async function connect() {
    const socket = createClient(url, {
      forceNew: true,
      reconnection: false,
      transports: ["websocket"],
    });
    clients.add(socket);
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    return socket;
  }

  return {
    service,
    clients,
    connect,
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
      if (timeoutError) {
        reject(timeoutError);
        return;
      }
      resolve(response);
    });
  });
}

function waitForRoom(socket, predicate, timeoutMs = 3_000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("room:updated", onUpdate);
      reject(new Error("Timed out waiting for a room update."));
    }, timeoutMs);

    const onUpdate = (room) => {
      if (!predicate(room)) return;
      clearTimeout(timeout);
      socket.off("room:updated", onUpdate);
      resolve(room);
    };

    socket.on("room:updated", onUpdate);
  });
}

test("Socket.IO validates rooms, capacity, host controls, and start events", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const thirdPlayer = await harness.connect();

    const malformedCode = await request(thirdPlayer, "room:join", {
      playerName: "Third",
      roomCode: "not a code",
    });
    assert.equal(malformedCode.ok, false);
    assert.equal(malformedCode.error.code, "INVALID_CODE");

    const invalidGame = await request(host, "room:create", {
      playerName: "Host",
      gameId: "__proto__",
    });
    assert.equal(invalidGame.ok, false);
    assert.equal(invalidGame.error.code, "INVALID_GAME");

    const created = await request(host, "room:create", {
      playerName: "Host",
      gameId: "tic-tac-toe",
    });
    assert.equal(created.ok, true);
    assert.match(created.room.code, /^[A-Z2-9]{6}$/);
    assert.equal(created.room.hostPlayerId, created.session.playerId);
    assert.equal(created.room.players.length, 1);

    const secondRoom = await request(host, "room:create", {
      playerName: "Host",
      gameId: "ludo",
    });
    assert.equal(secondRoom.ok, false);
    assert.equal(secondRoom.error.code, "ALREADY_IN_ROOM");

    const tooEarly = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(tooEarly.ok, false);
    assert.equal(tooEarly.error.code, "NOT_ENOUGH_PLAYERS");

    const roomUpdate = waitForRoom(host, (room) => room.players.length === 2);
    const joined = await request(guest, "room:join", {
      playerName: "Guest",
      roomCode: created.room.code,
    });
    assert.equal(joined.ok, true);
    assert.equal(joined.room.players.length, 2);
    assert.equal((await roomUpdate).players.length, 2);

    const guestStart = await request(guest, "room:start", { roomCode: created.room.code });
    assert.equal(guestStart.ok, false);
    assert.equal(guestStart.error.code, "NOT_HOST");

    const fullRoom = await request(thirdPlayer, "room:join", {
      playerName: "Third",
      roomCode: created.room.code,
    });
    assert.equal(fullRoom.ok, false);
    assert.equal(fullRoom.error.code, "ROOM_FULL");

    const startedEvent = once(guest, "game:started");
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.ok, true);
    assert.equal(started.room.status, "started");
    assert.equal((await startedEvent)[0].gameId, "tic-tac-toe");

    const lateJoin = await request(thirdPlayer, "room:join", {
      playerName: "Late",
      roomCode: created.room.code,
    });
    assert.equal(lateJoin.ok, false);
    assert.equal(lateJoin.error.code, "GAME_ALREADY_STARTED");

    const closedEvent = once(host, "room:closed");
    await request(guest, "room:leave", {});
    await request(host, "room:leave", {});
    assert.equal((await closedEvent)[0].roomCode, created.room.code);
    const expiredRoom = await request(thirdPlayer, "room:join", {
      playerName: "Third",
      roomCode: created.room.code,
    });
    assert.equal(expiredRoom.ok, false);
    assert.equal(expiredRoom.error.code, "ROOM_NOT_FOUND");
  } finally {
    await harness.close();
  }
});

test("disconnections are visible, resumable, and expire with host migration", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await request(host, "room:create", {
      playerName: "Host",
      gameId: "ludo",
    });
    const joined = await request(guest, "room:join", {
      playerName: "Guest",
      roomCode: created.room.code,
    });

    const disconnectedUpdate = waitForRoom(
      host,
      (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "reconnecting"),
    );
    guest.disconnect();
    const disconnectedRoom = await disconnectedUpdate;
    assert.equal(disconnectedRoom.players.length, 2);

    const resumedSocket = await harness.connect();
    const resumed = await request(resumedSocket, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.room.players.length, 2);
    assert.equal(
      resumed.room.players.find((player) => player.id === joined.session.playerId).status,
      "connected",
    );

    const reconnectingHostUpdate = waitForRoom(
      resumedSocket,
      (room) => room.players.some((player) => player.id === created.session.playerId && player.status === "reconnecting"),
    );
    host.disconnect();
    await reconnectingHostUpdate;

    const promotedRoom = await waitForRoom(
      resumedSocket,
      (room) => room.hostPlayerId === joined.session.playerId && room.players.length === 1,
      3_000,
    );
    assert.equal(promotedRoom.players[0].isHost, true);

    const invalidResume = await request(resumedSocket, "room:resume", {
      ...joined.session,
      resumeToken: "invalid-token",
    });
    assert.equal(invalidResume.ok, false);
    assert.equal(invalidResume.error.code, "SESSION_EXPIRED");

    const closedEvent = once(resumedSocket, "room:closed");
    await request(resumedSocket, "room:leave", {});
    assert.equal((await closedEvent)[0].roomCode, created.room.code);
  } finally {
    await harness.close();
  }
});

test("health endpoint reports server readiness", async () => {
  const harness = await startHarness();
  try {
    const address = harness.service.httpServer.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  } finally {
    await harness.close();
  }
});

test("Tic Tac Toe validates moves, synchronizes wins, and starts an agreed rematch", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await request(host, "room:create", {
      playerName: "Host",
      gameId: "tic-tac-toe",
    });
    const joined = await request(guest, "room:join", {
      playerName: "Guest",
      roomCode: created.room.code,
    });
    const started = await request(host, "room:start", { roomCode: created.room.code });

    assert.equal(started.room.game.status, "playing");
    assert.deepEqual(started.room.game.players.map((player) => player.mark), ["X", "O"]);
    assert.equal(started.room.game.currentPlayerId, created.session.playerId);

    const outOfTurn = await request(guest, "game:move", {
      roomCode: created.room.code,
      index: 0,
    });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");

    const invalidSquare = await request(host, "game:move", {
      roomCode: created.room.code,
      index: 9,
    });
    assert.equal(invalidSquare.ok, false);
    assert.equal(invalidSquare.error.code, "INVALID_MOVE");

    const firstUpdate = waitForRoom(guest, (room) => room.game?.moveCount === 1);
    const firstMove = await request(host, "game:move", {
      roomCode: created.room.code,
      index: 0,
    });
    assert.equal(firstMove.ok, true);
    assert.equal((await firstUpdate).game.board[0], "X");

    const occupiedSquare = await request(guest, "game:move", {
      roomCode: created.room.code,
      index: 0,
    });
    assert.equal(occupiedSquare.ok, false);
    assert.equal(occupiedSquare.error.code, "SQUARE_TAKEN");

    await request(guest, "game:move", { roomCode: created.room.code, index: 3 });
    await request(host, "game:move", { roomCode: created.room.code, index: 1 });
    await request(guest, "game:move", { roomCode: created.room.code, index: 4 });
    const winUpdate = waitForRoom(guest, (room) => room.game?.status === "won");
    const won = await request(host, "game:move", { roomCode: created.room.code, index: 2 });
    assert.equal(won.room.game.status, "won");
    assert.equal(won.room.game.winnerPlayerId, created.session.playerId);
    assert.deepEqual(won.room.game.winningLine, [0, 1, 2]);
    assert.equal((await winUpdate).game.winnerPlayerId, created.session.playerId);

    const postGameMove = await request(guest, "game:move", {
      roomCode: created.room.code,
      index: 5,
    });
    assert.equal(postGameMove.ok, false);
    assert.equal(postGameMove.error.code, "GAME_NOT_ACTIVE");

    const firstVote = await request(host, "game:rematch", { roomCode: created.room.code });
    assert.deepEqual(firstVote.room.game.rematchVotes, [created.session.playerId]);
    assert.equal(firstVote.room.game.status, "won");

    const rematchUpdate = waitForRoom(host, (room) => room.game?.status === "playing" && room.game.moveCount === 0);
    const rematch = await request(guest, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.status, "playing");
    assert.deepEqual(rematch.room.game.board, Array(9).fill(null));
    assert.equal(rematch.room.game.currentPlayerId, created.session.playerId);
    assert.equal((await rematchUpdate).game.moveCount, 0);
    assert.equal(joined.ok, true);
  } finally {
    await harness.close();
  }
});

test("Tic Tac Toe state and pending rematch survive a player reconnect", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await request(host, "room:create", {
      playerName: "Host",
      gameId: "tic-tac-toe",
    });
    const joined = await request(guest, "room:join", {
      playerName: "Guest",
      roomCode: created.room.code,
    });
    await request(host, "room:start", { roomCode: created.room.code });

    await request(host, "game:move", { roomCode: created.room.code, index: 0 });
    await request(guest, "game:move", { roomCode: created.room.code, index: 3 });
    await request(host, "game:move", { roomCode: created.room.code, index: 1 });
    await request(guest, "game:move", { roomCode: created.room.code, index: 4 });
    await request(host, "game:move", { roomCode: created.room.code, index: 2 });
    await request(guest, "game:rematch", { roomCode: created.room.code });

    const disconnectedUpdate = waitForRoom(
      host,
      (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "reconnecting"),
    );
    guest.disconnect();
    const disconnectedRoom = await disconnectedUpdate;
    assert.equal(disconnectedRoom.game.status, "won");
    assert.deepEqual(disconnectedRoom.game.board, ["X", "X", "X", "O", "O", null, null, null, null]);

    const waitingForReconnect = await request(host, "game:rematch", { roomCode: created.room.code });
    assert.equal(waitingForReconnect.room.game.status, "won");
    assert.equal(waitingForReconnect.room.game.rematchVotes.length, 2);

    const resumedSocket = await harness.connect();
    const resumedUpdate = waitForRoom(
      resumedSocket,
      (room) => room.game?.status === "playing" && room.game.moveCount === 0,
    );
    const resumed = await request(resumedSocket, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.room.game.board, Array(9).fill(null));
    assert.equal((await resumedUpdate).players.find((player) => player.id === joined.session.playerId).status, "connected");
  } finally {
    await harness.close();
  }
});

test("Connect 4 synchronizes drops, validates turns, and reconnects through a rematch", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await request(host, "room:create", {
      playerName: "Red Player",
      gameId: "connect-4",
    });
    const joined = await request(guest, "room:join", {
      playerName: "Yellow Player",
      roomCode: created.room.code,
    });
    const started = await request(host, "room:start", { roomCode: created.room.code });

    assert.equal(started.room.game.board.length, 42);
    assert.deepEqual(started.room.game.players.map((player) => player.color), ["red", "yellow"]);
    assert.equal(started.room.game.currentPlayerId, created.session.playerId);

    const outOfTurn = await request(guest, "game:move", {
      roomCode: created.room.code,
      column: 0,
    });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");

    const invalidColumn = await request(host, "game:move", {
      roomCode: created.room.code,
      column: 7,
    });
    assert.equal(invalidColumn.ok, false);
    assert.equal(invalidColumn.error.code, "INVALID_MOVE");

    const firstMoveSync = waitForRoom(guest, (room) => room.game?.moveCount === 1);
    const firstMove = await request(host, "game:move", {
      roomCode: created.room.code,
      column: 0,
    });
    assert.equal(firstMove.ok, true);
    assert.equal(firstMove.room.game.lastMove.row, 5);
    assert.equal((await firstMoveSync).game.board[35], "red");

    await request(guest, "game:move", { roomCode: created.room.code, column: 6 });
    await request(host, "game:move", { roomCode: created.room.code, column: 1 });
    await request(guest, "game:move", { roomCode: created.room.code, column: 6 });
    await request(host, "game:move", { roomCode: created.room.code, column: 2 });
    await request(guest, "game:move", { roomCode: created.room.code, column: 5 });

    const winSync = waitForRoom(guest, (room) => room.game?.status === "won");
    const won = await request(host, "game:move", { roomCode: created.room.code, column: 3 });
    assert.equal(won.room.game.status, "won");
    assert.equal(won.room.game.winnerPlayerId, created.session.playerId);
    assert.deepEqual(won.room.game.winningCells, [38, 37, 36, 35]);
    assert.equal(won.room.game.scores[created.session.playerId], 1);
    assert.equal((await winSync).game.scores[created.session.playerId], 1);

    const hostVote = await request(host, "game:rematch", { roomCode: created.room.code });
    assert.deepEqual(hostVote.room.game.rematchVotes, [created.session.playerId]);

    const disconnectedSync = waitForRoom(
      host,
      (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "reconnecting"),
    );
    guest.disconnect();
    const disconnectedRoom = await disconnectedSync;
    assert.equal(disconnectedRoom.game.status, "won");
    assert.equal(disconnectedRoom.game.scores[created.session.playerId], 1);

    const resumedSocket = await harness.connect();
    const reconnectedSync = waitForRoom(
      host,
      (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "connected"),
    );
    const resumed = await request(resumedSocket, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.room.game.board, won.room.game.board);
    assert.deepEqual(resumed.room.game.rematchVotes, [created.session.playerId]);
    await reconnectedSync;

    const rematchSync = waitForRoom(host, (room) => room.game?.status === "playing" && room.game.moveCount === 0);
    const rematch = await request(resumedSocket, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.status, "playing");
    assert.deepEqual(rematch.room.game.board, Array(42).fill(null));
    assert.equal(rematch.room.game.currentPlayerId, created.session.playerId);
    assert.equal(rematch.room.game.scores[created.session.playerId], 1);
    assert.equal((await rematchSync).game.scores[created.session.playerId], 1);
  } finally {
    await harness.close();
  }
});

test("Connect 4 preserves an in-progress board when a player reconnects", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await request(host, "room:create", {
      playerName: "Red Player",
      gameId: "connect-4",
    });
    const joined = await request(guest, "room:join", {
      playerName: "Yellow Player",
      roomCode: created.room.code,
    });
    await request(host, "room:start", { roomCode: created.room.code });
    await request(host, "game:move", { roomCode: created.room.code, column: 2 });

    const disconnectedSync = waitForRoom(
      host,
      (room) => room.players.some((player) => player.id === joined.session.playerId && player.status === "reconnecting"),
    );
    guest.disconnect();
    const disconnectedRoom = await disconnectedSync;
    assert.equal(disconnectedRoom.game.status, "playing");
    assert.equal(disconnectedRoom.game.currentPlayerId, joined.session.playerId);
    assert.equal(disconnectedRoom.game.board[37], "red");

    const resumedSocket = await harness.connect();
    const resumed = await request(resumedSocket, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.room.game.board, disconnectedRoom.game.board);
    assert.equal(resumed.room.game.currentPlayerId, joined.session.playerId);

    const hostMoveSync = waitForRoom(host, (room) => room.game?.moveCount === 2);
    const yellowMove = await request(resumedSocket, "game:move", {
      roomCode: created.room.code,
      column: 2,
    });
    assert.equal(yellowMove.ok, true);
    assert.equal(yellowMove.room.game.board[30], "yellow");
    assert.equal((await hostMoveSync).game.board[30], "yellow");
  } finally {
    await harness.close();
  }
});


test("Socket.IO creates chess rooms, applies validated moves, and broadcasts server state", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await request(host, "room:create", {
      playerName: "White", gameId: "chess", chessTimeControl: "rapid-10", chessIncrementMs: 1000,
    });
    assert.equal(created.ok, true);
    const joined = await request(guest, "room:join", { playerName: "Black", roomCode: created.room.code });
    assert.equal(joined.ok, true);
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.ok, true);
    assert.equal(started.room.game.clock.timeControl.id, "rapid-10");
    assert.equal(started.room.game.clock.incrementMs, 1000);

    const guestUpdate = waitForRoom(guest, (room) => room.game?.moveHistory.length === 1);
    const moved = await request(host, "game:move", { roomCode: created.room.code, action: "move", from: "e2", to: "e4" });
    assert.equal(moved.ok, true);
    assert.equal(moved.room.game.turn, "b");
    assert.equal((await guestUpdate).game.fen, moved.room.game.fen);

    const outOfTurn = await request(host, "game:move", { roomCode: created.room.code, action: "move", from: "e7", to: "e5" });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");
    await request(host, "room:leave", {});
    await request(guest, "room:leave", {});
  } finally {
    await harness.close();
  }
});


test("Chess quick matchmaking pairs distinct sockets and supports cancellation", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    const firstQueued = await request(first, "chess:matchmaking:join", { playerName: "First" });
    assert.deepEqual(firstQueued, { ok: true, queued: true });

    const matchFound = new Promise((resolve) => first.once("chess:matchmaking:found", resolve));
    const paired = await request(second, "chess:matchmaking:join", { playerName: "Second" });
    assert.equal(paired.ok, true);
    assert.equal(paired.queued, false);
    assert.equal(paired.room.gameId, "chess");
    assert.equal(paired.room.game.status, "playing");
    const firstMatch = await matchFound;
    assert.equal(firstMatch.room.code, paired.room.code);
    assert.equal(firstMatch.room.game.fen, paired.room.game.fen);

    const waiting = await harness.connect();
    assert.deepEqual(await request(waiting, "chess:matchmaking:join", { playerName: "Waiting" }), { ok: true, queued: true });
    assert.deepEqual(await request(waiting, "chess:matchmaking:cancel", {}), { ok: true, cancelled: true });
    await request(first, "room:leave", {});
    await request(second, "room:leave", {});
  } finally {
    await harness.close();
  }
});

test("Socket.IO RPS rooms hide locked choices and advance only on server countdowns", async () => {
  const harness = await startHarness();
  try {
    let now = Date.now();
    const timers = [];
    harness.service.roomManager.now = () => now;
    harness.service.roomManager.scheduleTimeout = (callback, delay) => {
      const timer = { callback, delay, cancelled: false, unref() {} };
      timers.push(timer);
      return timer;
    };
    harness.service.roomManager.cancelTimeout = (timer) => { timer.cancelled = true; };
    const host = await harness.connect();
    const guest = await harness.connect();
    const hostAccount = await request(host, "auth:register", { username: "RpsHostAccount", password: "a secure password for RPS" });
    const guestAccount = await request(guest, "auth:register", { username: "RpsGuestAccount", password: "a secure password for RPS" });
    const created = await request(host, "room:create", { playerName: "RpsHost", gameId: "rock-paper-scissors", rpsBestOf: 1, authToken: hostAccount.token });
    const joined = await request(guest, "room:join", { playerName: "RpsGuest", roomCode: created.room.code, authToken: guestAccount.token });
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.room.game.bestOf, 1);
    await request(host, "game:move", { roomCode: created.room.code, action: "ready" });
    const countdown = await request(guest, "game:move", { roomCode: created.room.code, action: "ready" });
    assert.equal(countdown.room.game.phase, "countdown");
    now += 3_000;
    timers.find((timer) => !timer.cancelled).callback();
    await waitForRoom(host, (room) => room.game?.phase === "choosing");
    const firstMove = await request(host, "game:move", { roomCode: created.room.code, action: "choose", choice: "rock" });
    assert.equal(firstMove.room.game.submittedPlayerIds.includes(created.session.playerId), true);
    assert.equal(Object.hasOwn(firstMove.room.game, "selections"), false);
    assert.equal(JSON.stringify(firstMove.room.game).includes("rock"), false);
    const finished = await request(guest, "game:move", { roomCode: created.room.code, action: "choose", choice: "scissors" });
    assert.equal(finished.room.game.status, "won");
    assert.equal(finished.room.game.winnerPlayerId, created.session.playerId);
    assert.equal(finished.room.game.roundHistory[0].choices[joined.session.playerId], "scissors");
    assert.equal(harness.service.playerStore.getWallet(hostAccount.player.id).balance, 50);
    assert.equal(harness.service.playerStore.getWallet(guestAccount.player.id).balance, 0);
    const savedMatch = harness.service.playerStore.getRecentMatches(hostAccount.player.id)[0];
    assert.equal(savedMatch.details.bestOf, 1);
    assert.equal(savedMatch.details.rounds[0].choices[hostAccount.player.id], "rock");
    const firstRematchVote = await request(host, "game:rematch", { roomCode: created.room.code });
    assert.equal(firstRematchVote.room.game.rematchVotes.length, 1);
    const rematch = await request(guest, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.status, "playing");
    assert.equal(rematch.room.game.phase, "ready");
    assert.equal(rematch.room.game.bestOf, 1);
  } finally {
    await harness.close();
  }
});

test("RPS quick matchmaking pairs players and supports queue cancellation", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    const firstQueued = await request(first, "rps:matchmaking:join", { playerName: "RpsQueueOne" });
    assert.equal(firstQueued.queued, true);
    const secondMatch = await request(second, "rps:matchmaking:join", { playerName: "RpsQueueTwo" });
    assert.equal(secondMatch.queued, false);
    assert.equal(secondMatch.room.gameId, "rock-paper-scissors");
    assert.equal(secondMatch.room.status, "started");
    assert.equal(secondMatch.room.game.phase, "ready");

    const third = await harness.connect();
    assert.equal((await request(third, "rps:matchmaking:join", { playerName: "RpsQueueThree" })).queued, true);
    assert.equal((await request(third, "rps:matchmaking:cancel", {})).cancelled, true);
  } finally {
    await harness.close();
  }
});









test("Checkers server enforces turns, survives reconnects, and records secure match rewards", async () => {
  const harness = await startHarness();
  try {
    const redSocket = await harness.connect();
    const blackSocket = await harness.connect();
    const redAccount = await request(redSocket, "auth:register", { username: "CheckersRed", password: "secure checkers password" });
    const blackAccount = await request(blackSocket, "auth:register", { username: "CheckersBlack", password: "secure checkers password" });
    const created = await request(redSocket, "room:create", { playerName: "CheckersRed", gameId: "checkers", authToken: redAccount.token });
    const joined = await request(blackSocket, "room:join", { playerName: "CheckersBlack", roomCode: created.room.code, authToken: blackAccount.token });
    const started = await request(redSocket, "room:start", { roomCode: created.room.code });
    assert.equal(started.room.game.turn, "black");
    assert.equal(started.room.game.players[0].color, "red");
    assert.equal(started.room.game.legalMoves.length, 7);

    const outOfTurn = await request(redSocket, "game:move", { roomCode: created.room.code, action: "move", from: 42, to: 33 });
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.error.code, "NOT_YOUR_TURN");
    const openingMove = await request(blackSocket, "game:move", { roomCode: created.room.code, action: "move", from: 17, to: 24 });
    assert.equal(openingMove.room.game.board[24].color, "black");
    assert.equal(openingMove.room.game.turn, "red");

    const disconnected = waitForRoom(redSocket, (room) => room.players.find((player) => player.id === joined.session.playerId)?.status === "reconnecting");
    blackSocket.disconnect();
    await disconnected;
    const resumedSocket = await harness.connect();
    const resumed = await request(resumedSocket, "room:resume", joined.session);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.room.game.board[24].color, "black");

    const resigned = await request(redSocket, "game:move", { roomCode: created.room.code, action: "resign" });
    assert.equal(resigned.room.game.status, "won");
    assert.equal(resigned.room.game.winnerPlayerId, joined.session.playerId);
    assert.equal(harness.service.playerStore.getWallet(blackAccount.player.id).balance, 50);
    assert.equal(harness.service.playerStore.getWallet(redAccount.player.id).balance, 0);
    assert.equal(harness.service.playerStore.getLeaderboard({ gameId: "checkers" }).entries.find(({ id }) => id === blackAccount.player.id).points, 20);
    const blackRematchVote = await request(resumedSocket, "game:rematch", { roomCode: created.room.code });
    assert.equal(blackRematchVote.room.game.rematchVotes.length, 1);
    const rematch = await request(redSocket, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.status, "playing");
    assert.equal(rematch.room.game.players.find(({ playerId }) => playerId === joined.session.playerId).color, "red");
  } finally {
    await harness.close();
  }
});

test("Checkers quick matchmaking pairs players and supports cancellation", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    assert.equal((await request(first, "checkers:matchmaking:join", { playerName: "CheckerQueueOne" })).queued, true);
    const matched = await request(second, "checkers:matchmaking:join", { playerName: "CheckerQueueTwo" });
    assert.equal(matched.queued, false);
    assert.equal(matched.room.gameId, "checkers");
    assert.equal(matched.room.game.turn, "black");
    const third = await harness.connect();
    assert.equal((await request(third, "checkers:matchmaking:join", { playerName: "CheckerQueueThree" })).queued, true);
    assert.equal((await request(third, "checkers:matchmaking:cancel", {})).cancelled, true);
  } finally {
    await harness.close();
  }
});




test("Battleship room isolates secret fleets, validates setup and attacks, and records rewards once", async () => {
  const harness = await startHarness();
  try {
    const host = await harness.connect();
    const guest = await harness.connect();
    const hostAccount = await request(host, "auth:register", { username: "FleetCaptain", password: "secure battleship password" });
    const guestAccount = await request(guest, "auth:register", { username: "FleetAdmiral", password: "secure battleship password" });
    const created = await request(host, "room:create", { playerName: "FleetCaptain", gameId: "battleship", authToken: hostAccount.token });
    const joined = await request(guest, "room:join", { playerName: "FleetAdmiral", roomCode: created.room.code, authToken: guestAccount.token });
    const started = await request(host, "room:start", { roomCode: created.room.code });
    assert.equal(started.room.game.phase, "placement");
    assert.equal(started.room.game.ownFleet.length, 5);
    assert.equal(started.room.game.ownFleet.every((ship) => ship.cells === null), true);

    const guestUpdate = waitForRoom(guest, (room) => room.game?.players.find(({ playerId }) => playerId === started.room.players[0].id)?.placedShips === 5);
    const placed = await request(host, "game:move", { roomCode: created.room.code, action: "randomize" });
    assert.equal(placed.room.game.ownFleet.reduce((sum, ship) => sum + ship.cells.length, 0), 17);
    const guestView = await guestUpdate;
    assert.equal(guestView.game.ownFleet.every((ship) => ship.cells === null), true);
    assert.equal("fleets" in guestView.game, false);
    assert.equal("cells" in guestView.game.players[0], false);

    await request(host, "game:move", { roomCode: created.room.code, action: "ready" });
    const hostPrivateUpdate = waitForRoom(host, (room) => room.game?.players.find(({ playerId }) => playerId === joined.session.playerId)?.ready);
    await request(guest, "game:move", { roomCode: created.room.code, action: "randomize" });
    const guestReady = await request(guest, "game:move", { roomCode: created.room.code, action: "ready" });
    assert.equal(guestReady.room.game.phase, "battle");
    assert.equal(guestReady.room.game.ownFleet.some((ship) => ship.cells.length), true);
    const hostPrivateView = await hostPrivateUpdate;
    assert.deepEqual(hostPrivateView.game.ownFleet.map((ship) => ship.cells), placed.room.game.ownFleet.map((ship) => ship.cells));
    assert.equal("cells" in hostPrivateView.game.players.find(({ playerId }) => playerId === joined.session.playerId), false);

    const attacked = await request(host, "game:move", { roomCode: created.room.code, action: "attack", coordinate: 0 });
    assert.equal(attacked.ok, true);
    assert.equal(attacked.room.game.ownFleet.some((ship) => ship.cells.length), true);
    assert.equal("fleets" in attacked.room.game, false);
    const loserView = await request(guest, "game:surrender", { roomCode: created.room.code });
    assert.equal(loserView.room.game.status, "won");
    assert.equal(loserView.room.game.winnerPlayerId, created.session.playerId);
    assert.equal(harness.service.playerStore.getWallet(hostAccount.player.id).balance, 50);
    assert.equal(harness.service.playerStore.getWallet(guestAccount.player.id).balance, 0);
    const history = harness.service.playerStore.getRecentMatches(hostAccount.player.id);
    assert.equal(history[0].gameId, "battleship");
    assert.equal(history[0].details.attacks, 1);
    assert.equal(harness.service.playerStore.getLeaderboard({ gameId: "battleship" }).entries.length, 2);
    const firstVote = await request(host, "game:rematch", { roomCode: created.room.code });
    assert.equal(firstVote.room.game.rematchVotes.length, 1);
    const rematch = await request(guest, "game:rematch", { roomCode: created.room.code });
    assert.equal(rematch.room.game.phase, "placement");
    assert.equal(rematch.room.game.ownFleet.every((ship) => ship.cells === null), true);
  } finally {
    await harness.close();
  }
});

test("Battleship quick matchmaking pairs players and supports cancellation", async () => {
  const harness = await startHarness();
  try {
    const first = await harness.connect();
    const second = await harness.connect();
    assert.equal((await request(first, "battleship:matchmaking:join", { playerName: "FleetOne" })).queued, true);
    const matched = await request(second, "battleship:matchmaking:join", { playerName: "FleetTwo" });
    assert.equal(matched.queued, false);
    assert.equal(matched.room.gameId, "battleship");
    assert.equal(matched.room.game.phase, "placement");
    assert.equal(matched.room.game.ownFleet.length, 5);
    const third = await harness.connect();
    assert.equal((await request(third, "battleship:matchmaking:join", { playerName: "FleetThree" })).queued, true);
    assert.equal((await request(third, "battleship:matchmaking:cancel", {})).cancelled, true);
  } finally {
    await harness.close();
  }
});
