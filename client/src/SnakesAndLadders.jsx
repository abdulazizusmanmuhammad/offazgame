import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clock3, Flag, Home, LogOut, RotateCcw, Search, Sparkles, Trophy, Volume2, VolumeX } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./SnakesAndLadders.css";

const BOARD_SIZE = 1000;
const DICE_ANIMATION_MS = 650;
const STEP_ANIMATION_MS = 165;
const SPECIAL_ANIMATION_MS = 520;
const LADDER_LINKS = [[2, 38], [7, 14], [8, 31], [15, 26], [21, 42], [28, 84], [36, 44], [51, 67], [71, 91], [78, 98]];
const SNAKE_LINKS = [[16, 6], [46, 25], [49, 11], [62, 19], [64, 60], [74, 53], [89, 68], [92, 88], [95, 75], [99, 80]];
const PLAYER_COLORS = {
  red: "#ff5576",
  blue: "#50aaff",
  yellow: "#ffd553",
  green: "#56dea6",
};

function squarePoint(square) {
  const zeroBased = square - 1;
  const rowFromBottom = Math.floor(zeroBased / 10);
  const positionInRow = zeroBased % 10;
  const column = rowFromBottom % 2 === 0 ? positionInRow : 9 - positionInRow;
  const row = 9 - rowFromBottom;
  return { x: column * 100 + 50, y: row * 100 + 50 };
}

function squareForBoardCell(row, column) {
  const rowFromBottom = 9 - row;
  const positionInRow = rowFromBottom % 2 === 0 ? column : 9 - column;
  return rowFromBottom * 10 + positionInRow + 1;
}

function currentAnimatedPoint(game, player, elapsedMs) {
  const turn = game.lastTurn;
  if (game.phase !== "animating" || !turn || turn.playerId !== player.playerId) return player.position;
  const walkingMs = Math.max(0, elapsedMs - DICE_ANIMATION_MS);
  const pathProgress = walkingMs / STEP_ANIMATION_MS;
  if (turn.path.length && pathProgress < turn.path.length) {
    const pathIndex = Math.floor(pathProgress);
    const fromSquare = pathIndex === 0 ? turn.from : turn.path[pathIndex - 1];
    const toSquare = turn.path[pathIndex];
    const amount = pathProgress - pathIndex;
    const from = fromSquare === 0 ? squarePoint(1) : squarePoint(fromSquare);
    const to = squarePoint(toSquare);
    return {
      x: from.x + (to.x - from.x) * amount,
      y: from.y + (to.y - from.y) * amount,
      square: toSquare,
    };
  }

  if (turn.special) {
    const specialProgress = Math.min(1, Math.max(0,
      (walkingMs - turn.path.length * STEP_ANIMATION_MS) / SPECIAL_ANIMATION_MS));
    const from = squarePoint(turn.special.from);
    const to = squarePoint(turn.special.to);
    const eased = turn.special.type === "ladder"
      ? specialProgress * specialProgress * (3 - 2 * specialProgress)
      : 1 - ((1 - specialProgress) ** 2);
    return {
      x: from.x + (to.x - from.x) * eased,
      y: from.y + (to.y - from.y) * eased,
      square: specialProgress >= 1 ? turn.to : turn.landedOn,
    };
  }

  return turn.to;
}

function playAudioCue(audioRef, enabled, kind) {
  if (!enabled || typeof window === "undefined") return;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioRef.current) audioRef.current = new AudioContextClass();
    const context = audioRef.current;
    void context.resume();
    const notes = kind === "win" ? [523, 659, 784, 1047]
      : kind === "ladder" ? [392, 494, 659]
        : kind === "snake" ? [440, 330, 220]
          : [185, 255, 345, 270];
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const startAt = context.currentTime + index * (kind === "roll" ? 0.075 : 0.11);
      oscillator.type = kind === "roll" ? "triangle" : "sine";
      oscillator.frequency.setValueAtTime(frequency, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(kind === "roll" ? 0.045 : 0.065, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.13);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(startAt);
      oscillator.stop(startAt + 0.14);
    });
  } catch {
    // Audio is optional; gameplay remains available if a browser blocks sound.
  }
}

