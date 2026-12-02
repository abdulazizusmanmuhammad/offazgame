import { createServer } from "node:http";
import express from "express";
import { randomUUID } from "node:crypto";
import { Server } from "socket.io";
import { readConfig } from "./config.js";
import { AccountError, PlayerStore } from "./playerStore.js";
import { RoomError, RoomManager } from "./roomManager.js";
import { getShopItem } from "./shopCatalog.js";

const INVITABLE_GAME_IDS = new Set(["tic-tac-toe", "connect-4", "ludo", "snake-and-ladders", "8-ball-pool", "chess", "rock-paper-scissors", "checkers", "battleship", "car-racing"]);

function acknowledge(ack, response) {
  if (typeof ack === "function") ack(response);
}

function registerRequest(socket, eventName, handler) {
  socket.on(eventName, async (payload, ack) => {
    if (typeof ack !== "function") return;
    try {
      const response = await handler(payload, socket);
      acknowledge(ack, { ok: true, ...response });
    } catch (error) {
      if (error instanceof RoomError || error instanceof AccountError) {
        acknowledge(ack, {
          ok: false,
          error: { code: error.code, message: error.message },
        });
        return;
      }

      console.error(`Unhandled error while processing ${eventName}:`, error);
      acknowledge(ack, {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "The server could not complete that request." },
      });
    }
  });
}

function accountFor(socket, playerStore, payload, { required = false } = {}) {
  const token = payload?.authToken;
  const account = playerStore.getAccountForToken(token);
  if (token && !account) {
    throw new AccountError("SESSION_EXPIRED", "Your account session expired. Sign in again.");
  }
  if (required && !account) {
    throw new AccountError("AUTH_REQUIRED", "Sign in to use this feature.");
  }
  return account;
}

function notifySocialUpdate(io, ...playerIds) {
  for (const playerId of playerIds) io.to(`account:${playerId}`).emit("social:updated");
}

function createAuthRateLimiter({ now = Date.now, maxAttempts = 10, windowMs = 60_000 } = {}) {
  const attemptsByAddress = new Map();
  return (socket) => {
    const address = socket.handshake.address || socket.id;
    const currentTime = now();
    let record = attemptsByAddress.get(address);
    if (!record || record.resetAt <= currentTime) {
      record = { count: 0, resetAt: currentTime + windowMs };
      attemptsByAddress.set(address, record);
    }
    if (record.count >= maxAttempts) {
      throw new AccountError("RATE_LIMITED", "Too many sign-in attempts. Wait a minute and try again.");
    }
    record.count += 1;
    if (attemptsByAddress.size > 2_000) {
      for (const [key, attempt] of attemptsByAddress) {
        if (attempt.resetAt <= currentTime) attemptsByAddress.delete(key);
      }
    }
  };
}

