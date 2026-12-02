import { EventEmitter } from "node:events";
import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { gameCatalog } from "./gameCatalog.js";
import { addCheckersRematchVote, applyCheckersMove, createCheckersState, finishCheckersByTimeout, offerCheckersDraw, refreshCheckersState, resignCheckers, respondCheckersDraw } from "./checkers.js";
import { addBattleshipRematchVote, attackBattleship, createBattleshipState, expireBattleshipPlacement, placeBattleshipShip, randomizeBattleshipFleet, resetBattleshipFleet, resignBattleshipGame, serializeBattleshipState, setBattleshipReady, undoBattleshipPlacement } from "./battleship.js";
import { createRacingState, forfeitRacingPlayer, normalizeRacingOptions, serializeRacingState, setRacingConnection, tickRacingGame, updateRacingInput } from "../../shared/racing.js";
import { addRpsRematchVote, createRockPaperScissorsState, markRpsPlayerReady, normalizeRpsBestOf, serializeRockPaperScissorsState, startNextRpsRound, startRpsChoosing, submitRpsChoice } from "./rockPaperScissors.js";
import {
  addChessRematchVote, applyChessMove, claimChessDraw, createChessState,
  finishChessByTimeout, normalizeChessTimeControl, offerChessDraw, refreshChessState, resignChess, respondChessDraw,
} from "./chess.js";
import {
  addConnectFourRematchVote,
  applyConnectFourMove,
  createConnectFourState,
} from "./connectFour.js";
import {
  addTicTacToeRematchVote,
  applyTicTacToeMove,
  createTicTacToeState,
} from "./ticTacToe.js";
import {
  addLudoRematchVote,
  createLudoState,
  moveLudoToken,
  rollLudoDie,
  surrenderLudoGame,
} from "./ludo.js";
import {
  addPoolRematchVote,
  applyPoolShot,
  createEightBallPoolState,
  finishPoolShotAnimation,
  placeCueBall,
  surrenderPoolGame,
} from "./eightBallPool.js";
import {
  addSnakesAndLaddersRematchVote,
  createSnakesAndLaddersState,
  finishSnakesAndLaddersAnimation,
  rollSnakesAndLaddersDie,
  surrenderSnakesAndLaddersGame,
} from "./snakesAndLadders.js";

const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const ROOM_CODE_ATTEMPTS = 32;

export class RoomError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "RoomError";
    this.code = code;
  }
}

function hashToken(token) {
  return createHash("sha256").update(token).digest();
}

function generateRoomCode(length) {
  return Array.from({ length }, () => (
    ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]
  )).join("");
}

function normalizePlayerName(value) {
  if (typeof value !== "string") {
    throw new RoomError("INVALID_NAME", "Enter a player name.");
  }

  const name = value.trim();
  if (!name || name.length > 24 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new RoomError("INVALID_NAME", "Player names must be 1â€“24 characters.");
  }
  return name;
}

function normalizeRoomCode(value, length) {
  if (typeof value !== "string") {
    throw new RoomError("INVALID_CODE", "Enter a valid room code.");
  }

  const code = value.replace(/[\s-]/g, "").toUpperCase();
  if (code.length !== length || !/^[A-Z0-9]+$/.test(code)) {
    throw new RoomError("INVALID_CODE", "Enter a valid room code.");
  }
  return code;
}

function tokensMatch(storedHash, token) {
  if (typeof token !== "string" || token.length < 32) return false;
  return timingSafeEqual(storedHash, hashToken(token));
}

export class RoomManager extends EventEmitter {
  constructor({
    codeLength = 6,
    reconnectGraceMs = 60_000,
    codeGenerator = generateRoomCode,
    scheduleTimeout = setTimeout,
    cancelTimeout = clearTimeout,
    now = Date.now,
    onMatchCompleted = () => {},
    rollDie = () => randomInt(1, 7),
  } = {}) {
    super();
    this.codeLength = codeLength;
    this.reconnectGraceMs = reconnectGraceMs;
    this.codeGenerator = codeGenerator;
    this.scheduleTimeout = scheduleTimeout;
    this.cancelTimeout = cancelTimeout;
    this.now = now;
    this.onMatchCompleted = onMatchCompleted;
    this.rollDie = rollDie;
    this.racingTickMs = 50;
    this.rooms = new Map();
    this.socketMembership = new Map();
  }

