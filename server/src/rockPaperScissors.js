export const ROCK_PAPER_SCISSORS_CHOICES = Object.freeze(["rock", "paper", "scissors"]);
export const ROCK_PAPER_SCISSORS_FORMATS = Object.freeze([1, 3, 5, 7, 9]);

export function normalizeRpsBestOf(bestOf = 3) {
  if (!ROCK_PAPER_SCISSORS_FORMATS.includes(bestOf)) {
    throw new RangeError("Choose a best-of format from 1, 3, 5, 7, or 9.");
  }
  return bestOf;
}

export function createRockPaperScissorsState(players, { bestOf = 3, now = Date.now() } = {}) {
  if (!Array.isArray(players) || players.length !== 2) throw new RangeError("Rock Paper Scissors requires exactly two players.");
  const format = normalizeRpsBestOf(bestOf);
  return {
    players: players.map((player) => ({
      playerId: player.id,
      playerName: player.name,
      avatarUrl: player.avatarUrl ?? null,
      customization: player.customization ?? {},
    })),
    status: "playing",
    phase: "ready",
    bestOf: format,
    roundsRequiredToWin: Math.ceil(format / 2),
    currentRound: 1,
    scores: Object.fromEntries(players.map((player) => [player.id, 0])),
    readyPlayerIds: [],
    submittedPlayerIds: [],
    selections: {},
    roundHistory: [],
    roundResult: null,
    winnerPlayerId: null,
    countdownEndsAt: null,
    revealEndsAt: null,
    startedAt: now,
    finishedAt: null,
    rematchVotes: [],
  };
}

export function markRpsPlayerReady(game, playerId, now = Date.now()) {
  if (game.status !== "playing" || game.phase !== "ready") return { ok: false, code: "NOT_READY_PHASE", message: "The match is not waiting for players to get ready." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this match." };
  if (game.readyPlayerIds.includes(playerId)) return { ok: false, code: "ALREADY_READY", message: "You are already ready." };
  const readyPlayerIds = [...game.readyPlayerIds, playerId];
  return {
    ok: true,
    game: {
      ...game,
      readyPlayerIds,
      phase: readyPlayerIds.length === game.players.length ? "countdown" : "ready",
      countdownEndsAt: readyPlayerIds.length === game.players.length ? now + 3_000 : null,
    },
  };
}

export function startRpsChoosing(game, now = Date.now()) {
  if (game.status !== "playing" || game.phase !== "countdown" || game.countdownEndsAt > now) return game;
  return { ...game, phase: "choosing", countdownEndsAt: null, selections: {}, submittedPlayerIds: [] };
}

function winnerFor(firstChoice, secondChoice) {
  if (firstChoice === secondChoice) return null;
  if ((firstChoice === "rock" && secondChoice === "scissors")
    || (firstChoice === "scissors" && secondChoice === "paper")
    || (firstChoice === "paper" && secondChoice === "rock")) return 0;
  return 1;
}

export function submitRpsChoice(game, playerId, choice, now = Date.now()) {
  if (game.status !== "playing" || game.phase !== "choosing") return { ok: false, code: "NOT_CHOOSING", message: "Wait until the countdown ends before choosing." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this match." };
  if (!ROCK_PAPER_SCISSORS_CHOICES.includes(choice)) return { ok: false, code: "INVALID_CHOICE", message: "Choose rock, paper, or scissors." };
  if (Object.hasOwn(game.selections, playerId)) return { ok: false, code: "CHOICE_LOCKED", message: "Your choice is already locked for this round." };

  const selections = { ...game.selections, [playerId]: choice };
  const submittedPlayerIds = Object.keys(selections);
  if (submittedPlayerIds.length < game.players.length) {
    return { ok: true, game: { ...game, selections, submittedPlayerIds } };
  }

  const [first, second] = game.players;
  const firstChoice = selections[first.playerId];
  const secondChoice = selections[second.playerId];
  const roundWinnerIndex = winnerFor(firstChoice, secondChoice);
  const winnerPlayerId = roundWinnerIndex === null ? null : game.players[roundWinnerIndex].playerId;
  const scores = { ...game.scores };
  if (winnerPlayerId) scores[winnerPlayerId] += 1;
  const roundResult = { winnerPlayerId, outcome: winnerPlayerId ? "win" : "draw", choices: { [first.playerId]: firstChoice, [second.playerId]: secondChoice } };
  const roundHistory = [...game.roundHistory, { round: game.currentRound, ...roundResult }];
  const matchOver = game.currentRound >= game.bestOf;
  const matchWinner = scores[first.playerId] === scores[second.playerId]
    ? null
    : scores[first.playerId] > scores[second.playerId] ? first.playerId : second.playerId;
  const nextGame = {
    ...game,
    scores,
    selections,
    submittedPlayerIds,
    roundResult,
    roundHistory,
    phase: matchOver ? "finished" : "reveal",
    status: matchOver ? matchWinner ? "won" : "draw" : "playing",
    winnerPlayerId: matchOver ? matchWinner : null,
    finishedAt: matchOver ? now : null,
    revealEndsAt: matchOver ? null : now + 1_800,
    rematchVotes: [],
  };
  return { ok: true, game: nextGame };
}

export function startNextRpsRound(game, now = Date.now()) {
  if (game.status !== "playing" || game.phase !== "reveal" || game.revealEndsAt > now) return game;
  return {
    ...game,
    phase: "countdown",
    currentRound: game.currentRound + 1,
    selections: {},
    submittedPlayerIds: [],
    roundResult: null,
    countdownEndsAt: now + 3_000,
    revealEndsAt: null,
  };
}

export function serializeRockPaperScissorsState(game, now = Date.now()) {
  const { selections: _selections, ...publicGame } = game;
  return {
    ...publicGame,
    submittedPlayerIds: Object.keys(game.selections),
    countdownRemainingMs: game.phase === "countdown" ? Math.max(0, game.countdownEndsAt - now) : 0,
    revealRemainingMs: game.phase === "reveal" ? Math.max(0, game.revealEndsAt - now) : 0,
  };
}
export function addRpsRematchVote(game, playerId) {
  if (!game || !["won", "draw"].includes(game.status)) return { ok: false, code: "GAME_NOT_OVER", message: "Finish the match before requesting a rematch." };
  if (!game.players.some((player) => player.playerId === playerId)) return { ok: false, code: "NOT_A_PLAYER", message: "You are not in this match." };
  if (game.rematchVotes.includes(playerId)) return { ok: false, code: "ALREADY_VOTED", message: "You already requested a rematch." };
  return { ok: true, game: { ...game, rematchVotes: [...game.rematchVotes, playerId] } };
}