export function createMultiplayerServer({ config = readConfig(), playerStore, roomManager } = {}) {
  const store = playerStore ?? new PlayerStore(config.databasePath);
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: config.clientOrigins,
      methods: ["GET", "POST"],
    },
    pingInterval: 25_000,
    pingTimeout: 20_000,
  });
  const rooms = roomManager ?? new RoomManager({
    codeLength: config.roomCodeLength,
    reconnectGraceMs: config.playerReconnectGraceMs,
    onMatchCompleted: (match) => store.recordCompletedMatch(match),
  });
  const checkAuthRateLimit = createAuthRateLimiter();
  const onlineAccounts = new Map();
  const pendingGameInvitations = new Map();
  const ludoMatchmakingQueue = new Map();
  const poolMatchmakingQueue = new Map();
  const chessMatchmakingQueue = new Map();
  const rpsMatchmakingQueue = new Map();
  const checkersMatchmakingQueue = new Map();
  const battleshipMatchmakingQueue = new Map();
  const racingMatchmakingQueue = new Map();
  const snakesMatchmakingQueue = new Map();
  const roomEmojiCooldowns = new Map();
  const invitationLifetimeMs = 5 * 60_000;

  const presenceFor = (playerId) => {
    const online = (onlineAccounts.get(playerId)?.size ?? 0) > 0;
    return {
      online,
      lastSeenAt: online ? null : store.getLastSeen(playerId),
      activity: rooms.getAccountActivity(playerId),
    };
  };

  const publishPresence = (playerId, online) => {
    const presence = { playerId, ...presenceFor(playerId), online };
    for (const relatedPlayerId of store.getRelatedPlayerIds(playerId)) {
      io.to(`account:${relatedPlayerId}`).emit("presence:updated", presence);
    }
  };

  const detachAccount = (socket) => {
    const playerId = socket.data.accountId;
    if (!playerId) return;
    socket.data.accountId = null;
    void socket.leave(`account:${playerId}`);
    const sockets = onlineAccounts.get(playerId);
    sockets?.delete(socket.id);
    if (sockets?.size) return;
    onlineAccounts.delete(playerId);
    store.updateLastSeen(playerId);
    publishPresence(playerId, false);
  };

  const attachAccount = (socket, account) => {
    if (socket.data.accountId && socket.data.accountId !== account.id) detachAccount(socket);
    const wasOnline = (onlineAccounts.get(account.id)?.size ?? 0) > 0;
    socket.data.accountId = account.id;
    void socket.join(`account:${account.id}`);
    if (!onlineAccounts.has(account.id)) onlineAccounts.set(account.id, new Set());
    onlineAccounts.get(account.id).add(socket.id);
    if (!wasOnline) publishPresence(account.id, true);
  };

  const authenticatedAccountFor = (socket, payload, options = {}) => {
    const account = accountFor(socket, store, payload, options);
    if (account) attachAccount(socket, account);
    return account;
  };

  const decorateContacts = (contacts) => Object.fromEntries(
    Object.entries(contacts).map(([group, players]) => [group, players.map((player) => ({
      ...player,
      ...presenceFor(player.id ?? player.playerId),
    }))]),
  );

  const cleanupInvitations = () => {
    const now = Date.now();
    for (const [invitationId, invitation] of pendingGameInvitations) {
      if (invitation.expiresAt > now) continue;
      pendingGameInvitations.delete(invitationId);
      io.to(`account:${invitation.toPlayerId}`).emit("game:invitation:closed", { invitationId, reason: "expired" });
      io.to(`account:${invitation.fromPlayerId}`).emit("game:invitation:status", { invitationId, status: "expired" });
    }
  };

  const invitationsFor = (playerId) => {
    cleanupInvitations();
    return [...pendingGameInvitations.values()]
      .filter((invitation) => invitation.toPlayerId === playerId)
      .map((invitation) => ({
        invitationId: invitation.invitationId,
        fromPlayerId: invitation.fromPlayerId,
        fromUsername: invitation.fromUsername,
        gameId: invitation.gameId,
        gameName: invitation.gameName,
        roomCode: invitation.roomCode,
        createdAt: invitation.createdAt,
        expiresAt: invitation.expiresAt,
      }));
  };

  app.get("/health", (_request, response) => {
    response.status(200).json({ status: "ok" });
  });

  rooms.on("roomUpdated", ({ roomCode, room, playerUpdates = [] }) => {
    if (room.gameId === "battleship") {
      for (const update of playerUpdates) io.to(update.socketId).emit("room:updated", update.room);
      return;
    }
    io.to(roomCode).emit("room:updated", room);
  });
  rooms.on("roomClosed", ({ roomCode }) => {
    io.to(roomCode).emit("room:closed", { roomCode });
  });
  rooms.on("gameStarted", ({ roomCode, room }) => {
    if (room.gameId === "battleship") return;
    io.to(roomCode).emit("game:started", room);
  });
  rooms.on("matchCompleted", ({ gameId, participants }) => {
    io.emit("leaderboard:updated", { gameId });
    io.emit("coins:leaderboard:updated");
    for (const playerId of participants) {
      io.to(`account:${playerId}`).emit("wallet:updated", store.getWallet(playerId));
      io.to(`account:${playerId}`).emit("social:updated");
      io.to(`account:${playerId}`).emit("shop:updated");
    }
  });

  io.on("connection", (socket) => {
    registerRequest(socket, "auth:register", async (payload, currentSocket) => {
      checkAuthRateLimit(currentSocket);
      const session = store.createAccount(payload);
      attachAccount(currentSocket, session.player);
      return session;
    });

    registerRequest(socket, "auth:login", async (payload, currentSocket) => {
      checkAuthRateLimit(currentSocket);
      const session = store.login(payload);
      attachAccount(currentSocket, session.player);
      return session;
    });

    registerRequest(socket, "auth:me", (payload, currentSocket) => ({
      player: authenticatedAccountFor(currentSocket, payload),
    }));

    registerRequest(socket, "auth:logout", async (payload, currentSocket) => {
      const account = accountFor(currentSocket, store, payload);
      store.logout(payload?.authToken);
      if (account) detachAccount(currentSocket);
      return { loggedOut: true };
    });

    registerRequest(socket, "room:create", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const result = rooms.createRoom(currentSocket.id, {
        playerName: account?.username ?? payload?.playerName,
        gameId: payload?.gameId,
        accountId: account?.id ?? null,
        avatarUrl: account?.avatarUrl ?? null,
        customization: account?.customization ?? {},
        chessTimeControl: payload?.chessTimeControl,
        chessIncrementMs: payload?.chessIncrementMs,
        rpsBestOf: payload?.rpsBestOf,
        raceTrack: payload?.raceTrack,
        raceLaps: payload?.raceLaps,
        raceCollisions: payload?.raceCollisions,
        raceNitro: payload?.raceNitro,
      });
      await currentSocket.join(result.room.code);
      rooms.notifyRoomUpdated(result.room.code);
      return result;
    });

    registerRequest(socket, "room:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const result = rooms.joinRoom(currentSocket.id, {
        roomCode: payload?.roomCode,
        playerName: account?.username ?? payload?.playerName,
        accountId: account?.id ?? null,
        avatarUrl: account?.avatarUrl ?? null,
        customization: account?.customization ?? {},
      });
      await currentSocket.join(result.room.code);
      rooms.notifyRoomUpdated(result.room.code);
      return result;
    });

    registerRequest(socket, "room:resume", async (payload, currentSocket) => {
      const result = rooms.resumeRoom(currentSocket.id, payload);
      await currentSocket.join(result.room.code);
      if (result.replacedSocketId) {
        io.sockets.sockets.get(result.replacedSocketId)?.disconnect(true);
      }
      rooms.notifyRoomUpdated(result.room.code);
      const { replacedSocketId: _replacedSocketId, ...sessionResult } = result;
      return sessionResult;
    });

    registerRequest(socket, "room:start", (payload, currentSocket) => ({
      room: rooms.startRoom(currentSocket.id, payload?.roomCode),
    }));

    registerRequest(socket, "racing:configure", (payload, currentSocket) => ({
      room: rooms.configureRacingRoom(currentSocket.id, payload),
    }));

    registerRequest(socket, "racing:ready", (payload, currentSocket) => ({
      room: rooms.setRacingReady(currentSocket.id, payload),
    }));

    registerRequest(socket, "game:move", (payload, currentSocket) => ({
      room: rooms.moveGame(currentSocket.id, payload),
    }));

    registerRequest(socket, "game:rematch", (payload, currentSocket) => ({
      room: rooms.requestGameRematch(currentSocket.id, payload),
    }));

    registerRequest(socket, "game:surrender", (payload, currentSocket) => ({
      room: rooms.surrenderGame(currentSocket.id, payload),
    }));

    registerRequest(socket, "ludo:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (payload?.playerName?.trim() || `Guest-${currentSocket.id.slice(0, 5)}`);
      const waitingPlayers = [...ludoMatchmakingQueue.values()]
        .filter((candidate) => candidate.socketId !== currentSocket.id
          && (!account?.id || candidate.accountId !== account.id)
          && io.sockets.sockets.has(candidate.socketId));
      if (!waitingPlayers.length) {
        ludoMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id,
          accountId: account?.id ?? null,
          playerName,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        return { queued: true };
      }

      const queued = waitingPlayers[0];
      ludoMatchmakingQueue.delete(queued.socketId);
      const waitingSocket = io.sockets.sockets.get(queued.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(queued.socketId, {
          playerName: queued.playerName,
          gameId: "ludo",
          accountId: queued.accountId,
          avatarUrl: queued.avatarUrl,
          customization: queued.customization,
        });
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code,
          playerName: queued.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
            ? `${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
            : playerName,
          accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("ludo:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room, session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(queued.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) ludoMatchmakingQueue.set(queued.socketId, queued);
        ludoMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id,
          accountId: account?.id ?? null,
          playerName,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "ludo:matchmaking:cancel", () => ({
      cancelled: ludoMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "pool:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : `Player-${currentSocket.id.slice(0, 5)}`);
      const waitingPlayers = [...poolMatchmakingQueue.values()].filter((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waitingPlayers.length) {
        poolMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id,
          accountId: account?.id ?? null,
          playerName,
          avatarUrl: account?.avatarUrl ?? null,
        });
        return { queued: true };
      }

      const queued = waitingPlayers[0];
      poolMatchmakingQueue.delete(queued.socketId);
      const waitingSocket = io.sockets.sockets.get(queued.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(queued.socketId, {
          playerName: queued.playerName,
          gameId: "8-ball-pool",
          accountId: queued.accountId,
          avatarUrl: queued.avatarUrl,
          customization: queued.customization,
        });
        const joinName = queued.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? `${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code,
          playerName: joinName,
          accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("pool:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room, session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(queued.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) poolMatchmakingQueue.set(queued.socketId, queued);
        poolMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id,
          accountId: account?.id ?? null,
          playerName,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "pool:matchmaking:cancel", () => ({
      cancelled: poolMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "chess:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : `Player-${currentSocket.id.slice(0, 5)}`);
      const waiting = [...chessMatchmakingQueue.values()].find((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waiting) {
        chessMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        return { queued: true };
      }

      chessMatchmakingQueue.delete(waiting.socketId);
      const waitingSocket = io.sockets.sockets.get(waiting.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(waiting.socketId, {
          playerName: waiting.playerName, gameId: "chess", accountId: waiting.accountId,
          avatarUrl: waiting.avatarUrl, customization: waiting.customization,
        });
        const joinName = waiting.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? `Player-${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code, playerName: joinName, accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("chess:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room, session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(waiting.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) chessMatchmakingQueue.set(waiting.socketId, waiting);
        chessMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "chess:matchmaking:cancel", () => ({
      cancelled: chessMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "checkers:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : `Player-${currentSocket.id.slice(0, 5)}`);
      const waiting = [...checkersMatchmakingQueue.values()].find((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waiting) {
        checkersMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        return { queued: true };
      }

      checkersMatchmakingQueue.delete(waiting.socketId);
      const waitingSocket = io.sockets.sockets.get(waiting.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(waiting.socketId, {
          playerName: waiting.playerName, gameId: "checkers", accountId: waiting.accountId,
          avatarUrl: waiting.avatarUrl, customization: waiting.customization,
        });
        const joinName = waiting.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? `Player-${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code, playerName: joinName, accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("checkers:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room, session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(waiting.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) checkersMatchmakingQueue.set(waiting.socketId, waiting);
        checkersMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "checkers:matchmaking:cancel", () => ({
      cancelled: checkersMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "battleship:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : `Player-${currentSocket.id.slice(0, 5)}`);
      const waiting = [...battleshipMatchmakingQueue.values()].find((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waiting) {
        battleshipMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        return { queued: true };
      }

      battleshipMatchmakingQueue.delete(waiting.socketId);
      const waitingSocket = io.sockets.sockets.get(waiting.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(waiting.socketId, {
          playerName: waiting.playerName, gameId: "battleship", accountId: waiting.accountId,
          avatarUrl: waiting.avatarUrl, customization: waiting.customization,
        });
        const joinName = waiting.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? `Player-${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code, playerName: joinName, accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("battleship:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room: rooms.getRoomForPlayer(created.room.code, joined.session.playerId), session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(waiting.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) battleshipMatchmakingQueue.set(waiting.socketId, waiting);
        battleshipMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "battleship:matchmaking:cancel", () => ({
      cancelled: battleshipMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "racing:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : "Player-" + currentSocket.id.slice(0, 5));
      const waiting = [...racingMatchmakingQueue.values()].find((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waiting) {
        racingMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        return { queued: true };
      }

      racingMatchmakingQueue.delete(waiting.socketId);
      const waitingSocket = io.sockets.sockets.get(waiting.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(waitingSocket.id, {
          playerName: waiting.playerName, gameId: "car-racing", accountId: waiting.accountId,
          avatarUrl: waiting.avatarUrl, customization: waiting.customization,
        });
        const joinName = waiting.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? "Player-" + playerName.slice(0, 18) + "-" + currentSocket.id.slice(0, 4)
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code, playerName: joinName, accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        rooms.setRacingReady(waitingSocket.id, { roomCode: created.room.code, ready: true });
        rooms.setRacingReady(currentSocket.id, { roomCode: created.room.code, ready: true });
        rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("racing:matchmaking:found", {
          room: rooms.getRoomForPlayer(created.room.code, created.session.playerId),
          session: created.session,
        });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room: rooms.getRoomForPlayer(created.room.code, joined.session.playerId), session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(waitingSocket.id);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) racingMatchmakingQueue.set(waiting.socketId, waiting);
        racingMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "racing:matchmaking:cancel", () => ({
      cancelled: racingMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "rps:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : `Player-${currentSocket.id.slice(0, 5)}`);
      const waiting = [...rpsMatchmakingQueue.values()].find((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waiting) {
        rpsMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        return { queued: true };
      }

      rpsMatchmakingQueue.delete(waiting.socketId);
      const waitingSocket = io.sockets.sockets.get(waiting.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(waiting.socketId, {
          playerName: waiting.playerName, gameId: "rock-paper-scissors", accountId: waiting.accountId,
          avatarUrl: waiting.avatarUrl, customization: waiting.customization,
        });
        const joinName = waiting.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? `Player-${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code, playerName: joinName, accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("rps:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room, session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(waiting.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) rpsMatchmakingQueue.set(waiting.socketId, waiting);
        rpsMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id, accountId: account?.id ?? null, playerName,
          avatarUrl: account?.avatarUrl ?? null, customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "rps:matchmaking:cancel", () => ({
      cancelled: rpsMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "snakes:matchmaking:join", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const playerName = account?.username ?? (typeof payload?.playerName === "string" && payload.playerName.trim()
        ? payload.playerName.trim()
        : `Player-${currentSocket.id.slice(0, 5)}`);
      const waitingPlayers = [...snakesMatchmakingQueue.values()].filter((candidate) => (
        candidate.socketId !== currentSocket.id
        && (!account?.id || candidate.accountId !== account.id)
        && io.sockets.sockets.has(candidate.socketId)
      ));
      if (!waitingPlayers.length) {
        snakesMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id,
          accountId: account?.id ?? null,
          playerName,
          avatarUrl: account?.avatarUrl ?? null,
        });
        return { queued: true };
      }

      const queued = waitingPlayers[0];
      snakesMatchmakingQueue.delete(queued.socketId);
      const waitingSocket = io.sockets.sockets.get(queued.socketId);
      if (!waitingSocket) throw new RoomError("MATCH_NOT_FOUND", "That player left the queue. Try again.");
      let created;
      try {
        created = rooms.createRoom(queued.socketId, {
          playerName: queued.playerName,
          gameId: "snake-and-ladders",
          accountId: queued.accountId,
          avatarUrl: queued.avatarUrl,
          customization: queued.customization,
        });
        const joinName = queued.playerName.toLocaleLowerCase() === playerName.toLocaleLowerCase()
          ? `${playerName.slice(0, 18)}-${currentSocket.id.slice(0, 4)}`
          : playerName;
        const joined = rooms.joinRoom(currentSocket.id, {
          roomCode: created.room.code,
          playerName: joinName,
          accountId: account?.id ?? null,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        await Promise.all([waitingSocket.join(created.room.code), currentSocket.join(created.room.code)]);
        const room = rooms.startRoom(waitingSocket.id, created.room.code);
        waitingSocket.emit("snakes:matchmaking:found", { room, session: created.session });
        rooms.notifyRoomUpdated(created.room.code);
        return { queued: false, room, session: joined.session };
      } catch (error) {
        if (created) {
          rooms.leaveRoom(queued.socketId);
          rooms.leaveRoom(currentSocket.id);
          await waitingSocket.leave(created.room.code);
          await currentSocket.leave(created.room.code);
        }
        if (waitingSocket.connected) snakesMatchmakingQueue.set(queued.socketId, queued);
        snakesMatchmakingQueue.set(currentSocket.id, {
          socketId: currentSocket.id,
          accountId: account?.id ?? null,
          playerName,
          avatarUrl: account?.avatarUrl ?? null,
          customization: account?.customization ?? {},
        });
        throw error;
      }
    });

    registerRequest(socket, "snakes:matchmaking:cancel", () => ({
      cancelled: snakesMatchmakingQueue.delete(socket.id),
    }));

    registerRequest(socket, "room:leave", async (_payload, currentSocket) => {
      const roomCode = rooms.leaveRoom(currentSocket.id);
      if (roomCode) await currentSocket.leave(roomCode);
      return { roomCode };
    });

    registerRequest(socket, "leaderboard:get", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      return {
        leaderboard: store.getLeaderboard({
          gameId: payload?.gameId ?? "global",
          period: payload?.period ?? "all-time",
          friendsOnly: Boolean(payload?.friendsOnly),
          viewerId: account?.id ?? null,
          search: payload?.search ?? "",
          page: payload?.page ?? 1,
          pageSize: payload?.pageSize ?? 20,
        }),
      };
    });

    registerRequest(socket, "coins:mine", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      return {
        wallet: store.getWallet(account.id),
        transactions: store.getCoinHistory(account.id, payload?.limit ?? 50),
      };
    });

    registerRequest(socket, "shop:get", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      return { shop: store.getShopSnapshot(account.id) };
    });

    registerRequest(socket, "shop:purchase", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.purchaseShopItem(account.id, payload?.itemId);
      const wallet = store.getWallet(account.id);
      io.to(`account:${account.id}`).emit("wallet:updated", wallet);
      io.to(`account:${account.id}`).emit("shop:updated");
      io.emit("coins:leaderboard:updated");
      return { ...result, wallet };
    });

    registerRequest(socket, "shop:equip", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.equipShopItem(account.id, payload?.itemId);
      rooms.updatePlayerCustomization(account.id, result.customization);
      io.to(`account:${account.id}`).emit("shop:updated");
      io.emit("player:customization:updated", { playerId: account.id, customization: result.customization });
      return result;
    });

    registerRequest(socket, "room:send-emoji", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const item = getShopItem(payload?.itemId);
      const equippedEmoji = store.getPlayerCustomization(account.id)["chat-emoji"];
      if (!item || item.category !== "chat-emoji" || !store.ownsShopItem(account.id, item.id) || equippedEmoji?.id !== item.id) {
        throw new AccountError("EMOJI_NOT_OWNED", "Equip and own a chat emoji before sending it.");
      }
      const membership = rooms.socketMembership.get(currentSocket.id);
      const room = membership ? rooms.rooms.get(membership.roomCode) : null;
      const player = room?.players.get(membership.playerId);
      if (!room || !player) throw new RoomError("NOT_IN_ROOM", "Join a room before sending an emoji.");
      if (player.accountId !== account.id) throw new AccountError("ROOM_IDENTITY_MISMATCH", "This room session belongs to another player.");
      const now = Date.now();
      if (now - (roomEmojiCooldowns.get(account.id) ?? 0) < 800) {
        throw new RoomError("EMOJI_COOLDOWN", "Wait a moment before sending another emoji.");
      }
      roomEmojiCooldowns.set(account.id, now);
      io.to(room.code).emit("room:emoji", {
        roomCode: room.code,
        playerId: player.id,
        playerName: player.name,
        itemId: item.id,
        icon: item.icon,
        name: item.name,
        expiresAt: now + 2_400,
      });
      return { sent: true };
    });

    registerRequest(socket, "shop:challenge:claim", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.claimDailyChallenge(account.id, payload?.challengeId);
      io.to(`account:${account.id}`).emit("wallet:updated", result.wallet);
      io.to(`account:${account.id}`).emit("shop:updated");
      io.emit("coins:leaderboard:updated");
      return result;
    });

    registerRequest(socket, "shop:milestone:claim", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.claimMilestone(account.id, payload?.milestoneId);
      io.to(`account:${account.id}`).emit("wallet:updated", result.wallet);
      io.to(`account:${account.id}`).emit("shop:updated");
      io.emit("coins:leaderboard:updated");
      return result;
    });

    registerRequest(socket, "coins:leaderboard", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      return {
        leaderboard: store.getCoinLeaderboard({
          viewerId: account?.id ?? null,
          search: payload?.search ?? "",
          page: payload?.page ?? 1,
          pageSize: payload?.pageSize ?? 20,
        }),
      };
    });

    registerRequest(socket, "player:profile", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload);
      const profile = store.getProfile(payload?.playerId, account?.id ?? null);
      const canSeePresence = account?.id === profile.player.id || store.areFriends(account?.id, profile.player.id);
      return { profile: { ...profile, presence: canSeePresence ? presenceFor(profile.player.id) : null } };
    });

    registerRequest(socket, "friends:get", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      return decorateContacts(store.getFriends(account.id));
    });

    registerRequest(socket, "friends:search", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const players = store.searchPlayers(account.id, payload?.query, payload?.limit ?? 20)
        .map((player) => {
          const presenceVisible = player.friendship !== "none";
          return {
            ...player,
            ...(presenceVisible ? presenceFor(player.id) : { online: null, lastSeenAt: null, activity: null }),
            presenceVisible,
          };
        });
      return { players };
    });

    registerRequest(socket, "friends:request", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.requestFriend(account.id, payload?.playerId);
      const profile = store.getProfile(payload.playerId, account.id);
      notifySocialUpdate(io, account.id, payload.playerId);
      if (result.status === "pending" && result.created) {
        io.to(`account:${payload.playerId}`).emit("friend:request:new", {
          requestId: result.friendshipId,
          player: { id: account.id, username: account.username, avatarUrl: account.avatarUrl },
          createdAt: store.now(),
        });
      }
      if (result.status === "accepted") {
        io.to(`account:${payload.playerId}`).emit("friend:request:accepted", {
          playerId: account.id,
          username: account.username,
          friendshipId: result.friendshipId,
        });
      }
      return { ...result, friendship: profile.friendship };
    });

    registerRequest(socket, "friends:accept", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.acceptFriend(account.id, payload?.requestId);
      notifySocialUpdate(io, account.id, result.playerId);
      io.to(`account:${result.playerId}`).emit("friend:request:accepted", {
        playerId: account.id,
        username: account.username,
        friendshipId: result.friendshipId,
      });
      return result;
    });

    registerRequest(socket, "friends:cancel", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.cancelFriendRequest(account.id, payload?.requestId);
      notifySocialUpdate(io, account.id, result.playerId);
      return result;
    });

    registerRequest(socket, "friends:decline", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.declineFriendRequest(account.id, payload?.requestId);
      notifySocialUpdate(io, account.id, result.playerId);
      return result;
    });

    registerRequest(socket, "friends:remove", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const result = store.removeFriend(account.id, payload?.friendshipId);
      notifySocialUpdate(io, account.id, result.playerId);
      return result;
    });

    registerRequest(socket, "friends:invitations", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      return { invitations: invitationsFor(account.id) };
    });

    registerRequest(socket, "friends:invite", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      const targetId = payload?.playerId;
      if (typeof targetId !== "string" || targetId === account.id || !store.areFriends(account.id, targetId)) {
        throw new AccountError("FRIEND_REQUIRED", "You can invite accepted friends only.");
      }
      const room = rooms.getRoomForSocket(currentSocket.id);
      if (!room || room.roomCode !== payload?.roomCode || room.accountId !== account.id) {
        throw new RoomError("NOT_IN_ROOM", "Join this room as your account before inviting a friend.");
      }
      if (room.status !== "waiting") {
        throw new RoomError("GAME_ALREADY_STARTED", "Friends can join while the room is waiting to start.");
      }
      if (!INVITABLE_GAME_IDS.has(room.gameId)) {
        throw new RoomError("GAME_NOT_SUPPORTED", "Friend invitations are not available for this game right now.");
      }
      if (room.playerCount >= room.maxPlayers) {
        throw new RoomError("ROOM_FULL", "This room is full already.");
      }
      if (!(onlineAccounts.get(targetId)?.size ?? 0)) {
        throw new AccountError("PLAYER_OFFLINE", "That friend is offline right now.");
      }
      if (rooms.getAccountActivity(targetId)?.isPlaying) {
        throw new AccountError("PLAYER_BUSY", "That friend is already playing a game.");
      }
      cleanupInvitations();
      const existing = [...pendingGameInvitations.values()].find((invite) => (
        invite.fromPlayerId === account.id && invite.toPlayerId === targetId && invite.roomCode === room.roomCode
      ));
      if (existing) return { invitation: invitationsFor(targetId).find(({ invitationId }) => invitationId === existing.invitationId) };
      const invitation = {
        invitationId: randomUUID(),
        fromPlayerId: account.id,
        fromUsername: account.username,
        toPlayerId: targetId,
        gameId: room.gameId,
        gameName: room.gameName,
        roomCode: room.roomCode,
        createdAt: Date.now(),
        expiresAt: Date.now() + invitationLifetimeMs,
      };
      pendingGameInvitations.set(invitation.invitationId, invitation);
      const publicInvitation = invitationsFor(targetId).find(({ invitationId }) => invitationId === invitation.invitationId);
      io.to(`account:${targetId}`).emit("game:invitation", publicInvitation);
      return { invitation: publicInvitation };
    });

    registerRequest(socket, "friends:invitation:decline", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      cleanupInvitations();
      const invitation = pendingGameInvitations.get(payload?.invitationId);
      if (!invitation || invitation.toPlayerId !== account.id) {
        throw new AccountError("INVITATION_NOT_FOUND", "That game invitation is no longer available.");
      }
      pendingGameInvitations.delete(invitation.invitationId);
      io.to(`account:${invitation.fromPlayerId}`).emit("game:invitation:status", {
        invitationId: invitation.invitationId,
        status: "declined",
        playerId: account.id,
        username: account.username,
      });
      io.to(`account:${account.id}`).emit("game:invitation:closed", { invitationId: invitation.invitationId, reason: "declined" });
      return { declined: true };
    });

    registerRequest(socket, "friends:invitation:accept", async (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      cleanupInvitations();
      const invitation = pendingGameInvitations.get(payload?.invitationId);
      if (!invitation || invitation.toPlayerId !== account.id) {
        throw new AccountError("INVITATION_NOT_FOUND", "That game invitation is no longer available.");
      }
      if (!store.areFriends(invitation.fromPlayerId, account.id)) {
        pendingGameInvitations.delete(invitation.invitationId);
        throw new AccountError("FRIEND_REQUIRED", "You are no longer friends with the player who sent this invitation.");
      }
      const inviterRoom = rooms.getRoomForAccount(invitation.fromPlayerId, invitation.roomCode);
      if (!inviterRoom || inviterRoom.roomCode !== invitation.roomCode || inviterRoom.accountId !== invitation.fromPlayerId) {
        pendingGameInvitations.delete(invitation.invitationId);
        throw new RoomError("ROOM_NOT_FOUND", "The inviting player has left that room.");
      }
      const result = rooms.joinRoom(currentSocket.id, {
        roomCode: invitation.roomCode,
        playerName: account.username,
        accountId: account.id,
        avatarUrl: account.avatarUrl ?? null,
        customization: account.customization ?? {},
      });
      await currentSocket.join(result.room.code);
      rooms.notifyRoomUpdated(result.room.code);
      pendingGameInvitations.delete(invitation.invitationId);
      io.to(`account:${invitation.fromPlayerId}`).emit("game:invitation:status", {
        invitationId: invitation.invitationId,
        status: "accepted",
        playerId: account.id,
        username: account.username,
      });
      io.to(`account:${account.id}`).emit("game:invitation:closed", { invitationId: invitation.invitationId, reason: "accepted" });
      return result;
    });

    registerRequest(socket, "matches:mine", (payload, currentSocket) => {
      const account = authenticatedAccountFor(currentSocket, payload, { required: true });
      return { matches: store.getRecentMatches(account.id, payload?.limit ?? 30) };
    });

    socket.on("disconnect", () => {
      ludoMatchmakingQueue.delete(socket.id);
      poolMatchmakingQueue.delete(socket.id);
      chessMatchmakingQueue.delete(socket.id);
      rpsMatchmakingQueue.delete(socket.id);
      checkersMatchmakingQueue.delete(socket.id);
      battleshipMatchmakingQueue.delete(socket.id);
      racingMatchmakingQueue.delete(socket.id);
      snakesMatchmakingQueue.delete(socket.id);
      if (socket.data.accountId) roomEmojiCooldowns.delete(socket.data.accountId);
      detachAccount(socket);
      rooms.disconnect(socket.id);
    });
  });

  return { app, httpServer, io, roomManager: rooms, playerStore: store, config };
}