  createRoom(socketId, { playerName, gameId, accountId = null, avatarUrl = null, customization = {}, chessTimeControl = "blitz-5", chessIncrementMs = 0, rpsBestOf = 3, raceTrack = "city-circuit", raceLaps = 3, raceCollisions = true, raceNitro = true } = {}) {
    this.assertSocketIsAvailable(socketId);
    const name = normalizePlayerName(playerName);
    const game = typeof gameId === "string" && Object.hasOwn(gameCatalog, gameId)
      ? gameCatalog[gameId]
      : null;
    if (!game) {
      throw new RoomError("INVALID_GAME", "Select a supported game.");
    }

    let code;
    for (let attempt = 0; attempt < ROOM_CODE_ATTEMPTS; attempt += 1) {
      const candidate = this.codeGenerator(this.codeLength);
      if (!this.rooms.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      throw new RoomError("ROOM_CODE_UNAVAILABLE", "Could not generate a room code. Try again.");
    }

    let chessControl = null;
    if (gameId === "chess") {
      try {
        chessControl = normalizeChessTimeControl(chessTimeControl, chessIncrementMs);
      } catch (error) {
        throw new RoomError("INVALID_CHESS_TIME_CONTROL", error.message);
      }
    }
    let rpsFormat = null;
    if (gameId === "rock-paper-scissors") {
      try { rpsFormat = normalizeRpsBestOf(rpsBestOf); }
      catch (error) { throw new RoomError("INVALID_RPS_FORMAT", error.message); }
    }
    let racingOptions = null;
    if (gameId === "car-racing") {
      try {
        racingOptions = normalizeRacingOptions({ trackId: raceTrack, laps: raceLaps, collisionsEnabled: raceCollisions, nitroEnabled: raceNitro });
      } catch (error) {
        throw new RoomError("INVALID_RACING_OPTIONS", error.message);
      }
    }
    const { player, resumeToken } = this.createPlayer(name, socketId, accountId, avatarUrl, customization);
    const room = {
      code,
      gameId,
      gameName: game.name,
      minPlayers: game.minPlayers,
      maxPlayers: game.maxPlayers,
      hostPlayerId: player.id,
      status: "waiting",
      players: new Map([[player.id, player]]),
      createdAt: this.now(),
      startedAt: null,
      game: null,
      chessOptions: chessControl ? { timeControl: chessControl.id, incrementMs: chessControl.incrementMs } : null,
      rpsOptions: rpsFormat ? { bestOf: rpsFormat } : null,
      racingOptions,
    };

    this.rooms.set(code, room);
    this.socketMembership.set(socketId, { roomCode: code, playerId: player.id });
    return this.makeSession(room, player, resumeToken);
  }

  joinRoom(socketId, { roomCode, playerName, accountId = null, avatarUrl = null, customization = {} } = {}) {
    this.assertSocketIsAvailable(socketId);
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const room = this.rooms.get(code);
    if (!room) {
      throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    }
    if (room.status !== "waiting") {
      throw new RoomError("GAME_ALREADY_STARTED", "This room has already started.");
    }
    if (room.players.size >= room.maxPlayers) {
      throw new RoomError("ROOM_FULL", "This room is full.");
    }

    const name = normalizePlayerName(playerName);
    const duplicateName = [...room.players.values()].some(
      (player) => player.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (duplicateName) {
      throw new RoomError("NAME_IN_USE", "That player name is already in this room.");
    }

    if (accountId && [...room.players.values()].some((player) => player.accountId === accountId)) {
      throw new RoomError("ACCOUNT_ALREADY_IN_ROOM", "This account is already in the room.");
    }

    const { player, resumeToken } = this.createPlayer(name, socketId, accountId, avatarUrl, customization);
    room.players.set(player.id, player);
    this.socketMembership.set(socketId, { roomCode: code, playerId: player.id });
    return this.makeSession(room, player, resumeToken);
  }

  resumeRoom(socketId, { roomCode, playerId, resumeToken } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const currentMembership = this.socketMembership.get(socketId);
    if (
      currentMembership
      && (currentMembership.roomCode !== code || currentMembership.playerId !== playerId)
    ) {
      throw new RoomError("ALREADY_IN_ROOM", "Leave your current room before joining another.");
    }

    const room = this.rooms.get(code);
    const player = room?.players.get(playerId);
    if (!room || !player || !tokensMatch(player.resumeTokenHash, resumeToken)) {
      throw new RoomError("SESSION_EXPIRED", "This room session expired. Join the room again.");
    }

    if (player.reconnectExpired && room.gameId === "car-racing") {
      throw new RoomError("SESSION_EXPIRED", "This racer has already left the active race.");
    }
    if (player.reconnectTimer) {
      this.cancelTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
    }

    const replacedSocketId = player.socketId;
    if (replacedSocketId && replacedSocketId !== socketId) {
      this.socketMembership.delete(replacedSocketId);
    }

    player.socketId = socketId;
    player.connected = true;
    player.disconnectedAt = null;
    this.socketMembership.set(socketId, { roomCode: code, playerId: player.id });
    if (!room.hostPlayerId) room.hostPlayerId = player.id;
    this.startRematchIfReady(room);
    this.notifyRoomUpdated(code);

    return {
      ...this.makeSession(room, player, resumeToken),
      replacedSocketId: replacedSocketId === socketId ? null : replacedSocketId,
    };
  }

  startRoom(socketId, roomCode) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");

    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before starting the game.");
    }
    if (membership.playerId !== room.hostPlayerId) {
      throw new RoomError("NOT_HOST", "Only the host can start the game.");
    }
    if (room.status !== "waiting") {
      throw new RoomError("GAME_ALREADY_STARTED", "This game has already started.");
    }

    const connectedPlayers = [...room.players.values()].filter((player) => player.connected);
    if (connectedPlayers.length < room.minPlayers) {
      throw new RoomError(
        "NOT_ENOUGH_PLAYERS",
        `At least ${room.minPlayers} connected players are required to start.`,
      );
    }
    const racingPlayers = connectedPlayers.filter((player) => player.racingReady);
    if (room.gameId === "car-racing" && (racingPlayers.length < room.minPlayers || racingPlayers.length !== connectedPlayers.length)) {
      throw new RoomError("RACERS_NOT_READY", "At least two connected players must be ready, and every connected player must be ready.");
    }

    room.status = "started";
    room.startedAt = this.now();
    room.matchId = randomUUID();
    room.matchRecorded = false;
    if (room.gameId === "tic-tac-toe") {
      const connectedPlayers = [...room.players.values()].filter((player) => player.connected);
      room.game = createTicTacToeState(connectedPlayers);
    } else if (room.gameId === "connect-4") {
      const connectedPlayers = [...room.players.values()].filter((player) => player.connected);
      room.game = createConnectFourState(connectedPlayers);
    } else if (room.gameId === "ludo") {
      room.game = createLudoState(connectedPlayers, { startedAt: room.startedAt });
    } else if (room.gameId === "snake-and-ladders") {
      room.game = createSnakesAndLaddersState(connectedPlayers, { startedAt: room.startedAt });
    } else if (room.gameId === "8-ball-pool") {
      room.game = createEightBallPoolState(connectedPlayers, { startedAt: room.startedAt });
    }
    if (room.gameId === "checkers") {
      room.game = createCheckersState(connectedPlayers, { now: this.now() });
      this.scheduleCheckersClock(room);
    }
    if (room.gameId === "chess") {
      room.game = createChessState(connectedPlayers, { ...room.chessOptions, now: this.now() });
      this.scheduleChessClock(room);
    }
    if (room.gameId === "rock-paper-scissors") {
      room.game = createRockPaperScissorsState(connectedPlayers, { ...room.rpsOptions, now: this.now() });
    }
    if (room.gameId === "battleship") {
      room.game = createBattleshipState(connectedPlayers, { now: this.now() });
      this.scheduleBattleshipPlacement(room);
    }
    if (room.gameId === "car-racing") {
      room.game = createRacingState(racingPlayers, room.racingOptions, this.now());
      this.scheduleRacingTick(room);
    }
    const view = this.serializeRoom(room, membership.playerId);
    this.notifyRoomUpdated(code);
    this.emit("gameStarted", { roomCode: code, room: view });
    return view;
  }