function formatClock(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function ladderPath(from, to, index) {
  const first = squarePoint(from);
  const second = squarePoint(to);
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  const length = Math.hypot(dx, dy) || 1;
  const normalX = (-dy / length) * 8;
  const normalY = (dx / length) * 8;
  const inset = 0.1;
  const railOne = { x1: first.x + dx * inset + normalX, y1: first.y + dy * inset + normalY, x2: second.x - dx * inset + normalX, y2: second.y - dy * inset + normalY };
  const railTwo = { x1: first.x + dx * inset - normalX, y1: first.y + dy * inset - normalY, x2: second.x - dx * inset - normalX, y2: second.y - dy * inset - normalY };
  const rungs = Array.from({ length: Math.max(4, Math.min(8, Math.floor(length / 95))) }, (_, rungIndex) => {
    const fraction = 0.16 + (rungIndex / Math.max(1, Math.floor(length / 95) - 1)) * 0.68;
    const centerX = first.x + dx * fraction;
    const centerY = first.y + dy * fraction;
    return <line key={`${index}-${rungIndex}`} x1={centerX + normalX} y1={centerY + normalY} x2={centerX - normalX} y2={centerY - normalY} className="snakes-ladder-rung" />;
  });
  return (
    <g key={`ladder-${from}`} className="snakes-ladder-art">
      <line {...railOne} className="snakes-ladder-shadow" />
      <line {...railTwo} className="snakes-ladder-shadow" />
      <line {...railOne} className="snakes-ladder-rail" />
      <line {...railTwo} className="snakes-ladder-rail" />
      {rungs}
      <circle cx={first.x} cy={first.y} r="17" className="snakes-link-glow ladder-glow" />
      <circle cx={second.x} cy={second.y} r="14" className="snakes-link-glow ladder-glow" />
    </g>
  );
}

function snakePath(from, to, index) {
  const first = squarePoint(from);
  const second = squarePoint(to);
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  const bend = (index % 2 === 0 ? 1 : -1) * Math.min(145, Math.max(70, Math.abs(dx) * 0.55 + 55));
  const controlOne = { x: first.x + dx * 0.34 + bend, y: first.y + dy * 0.28 };
  const controlTwo = { x: first.x + dx * 0.68 - bend, y: first.y + dy * 0.73 };
  return (
    <g key={`snake-${from}`} className="snakes-snake-art">
      <path d={`M ${first.x} ${first.y} C ${controlOne.x} ${controlOne.y}, ${controlTwo.x} ${controlTwo.y}, ${second.x} ${second.y}`} className="snakes-snake-shadow" />
      <path d={`M ${first.x} ${first.y} C ${controlOne.x} ${controlOne.y}, ${controlTwo.x} ${controlTwo.y}, ${second.x} ${second.y}`} className="snakes-snake-body" />
      <path d={`M ${first.x} ${first.y} C ${controlOne.x} ${controlOne.y}, ${controlTwo.x} ${controlTwo.y}, ${second.x} ${second.y}`} className="snakes-snake-highlight" />
      <circle cx={first.x} cy={first.y} r="17" className="snakes-snake-head" />
      <circle cx={first.x - 5} cy={first.y - 4} r="2.5" className="snakes-snake-eye" />
      <circle cx={first.x + 5} cy={first.y - 4} r="2.5" className="snakes-snake-eye" />
      <path d={`M ${first.x - 5} ${first.y + 5} Q ${first.x} ${first.y + 11} ${first.x + 5} ${first.y + 5}`} className="snakes-snake-mouth" />
      <circle cx={second.x} cy={second.y} r="8" className="snakes-snake-tail" />
    </g>
  );
}

export default function SnakesAndLadders({
  room,
  playerId,
  connected,
  onRoll,
  onSurrender,
  onRematch,
  onFindAnother,
  onReturnToLobby,
  onReturnToDashboard,
}) {
  const game = room.game;
  const audioRef = useRef(null);
  const lastSoundedTurn = useRef(null);
  const victorySoundPlayed = useRef(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [rollingBusy, setRollingBusy] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [animationElapsed, setAnimationElapsed] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const remainingMs = game.animationRemainingMs ?? game.lastTurn?.durationMs ?? 0;
  const lastTurn = game.lastTurn;
  const currentPlayer = game.players.find((player) => player.playerId === game.currentPlayerId);
  const winner = game.players.find((player) => player.playerId === game.winnerPlayerId);
  const victoryEffect = winner?.customization?.["victory-effect"];
  const localCustomization = game.players.find((player) => player.playerId === playerId)?.customization ?? {};
  const boardTheme = localCustomization["board-theme"];
  const diceSkin = localCustomization["dice-skin"];
  const abandoned = game.players.find((player) => player.playerId === game.abandonedPlayerId);
  const isMyTurn = connected && game.status === "playing" && game.currentPlayerId === playerId;
  const canRoll = isMyTurn && game.phase === "roll" && !rollingBusy;
  const squares = useMemo(() => Array.from({ length: 100 }, (_, index) => {
    const row = Math.floor(index / 10);
    const column = index % 10;
    const number = squareForBoardCell(row, column);
    return { row, column, number };
  }), []);

  useEffect(() => () => {
    if (audioRef.current) void audioRef.current.close();
  }, []);

  useEffect(() => {
    const startedAt = game.startedAt ?? room.startedAt ?? Date.now();
    const update = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    if (game.status !== "playing") return undefined;
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [game.startedAt, game.status, room.startedAt]);

  useEffect(() => {
    if (game.phase !== "animating" || !lastTurn) return undefined;
    const duration = lastTurn.durationMs;
    const elapsedBeforeMount = Math.max(0, duration - remainingMs);
    let frameHandle;
    const startedAt = performance.now() - elapsedBeforeMount;
    const tick = (now) => {
      setAnimationElapsed(Math.min(duration, Math.max(0, now - startedAt)));
      if (now - startedAt < duration) frameHandle = window.requestAnimationFrame(tick);
    };
    frameHandle = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameHandle);
  }, [game.phase, lastTurn, remainingMs]);

  const playEffect = useCallback((kind) => playAudioCue(audioRef, soundEnabled, kind), [soundEnabled]);

  useEffect(() => {
    if (game.status === "playing") victorySoundPlayed.current = false;
    if (lastTurn && lastTurn.id !== lastSoundedTurn.current) {
      lastSoundedTurn.current = lastTurn.id;
      if (lastTurn.special?.type) playEffect(lastTurn.special.type);
    }
    if (game.status === "won" && game.phase === "finished" && !victorySoundPlayed.current) {
      victorySoundPlayed.current = true;
      playEffect("win");
    }
  }, [lastTurn, game.status, game.phase, playEffect]);

  const roll = async () => {
    if (!canRoll) return;
    setRollingBusy(true);
    playEffect("roll");
    try { await onRoll(); } finally { setRollingBusy(false); }
  };

  const surrender = () => {
    if (window.confirm("Leave this Snakes and Ladders match? It will be marked abandoned and will not award coins or ranking points.")) {
      onSurrender();
    }
  };

  const displayPositions = game.players.map((player) => currentAnimatedPoint(game, player, animationElapsed));
  const activeTurn = game.phase === "animating";
  const statusText = game.status === "won"
    ? `${winner?.playerName ?? "A player"} reached square 100!`
    : game.status === "abandoned" ? `${abandoned?.playerName ?? "A player"} left the match.`
      : !connected ? "Reconnecting to the board…"
        : activeTurn ? `${game.lastTurn.playerName} rolled ${game.lastTurn.dieValue}…`
          : isMyTurn ? "Your turn — roll the dice"
            : `${currentPlayer?.playerName ?? "Opponent"}'s turn`;

  return (
    <section className="snakes-game" aria-label="Snakes and Ladders match">
      <header className="snakes-header">
        <div>
          <span className="snakes-eyebrow">OFFAZGAME · MULTIPLAYER</span>
          <h2>Snakes and Ladders</h2>
          <p className={`snakes-status ${game.status} ${activeTurn ? "animating" : ""}`} role="status" aria-live="polite">{statusText}</p>
        </div>
        <div className="snakes-header-actions">
          <div className="snakes-clock"><Clock3 size={15} /><span>{formatClock(elapsedSeconds)}</span><small>GAME TIME</small></div>
          <button type="button" className="snakes-icon-button" onClick={() => setSoundEnabled((enabled) => !enabled)} aria-pressed={soundEnabled} aria-label={soundEnabled ? "Turn sound off" : "Turn sound on"} title={soundEnabled ? "Sound on" : "Sound off"}>{soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}<span>{soundEnabled ? "Sound on" : "Sound off"}</span></button>
          <button type="button" className="snakes-icon-button" onClick={() => setRulesOpen((open) => !open)} aria-expanded={rulesOpen}><Sparkles size={15} /><span>How to play</span></button>
        </div>
      </header>

      <div className="snakes-player-strip" aria-label="Players">
        {game.players.map((player, index) => {
          const active = player.playerId === game.currentPlayerId && game.status === "playing";
          return (
            <article className={`snakes-player ${player.color} ${active ? "active" : ""} ${player.playerId === playerId ? "you" : ""}`} key={player.playerId}>
              <PlayerAvatar player={{ username: player.playerName, avatarUrl: player.avatarUrl, customization: player.customization }} className="snakes-avatar" />
              <div className="snakes-player-copy"><strong>{player.playerName}{player.playerId === playerId ? " (You)" : ""}</strong><small>{player.position ? `Square ${player.position}` : "At the starting line"} · {player.turns} turns</small></div>
              <span className="snakes-rank-number">{String(index + 1).padStart(2, "0")}</span>
              {active && <span className="snakes-turn-chip">YOUR TURN</span>}
            </article>
          );
        })}
      </div>

      {rulesOpen && <aside className="snakes-rules"><strong>Race to square 100</strong><p>Roll once each turn. Climb when you land at a ladder's foot and slide down when you land on a snake's head. You need an exact roll to finish; an overshoot keeps you in place and passes the turn.</p></aside>}

      <div className="snakes-play-area">
        <div className={`snakes-board-frame${boardTheme ? " themed" : ""}`} style={boardTheme ? { "--snakes-board-theme": boardTheme.background, "--snakes-board-accent": boardTheme.accent } : undefined}>
          <div className="snakes-board-surface">
            <div className="snakes-board" role="grid" aria-label="Snakes and Ladders board, 10 by 10 squares">
              {squares.map(({ row, column, number }) => (
                <div className={`snakes-cell${(Math.floor(number / 10) + number) % 2 ? " shade-a" : " shade-b"}${number === 1 ? " start-square" : ""}${number === 100 ? " finish-square" : ""}`} style={{ gridRow: row + 1, gridColumn: column + 1 }} key={number} role="gridcell" aria-label={`Square ${number}${number === 1 ? ", start" : number === 100 ? ", finish" : ""}`}>
                  <span>{number}</span>
                  {number === 1 && <small>START</small>}
                  {number === 100 && <small>FINISH</small>}
                </div>
              ))}
              <svg className="snakes-board-art" viewBox={`0 0 ${BOARD_SIZE} ${BOARD_SIZE}`} aria-hidden="true">
                <defs>
                  <linearGradient id="snakes-ladder-gradient" x1="0" y1="1" x2="0.9" y2="0"><stop offset="0" stopColor="#ffd35f" /><stop offset="0.52" stopColor="#ff9a49" /><stop offset="1" stopColor="#fff1a1" /></linearGradient>
                  <linearGradient id="snakes-serpent-gradient" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fb5c8a" /><stop offset="0.55" stopColor="#c93ff3" /><stop offset="1" stopColor="#7559ff" /></linearGradient>
                </defs>
                {LADDER_LINKS.map(([from, to], index) => ladderPath(from, to, index))}
                {SNAKE_LINKS.map(([from, to], index) => snakePath(from, to, index))}
              </svg>
              <div className="snakes-tokens" aria-label="Player pieces">
                {game.players.map((player, index) => {
                  const shown = displayPositions[index];
                  if (typeof shown === "number" && shown === 0) return null;
                  const point = typeof shown === "number" ? squarePoint(shown) : shown;
                  const stacked = game.players.filter((candidate) => candidate.playerId !== player.playerId && candidate.position === player.position).length;
                  const offset = stacked ? (index % 2 ? 11 : -11) : 0;
                  return <span className={`snakes-token ${player.color}${player.playerId === game.lastTurn?.playerId && activeTurn ? " moving" : ""}${game.lastTurn?.special?.type === "ladder" && player.playerId === game.lastTurn.playerId && activeTurn ? " climbing" : ""}${game.lastTurn?.special?.type === "snake" && player.playerId === game.lastTurn.playerId && activeTurn ? " sliding" : ""}`} key={player.playerId} style={{ left: `${(point.x / BOARD_SIZE) * 100}%`, top: `${(point.y / BOARD_SIZE) * 100}%`, "--token-color": PLAYER_COLORS[player.color], "--stack-offset": `${offset}px` }} aria-label={`${player.playerName}, square ${player.position}`}><PlayerAvatar player={{ username: player.playerName, avatarUrl: player.avatarUrl, customization: player.customization }} className="snakes-token-avatar" /><i /></span>;
                })}
              </div>
            </div>
          </div>
          <div className="snakes-board-caption"><span>100 SQUARES · ONE FINISH LINE</span><span>ROOM {room.code}</span></div>
        </div>

        <aside className="snakes-control-panel">
          <div className={`snakes-die ${activeTurn ? "rolling" : ""}${diceSkin ? " themed" : ""}`} style={diceSkin ? { "--snakes-dice-theme": diceSkin.background, "--snakes-dice-accent": diceSkin.accent } : undefined} key={game.turnCount} role="img" aria-label={`Dice result ${activeTurn ? game.lastTurn?.dieValue : game.lastTurn?.dieValue ?? "not rolled"}`}>
            <span>{activeTurn || rollingBusy ? "✦" : game.lastTurn?.dieValue ?? "?"}</span>
            <i /><i /><i />
          </div>
          <p className="snakes-roll-summary">{activeTurn ? `Rolling ${game.lastTurn.dieValue}` : game.lastTurn ? `Last roll · ${game.lastTurn.dieValue}` : "Ready to roll"}</p>

          {game.status === "playing" ? (
            <>
              <button type="button" className="snakes-action primary" onClick={roll} disabled={!canRoll}><Sparkles size={16} />{rollingBusy ? "Rolling…" : "Roll the dice"}</button>
              <p className="snakes-control-hint">The server rolls for you. Your piece moves when the result is confirmed.</p>
              <button type="button" className="snakes-action subtle" onClick={() => onReturnToLobby()}><Home size={15} /> Return to lobby</button>
              <button type="button" className="snakes-action warning" onClick={surrender} disabled={!connected}><Flag size={15} /> Leave match</button>
            </>
          ) : (
            <>
              {winner && game.phase === "finished" && <div className={`snakes-victory${victoryEffect ? " has-effect" : ""}`}><div className="snakes-confetti" aria-hidden="true">{Array.from({ length: 18 }, (_, index) => <i key={index} style={{ "--confetti-index": index }} />)}</div><span>{victoryEffect?.icon ?? <Trophy size={17} />}</span><strong>{winner.playerName} wins!</strong><small>{victoryEffect?.name ?? "Victory celebration"} · +50 coins · +20 ranking points</small></div>}
              {game.status === "abandoned" && <div className="snakes-abandoned"><Flag size={16} /><strong>Match abandoned</strong><small>No coins or ranking points were awarded.</small></div>}
              <p className="snakes-control-hint">{game.rematchVotes.length} of {game.players.length} rematch requests</p>
              <button type="button" className="snakes-action primary" onClick={onRematch} disabled={!connected || game.phase !== "finished" || game.rematchVotes.includes(playerId)}><RotateCcw size={16} />{game.rematchVotes.includes(playerId) ? "Rematch requested" : "Request rematch"}</button>
              <button type="button" className="snakes-action subtle" onClick={onFindAnother} disabled={!connected}><Search size={15} /> Find another match</button>
              <button type="button" className="snakes-action subtle" onClick={onReturnToLobby}><Home size={15} /> Return to lobby</button>
              <button type="button" className="snakes-action subtle" onClick={onReturnToDashboard}><LogOut size={15} /> Return to dashboard</button>
            </>
          )}
          <section className="snakes-history">
            <h3>Turn history</h3>
            {game.turnHistory.length ? game.turnHistory.slice(-6).reverse().map((turn) => (
              <div className={`snakes-history-row ${turn.color}`} key={turn.id}>
                <i />
                <span><strong>{turn.playerName}</strong>{` rolled ${turn.dieValue}`}{turn.special ? ` · ${turn.special.type} ${turn.special.from} → ${turn.special.to}` : turn.overshoot ? " · exact roll needed" : turn.result === "won" ? " · finished!" : ` · square ${turn.to}`}</span>
              </div>
            )) : <p className="snakes-history-empty">Your turns will appear here.</p>}
          </section>
        </aside>
      </div>

      <footer className="snakes-footer"><span>Snakes slide down · Ladders climb up · Exact roll to 100</span><span>Server-verified turns · {game.players.length} players</span></footer>
    </section>
  );
}