  moveChess(socketId, payload = {}) {
    const code = normalizeRoomCode(payload.roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before playing chess.");
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "chess" || !room.game || room.status !== "started") throw new RoomError("GAME_NOT_SUPPORTED", "Chess moves are not available in this room.");

    const now = this.now();
    if (refreshChessState(room.game, now).clock.remainingMs[room.game.turn] <= 0) {
      room.game = finishChessByTimeout(room.game, now);
      this.clearChessClock(room);
      this.recordCompletedMatch(room, room.game);
      this.notifyRoomUpdated(code);
      return this.serializeRoom(room);
    }

    let result;
    if (payload.action === "move") result = applyChessMove(room.game, membership.playerId, payload, { now: this.now });
    else if (payload.action === "offer-draw") result = offerChessDraw(room.game, membership.playerId);
    else if (payload.action === "accept-draw") result = respondChessDraw(room.game, membership.playerId, true, this.now());
    else if (payload.action === "decline-draw") result = respondChessDraw(room.game, membership.playerId, false, this.now());
    else if (payload.action === "claim-draw") result = claimChessDraw(room.game, membership.playerId, this.now());
    else if (payload.action === "resign") result = resignChess(room.game, membership.playerId, this.now());
    else throw new RoomError("INVALID_ACTION", "Choose a valid chess action.");
    if (!result.ok) throw new RoomError(result.code, result.message);

    room.game = result.game;
    if (["won", "draw"].includes(room.game.status)) {
      this.clearChessClock(room);
      this.recordCompletedMatch(room, room.game);
    } else if (room.game.clock.turnStartedAt !== null) {
      this.scheduleChessClock(room);
    }
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  clearChessClock(room) {
    if (room.chessClockTimer) this.cancelTimeout(room.chessClockTimer);
    room.chessClockTimer = null;
    room.chessClockGeneration = (room.chessClockGeneration ?? 0) + 1;
  }

  scheduleChessClock(room) {
    this.clearChessClock(room);
    if (room.gameId !== "chess" || room.game?.status !== "playing") return;
    const generation = room.chessClockGeneration;
    const remaining = room.game.clock.remainingMs[room.game.turn];
    const elapsed = Math.max(0, this.now() - room.game.clock.turnStartedAt);
    room.chessClockTimer = this.scheduleTimeout(() => {
      if (room.chessClockGeneration !== generation || room.game?.status !== "playing") return;
      room.game = finishChessByTimeout(room.game, this.now());
      if (room.game.status === "playing") {
        this.scheduleChessClock(room);
      } else {
        room.chessClockTimer = null;
        this.recordCompletedMatch(room, room.game);
      }
      this.notifyRoomUpdated(room.code);
    }, Math.max(0, remaining - elapsed));
    room.chessClockTimer?.unref?.();
  }

  moveRockPaperScissors(socketId, payload = {}) {
    const code = normalizeRoomCode(payload.roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before playing.");
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "rock-paper-scissors" || !room.game || room.status !== "started") throw new RoomError("GAME_NOT_SUPPORTED", "Rock Paper Scissors is not active in this room.");
    const now = this.now();
    const result = payload.action === "ready"
      ? markRpsPlayerReady(room.game, membership.playerId, now)
      : payload.action === "choose"
        ? submitRpsChoice(room.game, membership.playerId, payload.choice, now)
        : { ok: false, code: "INVALID_ACTION", message: "Choose ready or submit a move." };
    if (!result.ok) throw new RoomError(result.code, result.message);
    room.game = result.game;
    if (room.game.phase === "countdown" || room.game.phase === "reveal") this.scheduleRpsTransition(room);
    if (room.game.status === "won" || room.game.status === "draw") {
      this.clearRpsTimer(room);
      this.recordCompletedMatch(room, room.game);
    }
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  clearRpsTimer(room) {
    if (room.rpsTimer) this.cancelTimeout(room.rpsTimer);
    room.rpsTimer = null;
    room.rpsTimerGeneration = (room.rpsTimerGeneration ?? 0) + 1;
  }

  scheduleRpsTransition(room) {
    this.clearRpsTimer(room);
    const { phase, countdownEndsAt, revealEndsAt } = room.game;
    if (room.gameId !== "rock-paper-scissors" || room.game.status !== "playing" || !["countdown", "reveal"].includes(phase)) return;
    const generation = room.rpsTimerGeneration;
    const deadline = phase === "countdown" ? countdownEndsAt : revealEndsAt;
    room.rpsTimer = this.scheduleTimeout(() => {
      if (room.rpsTimerGeneration !== generation || room.game?.status !== "playing") return;
      room.rpsTimer = null;
      const next = phase === "countdown"
        ? startRpsChoosing(room.game, this.now())
        : startNextRpsRound(room.game, this.now());
      if (next === room.game) {
        this.scheduleRpsTransition(room);
        return;
      }
      room.game = next;
      if (next.phase === "countdown" || next.phase === "reveal") this.scheduleRpsTransition(room);
      this.notifyRoomUpdated(room.code);
    }, Math.max(0, deadline - this.now()));
    room.rpsTimer?.unref?.();
  }

  moveCheckers(socketId, payload = {}) {
    const code = normalizeRoomCode(payload.roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before playing checkers.");
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "checkers" || !room.game || room.status !== "started") throw new RoomError("GAME_NOT_SUPPORTED", "Checkers moves are not available in this room.");

    const now = this.now();
    const remaining = refreshCheckersState(room.game, now).clock.remainingMs[room.game.turn];
    if (remaining <= 0) {
      room.game = finishCheckersByTimeout(room.game, now);
      this.clearCheckersClock(room);
      this.recordCompletedMatch(room, room.game);
      this.notifyRoomUpdated(code);
      return this.serializeRoom(room);
    }

    let result;
    if (payload.action === "move") result = applyCheckersMove(room.game, membership.playerId, payload, { now: this.now });
    else if (payload.action === "offer-draw") result = offerCheckersDraw(room.game, membership.playerId);
    else if (payload.action === "accept-draw") result = respondCheckersDraw(room.game, membership.playerId, true, now);
    else if (payload.action === "decline-draw") result = respondCheckersDraw(room.game, membership.playerId, false, now);
    else if (payload.action === "resign") result = resignCheckers(room.game, membership.playerId, now);
    else throw new RoomError("INVALID_ACTION", "Choose a valid checkers action.");
    if (!result.ok) throw new RoomError(result.code, result.message);

    room.game = result.game;
    if (["won", "draw"].includes(room.game.status)) {
      this.clearCheckersClock(room);
      this.recordCompletedMatch(room, room.game);
    } else {
      this.scheduleCheckersClock(room);
    }
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  clearCheckersClock(room) {
    if (room.checkersClockTimer) this.cancelTimeout(room.checkersClockTimer);
    room.checkersClockTimer = null;
    room.checkersClockGeneration = (room.checkersClockGeneration ?? 0) + 1;
  }

  scheduleCheckersClock(room) {
    this.clearCheckersClock(room);
    if (room.gameId !== "checkers" || room.game?.status !== "playing") return;
    const generation = room.checkersClockGeneration;
    const remaining = room.game.clock.remainingMs[room.game.turn];
    const elapsed = Math.max(0, this.now() - room.game.clock.turnStartedAt);
    room.checkersClockTimer = this.scheduleTimeout(() => {
      if (room.checkersClockGeneration !== generation || room.game?.status !== "playing") return;
      room.game = finishCheckersByTimeout(room.game, this.now());
      if (room.game.status === "playing") {
        this.scheduleCheckersClock(room);
      } else {
        room.checkersClockTimer = null;
        this.recordCompletedMatch(room, room.game);
      }
      this.notifyRoomUpdated(room.code);
    }, Math.max(0, remaining - elapsed));
    room.checkersClockTimer?.unref?.();
  }

  moveTicTacToe(socketId, { roomCode, index } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before making a move.");
    }

    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "tic-tac-toe" || !room.game) {
      throw new RoomError("GAME_NOT_SUPPORTED", "Moves are not available for this game yet.");
    }

    const result = applyTicTacToeMove(room.game, membership.playerId, index);
    if (!result.ok) throw new RoomError(result.code, result.message);

    this.recordCompletedMatch(room, result.game);
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  moveConnectFour(socketId, { roomCode, column } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before making a move.");
    }

    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "connect-4" || !room.game) {
      throw new RoomError("GAME_NOT_SUPPORTED", "Moves are not available for this game yet.");
    }

    const result = applyConnectFourMove(room.game, membership.playerId, column);
    if (!result.ok) throw new RoomError(result.code, result.message);

    this.recordCompletedMatch(room, result.game);
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  moveBattleship(socketId, payload = {}) {
    const code = normalizeRoomCode(payload.roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before playing Battleship.");
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "battleship" || !room.game || room.status !== "started") {
      throw new RoomError("GAME_NOT_SUPPORTED", "Battleship actions are not available in this room.");
    }
    if (room.game.phase === "placement" && this.now() >= room.game.placementDeadlineAt) {
      room.game = expireBattleshipPlacement(room.game, this.now());
      this.clearBattleshipPlacement(room);
      this.notifyRoomUpdated(code);
      return this.serializeRoom(room, membership.playerId);
    }

    let result;
    if (payload.action === "place") result = placeBattleshipShip(room.game, membership.playerId, payload);
    else if (payload.action === "randomize") result = randomizeBattleshipFleet(room.game, membership.playerId);
    else if (payload.action === "reset") result = resetBattleshipFleet(room.game, membership.playerId);
    else if (payload.action === "undo") result = undoBattleshipPlacement(room.game, membership.playerId);
    else if (payload.action === "ready") result = setBattleshipReady(room.game, membership.playerId, true, this.now());
    else if (payload.action === "unready") result = setBattleshipReady(room.game, membership.playerId, false, this.now());
    else if (payload.action === "attack") result = attackBattleship(room.game, membership.playerId, payload.coordinate, this.now());
    else if (payload.action === "resign") result = resignBattleshipGame(room.game, membership.playerId, this.now());
    else throw new RoomError("INVALID_ACTION", "Choose a valid Battleship action.");
    if (!result.ok) throw new RoomError(result.code, result.message);

    room.game = result.game;
    if (room.game.phase !== "placement") this.clearBattleshipPlacement(room);
    if (room.game.status === "won") this.recordCompletedMatch(room, room.game);
    const view = this.serializeRoom(room, membership.playerId);
    this.notifyRoomUpdated(code);
    return view;
  }

  clearBattleshipPlacement(room) {
    if (room.battleshipPlacementTimer) this.cancelTimeout(room.battleshipPlacementTimer);
    room.battleshipPlacementTimer = null;
    room.battleshipPlacementGeneration = (room.battleshipPlacementGeneration ?? 0) + 1;
  }

  scheduleBattleshipPlacement(room) {
    this.clearBattleshipPlacement(room);
    if (room.gameId !== "battleship" || room.game?.status !== "playing" || room.game.phase !== "placement") return;
    const generation = room.battleshipPlacementGeneration;
    room.battleshipPlacementTimer = this.scheduleTimeout(() => {
      if (room.battleshipPlacementGeneration !== generation || room.game?.phase !== "placement") return;
      room.battleshipPlacementTimer = null;
      room.game = expireBattleshipPlacement(room.game, this.now());
      this.notifyRoomUpdated(room.code);
    }, Math.max(0, room.game.placementDeadlineAt - this.now()));
    room.battleshipPlacementTimer?.unref?.();
  }

  configureRacingRoom(socketId, { roomCode, trackId, laps, collisionsEnabled, nitroEnabled } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    const room = this.rooms.get(code);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before changing race settings.");
    if (!room || room.gameId !== "car-racing" || room.status !== "waiting") throw new RoomError("GAME_NOT_SUPPORTED", "Race settings are locked after the race starts.");
    if (membership.playerId !== room.hostPlayerId) throw new RoomError("NOT_HOST", "Only the host can change race settings.");
    try {
      room.racingOptions = normalizeRacingOptions({
        trackId: trackId ?? room.racingOptions.trackId,
        laps: laps ?? room.racingOptions.laps,
        collisionsEnabled: collisionsEnabled ?? room.racingOptions.collisionsEnabled,
        nitroEnabled: nitroEnabled ?? room.racingOptions.nitroEnabled,
      });
    } catch (error) {
      throw new RoomError("INVALID_RACING_OPTIONS", error.message);
    }
    this.notifyRoomUpdated(code);
    return this.serializeRoom(room, membership.playerId);
  }

  setRacingReady(socketId, { roomCode, ready } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    const room = this.rooms.get(code);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before changing ready status.");
    if (!room || room.gameId !== "car-racing" || room.status !== "waiting") throw new RoomError("GAME_NOT_SUPPORTED", "Ready status is only available in a waiting race lobby.");
    if (typeof ready !== "boolean") throw new RoomError("INVALID_READY_STATUS", "Ready status must be true or false.");
    room.players.get(membership.playerId).racingReady = ready;
    this.notifyRoomUpdated(code);
    return this.serializeRoom(room, membership.playerId);
  }

  scheduleRacingTick(room) {
    this.clearRacingTick(room);
    const matchId = room.matchId;
    room.racingTimer = this.scheduleTimeout(() => {
      room.racingTimer = null;
      if (this.rooms.get(room.code) !== room || room.matchId !== matchId || !room.game) return;
      for (const runner of room.game.players) {
        const player = room.players.get(runner.playerId);
        if (player) setRacingConnection(room.game, runner.playerId, player.connected, this.now());
      }
      room.game = tickRacingGame(room.game, this.now());
      if (room.game.status === "won") {
        this.clearRacingTick(room);
        this.recordCompletedMatch(room, room.game);
      }
      this.notifyRoomUpdated(room.code);
      if (["countdown", "racing"].includes(room.game.status)) this.scheduleRacingTick(room);
    }, this.racingTickMs);
    room.racingTimer?.unref?.();
  }

  clearRacingTick(room) {
    if (!room?.racingTimer) return;
    this.cancelTimeout(room.racingTimer);
    room.racingTimer = null;
  }

  updateRacingControl(socketId, { roomCode, input } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    const room = this.rooms.get(code);
    if (!membership || membership.roomCode !== code) throw new RoomError("NOT_IN_ROOM", "Join this room before controlling a car.");
    if (!room || room.gameId !== "car-racing" || room.status !== "started" || !room.game) throw new RoomError("GAME_NOT_SUPPORTED", "Car controls are not available in this room.");
    try {
      updateRacingInput(room.game, membership.playerId, input, this.now());
    } catch (error) {
      throw new RoomError("INVALID_RACE_INPUT", error.message);
    }
    return this.serializeRoom(room, membership.playerId);
  }

  moveGame(socketId, payload = {}) {
    const code = normalizeRoomCode(payload.roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before making a move.");
    }

    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId === "battleship") return this.moveBattleship(socketId, payload);
    if (room.gameId === "car-racing" && payload.action === "control") return this.updateRacingControl(socketId, payload);
    if (room.gameId === "chess") return this.moveChess(socketId, payload);
    if (room.gameId === "checkers") return this.moveCheckers(socketId, payload);
    if (room.gameId === "rock-paper-scissors") return this.moveRockPaperScissors(socketId, payload);
    if (room.gameId === "tic-tac-toe") return this.moveTicTacToe(socketId, payload);
    if (room.gameId === "connect-4") return this.moveConnectFour(socketId, payload);
    if (room.gameId === "ludo") {
      if (payload.action === "roll") return this.rollLudo(socketId, payload);
      if (payload.action === "move") return this.moveLudo(socketId, payload);
    }
    if (room.gameId === "snake-and-ladders" && payload.action === "roll") {
      return this.rollSnakesAndLadders(socketId, payload);
    }
    if (room.gameId === "8-ball-pool") {
      if (payload.action === "shot") return this.shootPool(socketId, payload);
      if (payload.action === "place-cue") return this.placePoolCue(socketId, payload);
    }
    throw new RoomError("GAME_NOT_SUPPORTED", "Moves are not available for this game yet.");
  }

  rollSnakesAndLadders(socketId, { roomCode } = {}) {
    const { room, playerId } = this.getActiveSnakesAndLaddersMembership(socketId, roomCode);
    const result = rollSnakesAndLaddersDie(room.game, playerId, this.rollDie(), { now: this.now });
    if (!result.ok) throw new RoomError(result.code, result.message);
    this.recordCompletedMatch(room, result.game);
    room.game = result.game;
    room.snakesAndLaddersTimer = this.scheduleTimeout(
      () => this.finishSnakesAndLaddersTurn(room.code, result.game.lastTurn.id),
      result.game.lastTurn.durationMs,
    );
    room.snakesAndLaddersTimer?.unref?.();
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(room.code);
    return view;
  }

  finishSnakesAndLaddersTurn(roomCode, turnId) {
    const room = this.rooms.get(roomCode);
    if (!room || room.gameId !== "snake-and-ladders" || room.game?.phase !== "animating"
      || room.game.lastTurn?.id !== turnId) return null;
    if (room.snakesAndLaddersTimer) this.cancelTimeout(room.snakesAndLaddersTimer);
    room.snakesAndLaddersTimer = null;
    room.game = finishSnakesAndLaddersAnimation(room.game);
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(roomCode);
    return view;
  }

  getActiveSnakesAndLaddersMembership(socketId, roomCode) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before playing Snakes and Ladders.");
    }
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "snake-and-ladders" || !room.game || room.status !== "started") {
      throw new RoomError("GAME_NOT_SUPPORTED", "Snakes and Ladders moves are not available in this room.");
    }
    return { room, playerId: membership.playerId };
  }

  shootPool(socketId, { roomCode, angle, power } = {}) {
    const { room, playerId } = this.getActivePoolMembership(socketId, roomCode);
    const result = applyPoolShot(room.game, playerId, { angle, power }, { now: this.now });
    if (!result.ok) throw new RoomError(result.code, result.message);
    this.recordCompletedMatch(room, result.game);
    room.game = result.game;
    room.poolShotTimer = this.scheduleTimeout(
      () => this.finishPoolShot(room.code, result.game.lastShot.id),
      result.game.lastShot.durationMs,
    );
    room.poolShotTimer?.unref?.();
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(room.code);
    return view;
  }

  placePoolCue(socketId, { roomCode, x, y } = {}) {
    const { room, playerId } = this.getActivePoolMembership(socketId, roomCode);
    const result = placeCueBall(room.game, playerId, { x, y });
    if (!result.ok) throw new RoomError(result.code, result.message);
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(room.code);
    return view;
  }

  finishPoolShot(roomCode, shotId) {
    const room = this.rooms.get(roomCode);
    if (!room || room.gameId !== "8-ball-pool" || room.game?.phase !== "animating"
      || room.game.lastShot?.id !== shotId) return null;
    if (room.poolShotTimer) this.cancelTimeout(room.poolShotTimer);
    room.poolShotTimer = null;
    room.game = finishPoolShotAnimation(room.game);
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(roomCode);
    return view;
  }

  getActivePoolMembership(socketId, roomCode) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before playing 8 Ball Pool.");
    }
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "8-ball-pool" || !room.game || room.status !== "started") {
      throw new RoomError("GAME_NOT_SUPPORTED", "Pool actions are not available in this room.");
    }
    return { room, playerId: membership.playerId };
  }

  rollLudo(socketId, { roomCode } = {}) {
    const { room, playerId } = this.getActiveLudoMembership(socketId, roomCode);
    const result = rollLudoDie(room.game, playerId, this.rollDie());
    if (!result.ok) throw new RoomError(result.code, result.message);
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(room.code);
    return view;
  }

  moveLudo(socketId, { roomCode, tokenIndex } = {}) {
    const { room, playerId } = this.getActiveLudoMembership(socketId, roomCode);
    const result = moveLudoToken(room.game, playerId, tokenIndex);
    if (!result.ok) throw new RoomError(result.code, result.message);
    this.recordCompletedMatch(room, result.game);
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(room.code);
    return view;
  }

  surrenderLudo(socketId, { roomCode } = {}) {
    const { room, playerId } = this.getActiveLudoMembership(socketId, roomCode);
    const result = surrenderLudoGame(room.game, playerId);
    if (!result.ok) throw new RoomError(result.code, result.message);
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(room.code);
    return view;
  }

  getActiveLudoMembership(socketId, roomCode) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before playing Ludo.");
    }
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "ludo" || !room.game || room.status !== "started") {
      throw new RoomError("GAME_NOT_SUPPORTED", "Ludo moves are not available in this room.");
    }
    return { room, playerId: membership.playerId };
  }

  requestTicTacToeRematch(socketId, { roomCode } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before requesting a rematch.");
    }

    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "tic-tac-toe" || !room.game) {
      throw new RoomError("GAME_NOT_SUPPORTED", "Rematches are not available for this game yet.");
    }

    const result = addTicTacToeRematchVote(room.game, membership.playerId);
    if (!result.ok) throw new RoomError(result.code, result.message);

    room.game = result.game;
    this.startRematchIfReady(room);
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  requestConnectFourRematch(socketId, { roomCode } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before requesting a rematch.");
    }

    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId !== "connect-4" || !room.game) {
      throw new RoomError("GAME_NOT_SUPPORTED", "Rematches are not available for this game yet.");
    }

    const result = addConnectFourRematchVote(room.game, membership.playerId);
    if (!result.ok) throw new RoomError(result.code, result.message);

    room.game = result.game;
    this.startRematchIfReady(room);
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  requestGameRematch(socketId, payload = {}) {
    const code = normalizeRoomCode(payload.roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before requesting a rematch.");
    }

    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId === "car-racing") {
      if (!room.game || !["won", "abandoned"].includes(room.game.status)) throw new RoomError("GAME_NOT_FINISHED", "Finish the race before requesting a rematch.");
      if (room.game.rematchVotes.includes(membership.playerId)) throw new RoomError("ALREADY_VOTED", "You already requested a rematch.");
      room.game = { ...room.game, rematchVotes: [...room.game.rematchVotes, membership.playerId] };
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "battleship") {
      const result = addBattleshipRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room, membership.playerId);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "checkers") {
      const result = addCheckersRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "rock-paper-scissors") {
      const result = addRpsRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "chess") {
      const result = addChessRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "tic-tac-toe") return this.requestTicTacToeRematch(socketId, payload);
    if (room.gameId === "connect-4") return this.requestConnectFourRematch(socketId, payload);
    if (room.gameId === "ludo") {
      if (!room.game) throw new RoomError("GAME_NOT_SUPPORTED", "Rematches are not available for this game yet.");
      const result = addLudoRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "snake-and-ladders") {
      if (!room.game) throw new RoomError("GAME_NOT_SUPPORTED", "Rematches are not available for this game yet.");
      const result = addSnakesAndLaddersRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId === "8-ball-pool") {
      if (!room.game) throw new RoomError("GAME_NOT_SUPPORTED", "Rematches are not available for this game yet.");
      const result = addPoolRematchVote(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      room.game = result.game;
      this.startRematchIfReady(room);
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    throw new RoomError("GAME_NOT_SUPPORTED", "Rematches are not available for this game yet.");
  }

  surrenderGame(socketId, { roomCode } = {}) {
    const code = normalizeRoomCode(roomCode, this.codeLength);
    const membership = this.socketMembership.get(socketId);
    if (!membership || membership.roomCode !== code) {
      throw new RoomError("NOT_IN_ROOM", "Join this room before surrendering.");
    }
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("ROOM_NOT_FOUND", "Room not found or expired.");
    if (room.gameId === "ludo") return this.surrenderLudo(socketId, { roomCode: code });
    if (room.gameId === "chess") return this.moveChess(socketId, { roomCode: code, action: "resign" });
    if (room.gameId === "battleship") return this.moveBattleship(socketId, { roomCode: code, action: "resign" });
    if (room.gameId === "snake-and-ladders") {
      if (!room.game || room.status !== "started") {
        throw new RoomError("GAME_NOT_SUPPORTED", "Surrender is not available for this game.");
      }
      const result = surrenderSnakesAndLaddersGame(room.game, membership.playerId);
      if (!result.ok) throw new RoomError(result.code, result.message);
      if (room.snakesAndLaddersTimer) this.cancelTimeout(room.snakesAndLaddersTimer);
      room.snakesAndLaddersTimer = null;
      room.game = result.game;
      const view = this.serializeRoom(room);
      this.notifyRoomUpdated(code);
      return view;
    }
    if (room.gameId !== "8-ball-pool" || !room.game || room.status !== "started") {
      throw new RoomError("GAME_NOT_SUPPORTED", "Surrender is not available for this game.");
    }
    const result = surrenderPoolGame(room.game, membership.playerId);
    if (!result.ok) throw new RoomError(result.code, result.message);
    if (room.poolShotTimer) this.cancelTimeout(room.poolShotTimer);
    room.poolShotTimer = null;
    room.game = result.game;
    const view = this.serializeRoom(room);
    this.notifyRoomUpdated(code);
    return view;
  }

  leaveRoom(socketId) {
    const membership = this.socketMembership.get(socketId);
    if (!membership) return null;

    this.socketMembership.delete(socketId);
    this.removePlayer(membership.roomCode, membership.playerId);
    return membership.roomCode;
  }

  disconnect(socketId) {
    const membership = this.socketMembership.get(socketId);
    if (!membership) return null;

    this.socketMembership.delete(socketId);
    const room = this.rooms.get(membership.roomCode);
    const player = room?.players.get(membership.playerId);
    if (!player || player.socketId !== socketId) return null;

    player.socketId = null;
    player.connected = false;
    player.disconnectedAt = this.now();
    player.reconnectTimer = this.scheduleTimeout(
      () => this.removeDisconnectedPlayer(membership.roomCode, player.id),
      this.reconnectGraceMs,
    );
    player.reconnectTimer?.unref?.();
    this.notifyRoomUpdated(membership.roomCode);
    return membership.roomCode;
  }

  getRoom(roomCode) {
    const room = this.rooms.get(roomCode);
    return room ? this.serializeRoom(room) : null;
  }

  getRoomForPlayer(roomCode, playerId) {
    const room = this.rooms.get(roomCode);
    if (!room || !room.players.has(playerId)) return null;
    return this.serializeRoom(room, playerId);
  }

  getRoomForSocket(socketId) {
    const membership = this.socketMembership.get(socketId);
    if (!membership) return null;
    const room = this.rooms.get(membership.roomCode);
    const player = room?.players.get(membership.playerId);
    if (!room || !player) return null;
    return {
      roomCode: room.code,
      gameId: room.gameId,
      gameName: room.gameName,
      status: room.status,
      accountId: player.accountId,
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers,
    };
  }

  getRoomForAccount(accountId, roomCode) {
    if (!accountId) return null;
    const room = this.rooms.get(roomCode);
    const player = room && [...room.players.values()].find((roomPlayer) => roomPlayer.accountId === accountId);
    if (!room || !player) return null;
    return {
      roomCode: room.code,
      gameId: room.gameId,
      gameName: room.gameName,
      status: room.status,
      accountId: player.accountId,
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers,
    };
  }

  getAccountActivity(accountId) {
    if (!accountId) return null;
    for (const room of this.rooms.values()) {
      const player = [...room.players.values()].find((roomPlayer) => roomPlayer.accountId === accountId);
      if (player) {
        return {
          gameName: room.gameName,
          roomStatus: room.status,
          isPlaying: room.status === "started",
        };
      }
    }
    return null;
  }

  notifyRoomUpdated(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) return;
    const playerUpdates = room.gameId === "battleship"
      ? [...room.players.values()].filter((player) => player.connected && player.socketId)
        .map((player) => ({ socketId: player.socketId, room: this.serializeRoom(room, player.id) }))
      : [];
    this.emit("roomUpdated", { roomCode, room: this.serializeRoom(room), playerUpdates });
  }

  updatePlayerCustomization(accountId, customization) {
    let updated = 0;
    for (const room of this.rooms.values()) {
      const player = [...room.players.values()].find((candidate) => candidate.accountId === accountId);
      if (!player) continue;
      player.customization = customization;
      if (room.game?.players) {
        room.game.players = room.game.players.map((gamePlayer) => gamePlayer.playerId === player.id
          ? { ...gamePlayer, customization }
          : gamePlayer);
      }
      this.notifyRoomUpdated(room.code);
      updated += 1;
    }
    return updated;
  }

  createPlayer(name, socketId, accountId = null, avatarUrl = null, customization = {}) {
    const resumeToken = randomBytes(32).toString("base64url");
    return {
      resumeToken,
      player: {
        id: randomUUID(),
        name,
        accountId,
        avatarUrl: typeof avatarUrl === "string" ? avatarUrl : null,
        customization: customization && typeof customization === "object" ? customization : {},
        socketId,
        resumeTokenHash: hashToken(resumeToken),
        connected: true,
        disconnectedAt: null,
        reconnectTimer: null,
        reconnectExpired: false,
        racingReady: false,
        joinedAt: this.now(),
      },
    };
  }

  recordCompletedMatch(room, game) {
    if (room.matchRecorded || !["won", "draw"].includes(game.status)) return;
    const roomPlayers = game.players.map((gamePlayer) => room.players.get(gamePlayer.playerId));
    const accountIds = roomPlayers.map((player, index) => player?.accountId ?? (room.gameId === "car-racing" ? game.players[index]?.accountId ?? null : null));
    if (accountIds.some((id) => !id) || new Set(accountIds).size !== accountIds.length) return;

    const participants = game.players.map((gamePlayer) => ({
      playerId: room.players.get(gamePlayer.playerId)?.accountId ?? gamePlayer.accountId,
      outcome: game.status === "draw"
        ? "draw"
        : game.winnerPlayerId === gamePlayer.playerId ? "win" : "loss",
    }));
    try {
      this.onMatchCompleted({
        matchId: room.matchId,
        gameId: room.gameId,
        finishedAt: this.now(),
        status: game.status,
        participants,
        details: room.gameId === "car-racing" ? {
        trackId: game.trackId,
        laps: game.laps,
        collisionsEnabled: game.collisionsEnabled,
        nitroEnabled: game.nitroEnabled,
        durationMs: game.startedAt === null ? 0 : game.finishedAt - game.startedAt,
        results: game.players.map((runner) => ({
          playerId: runner.accountId ?? room.players.get(runner.playerId)?.accountId ?? null,
          position: runner.finishPosition,
          finishedAt: runner.finishedAt,
          dnf: runner.dnf,
        })),
      } : room.gameId === "rock-paper-scissors" ? {
          bestOf: game.bestOf,
          scores: Object.fromEntries(game.players.map(({ playerId }) => [room.players.get(playerId).accountId, game.scores[playerId]])),
          rounds: game.roundHistory.map((round) => ({
            round: round.round,
            outcome: round.outcome,
            winnerPlayerId: round.winnerPlayerId ? room.players.get(round.winnerPlayerId).accountId : null,
            choices: Object.fromEntries(game.players.map(({ playerId }) => [room.players.get(playerId).accountId, round.choices[playerId]])),
          })),
        } : room.gameId === "battleship" ? {
          durationMs: game.battleStartedAt === null ? 0 : game.finishedAt - game.battleStartedAt,
          players: Object.fromEntries(game.players.map(({ playerId }) => [room.players.get(playerId).accountId, { ...game.statistics[playerId] }])),
          attacks: game.attackHistory.length,
        } : {},
      });
      room.matchRecorded = true;
      this.emit("matchCompleted", {
        gameId: room.gameId,
        matchId: room.matchId,
        participants: participants.map(({ playerId }) => playerId),
      });
    } catch (error) {
      throw new RoomError("MATCH_RECORDING_FAILED", "Could not save the match result. Please retry your move.", { cause: error });
    }
  }

  assertSocketIsAvailable(socketId) {
    if (this.socketMembership.has(socketId)) {
      throw new RoomError("ALREADY_IN_ROOM", "Leave your current room before joining another.");
    }
  }

  makeSession(room, player, resumeToken) {
    return {
      room: this.serializeRoom(room, player.id),
      session: {
        roomCode: room.code,
        playerId: player.id,
        playerName: player.name,
        resumeToken,
      },
    };
  }

  serializeRoom(room, viewerPlayerId = null) {
    const game = room.gameId === "car-racing" && room.game
      ? serializeRacingState(room.game, this.now())
      : room.gameId === "battleship" && room.game
      ? serializeBattleshipState(room.game, viewerPlayerId, this.now())
      : room.gameId === "checkers" && room.game
      ? refreshCheckersState(room.game, this.now())
      : room.gameId === "rock-paper-scissors" && room.game
      ? serializeRockPaperScissorsState(room.game, this.now())
      : room.gameId === "chess" && room.game
      ? refreshChessState(room.game, this.now())
      : room.gameId === "8-ball-pool" && room.game?.phase === "animating"
      ? { ...room.game, animationRemainingMs: Math.max(0, room.game.animationEndsAt - this.now()) }
      : room.gameId === "snake-and-ladders" && room.game?.phase === "animating"
        ? { ...room.game, animationRemainingMs: Math.max(0, room.game.animationEndsAt - this.now()) }
      : room.game;
    return {
      code: room.code,
      gameId: room.gameId,
      gameName: room.gameName,
      minPlayers: room.minPlayers,
      maxPlayers: room.maxPlayers,
      hostPlayerId: room.hostPlayerId,
      status: room.status,
      startedAt: room.startedAt,
      raceOptions: room.racingOptions,
      game,
      players: [...room.players.values()].map((player) => ({
        id: player.id,
        name: player.name,
        avatarUrl: player.avatarUrl,
        customization: player.customization ?? {},
        isHost: player.id === room.hostPlayerId,
        status: player.connected ? "connected" : "reconnecting",
        ...(room.gameId === "car-racing" ? { isReady: Boolean(player.racingReady) } : {}),
      })),
    };
  }

  removeDisconnectedPlayer(roomCode, playerId) {
    const room = this.rooms.get(roomCode);
    const player = room?.players.get(playerId);
    if (!room || !player || player.connected) return;
    if (room.gameId === "car-racing" && ["countdown", "racing"].includes(room.game?.status)) {
      player.reconnectTimer = null;
      player.reconnectExpired = true;
      this.removePlayer(roomCode, playerId);
      return;
    }
    this.removePlayer(roomCode, playerId);
  }

  removePlayer(roomCode, playerId) {
    const room = this.rooms.get(roomCode);
    const player = room?.players.get(playerId);
    if (!room || !player) return;

    if (room.gameId === "car-racing" && ["countdown", "racing"].includes(room.game?.status)) {
      if (player.reconnectTimer) this.cancelTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
      player.connected = false;
      player.socketId = null;
      player.disconnectedAt = this.now();
      player.reconnectExpired = true;
      room.game = forfeitRacingPlayer(room.game, playerId, this.now());
      if (player.socketId) this.socketMembership.delete(player.socketId);
      room.players.delete(playerId);
      if (room.hostPlayerId === playerId) room.hostPlayerId = [...room.players.values()].find((candidate) => candidate.connected)?.id ?? null;
      if (room.game.status === "won") {
        this.clearRacingTick(room);
        this.recordCompletedMatch(room, room.game);
      }
      if (room.players.size === 0) {
        this.clearRacingTick(room);
        this.rooms.delete(roomCode);
        this.emit("roomClosed", { roomCode });
        return;
      }
      this.notifyRoomUpdated(roomCode);
      return;
    }

    if (player.reconnectTimer) {
      this.cancelTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
    }
    if (player.socketId) this.socketMembership.delete(player.socketId);
    room.players.delete(playerId);

    this.clearChessClock(room);
    this.clearCheckersClock(room);
    this.clearRpsTimer(room);
    this.clearBattleshipPlacement(room);
    this.clearRacingTick(room);

    if (room.poolShotTimer) {
      this.cancelTimeout(room.poolShotTimer);
      room.poolShotTimer = null;
    }
    if (room.snakesAndLaddersTimer) {
      this.cancelTimeout(room.snakesAndLaddersTimer);
      room.snakesAndLaddersTimer = null;
    }

    if (room.gameId === "car-racing" && ["won", "abandoned"].includes(room.game?.status)) {
      room.game = { ...room.game, phase: "finished" };
    } else if (["8-ball-pool", "snake-and-ladders"].includes(room.gameId) && room.game?.status === "won") {
      room.game = { ...room.game, phase: "finished", pendingTransition: null, animationEndsAt: null };
    } else if (room.game && room.game.status !== "abandoned") {
      room.game = {
        ...room.game,
        status: "abandoned",
        phase: room.game.phase ? "finished" : room.game.phase,
        currentPlayerId: null,
        abandonedPlayerId: playerId,
        pendingTransition: null,
        animationEndsAt: null,
      };
    }

    if (room.hostPlayerId === playerId) {
      const nextHost = [...room.players.values()].find((candidate) => candidate.connected);
      room.hostPlayerId = nextHost?.id ?? null;
    }

    if (room.players.size === 0) {
      this.rooms.delete(roomCode);
      this.emit("roomClosed", { roomCode });
      return;
    }

    this.notifyRoomUpdated(roomCode);
  }

  startRematchIfReady(room) {
    const game = room.game;
    if (!game || !game.rematchVotes.length) return false;

    const allGamePlayers = game.players.map(({ playerId }) => room.players.get(playerId));
    const gamePlayers = room.gameId === "car-racing" ? allGamePlayers.filter(Boolean) : allGamePlayers;
    if (room.gameId === "car-racing") {
      if (gamePlayers.length < 2 || gamePlayers.some((player) => !player.connected)
        || !gamePlayers.every((player) => game.rematchVotes.includes(player.id))) return false;
    } else if (gamePlayers.some((player) => !player) || gamePlayers.some((player) => !player?.connected)
      || !game.players.every(({ playerId }) => game.rematchVotes.includes(playerId))) return false;

    if (room.gameId === "car-racing") {
      this.clearRacingTick(room);
      room.startedAt = this.now();
      room.game = createRacingState(gamePlayers, room.racingOptions, room.startedAt);
      this.scheduleRacingTick(room);
    } else if (room.gameId === "battleship") {
      room.game = createBattleshipState(gamePlayers, { now: this.now() });
      room.startedAt = this.now();
      this.scheduleBattleshipPlacement(room);
    } else if (room.gameId === "checkers") {
      room.game = createCheckersState([gamePlayers[1], gamePlayers[0]], { now: this.now() });
      room.startedAt = this.now();
      this.scheduleCheckersClock(room);
    } else if (room.gameId === "rock-paper-scissors") {
      room.game = createRockPaperScissorsState(gamePlayers, { ...room.rpsOptions, now: this.now() });
      room.startedAt = this.now();
    } else if (room.gameId === "chess") {
      room.game = createChessState([gamePlayers[1], gamePlayers[0]], { ...room.chessOptions, now: this.now() });
      room.startedAt = this.now();
      this.scheduleChessClock(room);
    } else if (room.gameId === "tic-tac-toe") {
      room.game = createTicTacToeState(gamePlayers);
    } else if (room.gameId === "connect-4") {
      room.game = createConnectFourState(gamePlayers, game.scores);
    } else if (room.gameId === "ludo") {
      room.game = createLudoState(gamePlayers, { startedAt: this.now() });
    } else if (room.gameId === "snake-and-ladders") {
      room.game = createSnakesAndLaddersState(gamePlayers, { startedAt: this.now() });
    } else if (room.gameId === "8-ball-pool") {
      room.game = createEightBallPoolState(gamePlayers, { startedAt: this.now() });
    } else {
      return false;
    }
    room.matchId = randomUUID();
    room.matchRecorded = false;
    return true;
  }
}

