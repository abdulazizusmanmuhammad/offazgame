import { useEffect, useMemo, useState } from "react";
import { Clock3, Crown, Flag, LogOut, RotateCcw, Search, Shield, Sparkles } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./Ludo.css";

const TRACK = [
  [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6], [14, 7], [14, 8],
  [13, 8], [12, 8], [11, 8], [10, 8], [9, 8], [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14], [7, 14], [6, 14],
  [6, 13], [6, 12], [6, 11], [6, 10], [6, 9], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8], [0, 7], [0, 6],
  [1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0], [7, 0], [8, 0],
];

const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const HOME_PATHS = {
  red: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5], [7, 6]],
  green: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7], [6, 7]],
  yellow: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9], [7, 8]],
  blue: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7], [8, 7]],
};
const BASE_SPOTS = {
  red: [[10, 1], [10, 4], [13, 1], [13, 4]],
  green: [[1, 1], [1, 4], [4, 1], [4, 4]],
  yellow: [[1, 10], [1, 13], [4, 10], [4, 13]],
  blue: [[10, 10], [10, 13], [13, 10], [13, 13]],
};

function key(row, column) {
  return `${row},${column}`;
}

function formatClock(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function tokenLocation(player, progress, tokenIndex) {
  if (progress < 0) return BASE_SPOTS[player.color][tokenIndex];
  if (progress <= 51) return TRACK[(({ red: 0, green: 39, yellow: 26, blue: 13 })[player.color] + progress) % TRACK.length];
  if (progress <= 57) return HOME_PATHS[player.color][progress - 52];
  return [7, 7];
}

function cellBase(row, column) {
  if (row < 6 && column < 6) return "green";
  if (row < 6 && column > 8) return "yellow";
  if (row > 8 && column < 6) return "red";
  if (row > 8 && column > 8) return "blue";
  return "";
}

export default function Ludo({
  room,
  playerId,
  connected,
  onRoll,
  onMove,
  onSurrender,
  onRematch,
  onFindAnother,
  onReturnToDashboard,
}) {
  const game = room.game;
  const [elapsed, setElapsed] = useState(0);
  const [selectedToken, setSelectedToken] = useState(null);
  const [busy, setBusy] = useState(false);
  const currentPlayer = game.players.find((player) => player.playerId === game.currentPlayerId);
  const localCustomization = game.players.find((player) => player.playerId === playerId)?.customization ?? {};
  const boardTheme = localCustomization["board-theme"];
  const diceSkin = localCustomization["dice-skin"];
  const isMyTurn = connected && game.status === "playing" && game.currentPlayerId === playerId;
  const canChoose = isMyTurn && game.phase === "move";
  const legalTokens = useMemo(() => new Set(game.legalTokenIndexes), [game.legalTokenIndexes]);

  useEffect(() => {
    const startedAt = game.startedAt ?? room.startedAt ?? Date.now();
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    if (game.status !== "playing") return undefined;
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [game.startedAt, game.status, room.startedAt]);

  const tokensByCell = new Map();
  game.players.forEach((player) => {
    player.tokens.forEach((progress, tokenIndex) => {
      const position = tokenLocation(player, progress, tokenIndex);
      const cellKey = key(position[0], position[1]);
      if (!tokensByCell.has(cellKey)) tokensByCell.set(cellKey, []);
      tokensByCell.get(cellKey).push({ player, tokenIndex, progress });
    });
  });
  const trackByCell = new Map(TRACK.map(([row, column], index) => [key(row, column), index]));
  const homeByCell = new Map(Object.entries(HOME_PATHS).flatMap(([color, path]) => path.map(([row, column]) => [key(row, column), color])));
  const winner = game.players.find((player) => player.playerId === game.winnerPlayerId);
  const victoryEffect = winner?.customization?.["victory-effect"];
  const abandoned = game.players.find((player) => player.playerId === game.abandonedPlayerId);

  const roll = async () => {
    if (!isMyTurn || game.phase !== "roll" || busy) return;
    setBusy(true);
    await onRoll();
    setBusy(false);
  };

  const chooseToken = async (tokenIndex) => {
    if (!legalTokens.has(tokenIndex) || busy) return;
    setSelectedToken({ tokenIndex, moveCount: game.moveCount, currentPlayerId: game.currentPlayerId, phase: game.phase });
    setBusy(true);
    await onMove(tokenIndex);
    setBusy(false);
  };

  const surrender = () => {
    if (window.confirm("Surrender this Ludo match? This match will be marked abandoned and will not award coins or ranking points.")) {
      onSurrender();
    }
  };

  let turnMessage = "Waiting for players";
  if (game.status === "playing") {
    if (!connected) turnMessage = "Reconnecting to the match…";
    else if (isMyTurn && game.phase === "roll") turnMessage = "Your turn — roll the dice";
    else if (isMyTurn && game.phase === "move") turnMessage = "Choose one of your highlighted tokens";
    else turnMessage = `${currentPlayer?.playerName ?? "Opponent"}'s turn`;
  } else if (winner) turnMessage = `${winner.playerName} wins the match!`;
  else if (abandoned) turnMessage = `${abandoned.playerName} surrendered — match abandoned`;

  return (
    <section className="ludo-game" aria-label="Ludo match">
      <header className="ludo-header">
        <div>
          <span className="ludo-eyebrow">OFFAZGAME · MULTIPLAYER</span>
          <h2>Ludo</h2>
          <p className={`ludo-turn ${game.status}`}>{turnMessage}</p>
        </div>
        <div className="ludo-match-time"><Clock3 size={15} /><span>{formatClock(elapsed)}</span><small>MATCH TIME</small></div>
      </header>

      <div className="ludo-players" aria-label="Players">
        {game.players.map((player) => {
          const isCurrent = game.currentPlayerId === player.playerId && game.status === "playing";
          const finished = player.tokens.filter((token) => token === 58).length;
          return (
            <article className={`ludo-player ${player.color}${isCurrent ? " active" : ""}${player.playerId === playerId ? " you" : ""}`} key={player.playerId}>
              <PlayerAvatar player={{ username: player.playerName, avatarUrl: player.avatarUrl, customization: player.customization }} className="ludo-avatar" />
              <div className="ludo-player-copy"><strong>{player.playerName}{player.playerId === playerId ? " (You)" : ""}</strong><small>{finished}/4 tokens home</small></div>
              {isCurrent && <span className="ludo-turn-chip">TURN</span>}
              <span className="ludo-pips" aria-label={`${4 - finished} tokens remaining`}>{player.tokens.map((token, index) => <i key={index} className={token === 58 ? "finished" : ""} />)}</span>
            </article>
          );
        })}
      </div>

      <div className="ludo-play-area">
        <div className={`ludo-board-frame${boardTheme ? " themed" : ""}`} style={boardTheme ? { "--ludo-board-theme": boardTheme.background, "--ludo-board-accent": boardTheme.accent } : undefined}>
          <div className="ludo-board" role="grid" aria-label="Ludo board, 15 by 15 squares">
            {Array.from({ length: 15 * 15 }, (_, index) => {
              const row = Math.floor(index / 15);
              const column = index % 15;
              const cellKey = key(row, column);
              const trackIndex = trackByCell.get(cellKey);
              const homeColor = homeByCell.get(cellKey);
              const base = cellBase(row, column);
              const tokens = tokensByCell.get(cellKey) ?? [];
              const isCenter = row >= 6 && row <= 8 && column >= 6 && column <= 8;
              return (
                <div
                  className={`ludo-cell${base ? ` base-${base}` : ""}${trackIndex !== undefined ? " track" : ""}${homeColor ? ` home-${homeColor}` : ""}${trackIndex !== undefined && SAFE.has(trackIndex) ? " safe" : ""}${isCenter ? " center-cell" : ""}${row === 7 && column === 7 ? " center-finish" : ""}`}
                  key={cellKey}
                  role="gridcell"
                  aria-label={row === 7 && column === 7 ? "Home finish" : trackIndex !== undefined && SAFE.has(trackIndex) ? "Safe square" : undefined}
                >
                  {trackIndex !== undefined && SAFE.has(trackIndex) && <span className="ludo-safe-star" aria-hidden="true"><Shield size={9} fill="currentColor" /></span>}
                  {row === 7 && column === 7 && <span className="ludo-finish-star" aria-hidden="true">✦</span>}
                  {tokens.length > 0 && <span className={`ludo-cell-tokens count-${Math.min(tokens.length, 4)}`}>
                    {tokens.map(({ player, tokenIndex, progress }) => {
                      const isMovable = player.playerId === playerId && canChoose && legalTokens.has(tokenIndex);
                      return (
                        <button
                          type="button"
                          className={`ludo-token ${player.color}${isMovable ? " movable" : ""}${selectedToken?.tokenIndex === tokenIndex && selectedToken.moveCount === game.moveCount && selectedToken.currentPlayerId === game.currentPlayerId && selectedToken.phase === game.phase && player.playerId === playerId ? " selected" : ""}${progress === 58 ? " complete" : ""}`}
                          key={`${player.playerId}-${tokenIndex}`}
                          onClick={() => isMovable && chooseToken(tokenIndex)}
                          disabled={!isMovable || busy}
                          aria-label={`${player.playerName}, ${player.color} token ${tokenIndex + 1}${isMovable ? ", move this token" : ""}`}
                          title={isMovable ? "Move this token" : `${player.playerName}'s token`}
                        >{tokenIndex + 1}</button>
                      );
                    })}
                  </span>}
                </div>
              );
            })}
            <div className="ludo-base-label red">RED HOME</div>
            <div className="ludo-base-label green">GREEN HOME</div>
            <div className="ludo-base-label yellow">YELLOW HOME</div>
            <div className="ludo-base-label blue">BLUE HOME</div>
          </div>
        </div>

        <aside className="ludo-side-panel">
          <div key={game.turnCount} className={`ludo-die ${game.turnCount > 0 ? "rolling" : ""}${diceSkin ? " themed" : ""}`} style={diceSkin ? { "--ludo-dice-theme": diceSkin.background, "--ludo-dice-accent": diceSkin.accent } : undefined} aria-label={`Dice ${game.dieValue ?? game.lastRoll?.value ?? "not rolled"}`}>
            {game.dieValue ?? game.lastRoll?.value ?? "?"}
          </div>
          {game.status === "playing" ? (
            <>
              {game.phase === "roll" && <button type="button" className="ludo-action primary" onClick={roll} disabled={!isMyTurn || !connected || busy}><Sparkles size={16} />{busy ? "Rolling…" : "Roll Dice"}</button>}
              {game.phase === "move" && <p className="ludo-instruction">Move one of your glowing tokens. A six earns another roll.</p>}
              {game.lastRoll?.result === "no_moves" && <p className="ludo-instruction">No legal move. {game.lastRoll.value === 6 ? "Roll again!" : "Turn passed."}</p>}
              <button type="button" className="ludo-action subtle" onClick={surrender} disabled={!connected}><Flag size={15} /> Surrender</button>
            </>
          ) : (
            <>
              <div className={`ludo-result ${winner ? "won" : "abandoned"}`}>{winner ? victoryEffect?.icon ?? <Crown size={17} /> : <Flag size={16} />}{winner ? `${winner.playerName} wins${victoryEffect ? ` · ${victoryEffect.name}` : ""}` : "Match abandoned"}</div>
              <p className="ludo-instruction">{game.rematchVotes.length} of {game.players.length} rematch votes received.</p>
              <button type="button" className="ludo-action primary" onClick={onRematch} disabled={!connected || game.rematchVotes.includes(playerId)}><RotateCcw size={16} />{game.rematchVotes.includes(playerId) ? "Rematch requested" : "Request rematch"}</button>
              <button type="button" className="ludo-action subtle" onClick={onFindAnother} disabled={!connected}><Search size={15} /> Find another player</button>
              <button type="button" className="ludo-action subtle" onClick={onReturnToDashboard}><LogOut size={15} /> Return to dashboard</button>
            </>
          )}
          <div className="ludo-history">
            <h3>Move history</h3>
            {game.moveHistory.length ? game.moveHistory.slice(-5).reverse().map((entry, index) => (
              <div className="ludo-history-row" key={`${entry.playerId}-${entry.value}-${index}`}>
                <i className={entry.color} />
                <span><strong>{entry.playerName}</strong>{entry.tokenIndex === null ? ` rolled ${entry.value}` : ` moved token ${entry.tokenIndex + 1} by ${entry.die}`}</span>
                {entry.captured?.length > 0 && <small>CAPTURE</small>}
              </div>
            )) : <p className="ludo-empty-history">Roll the dice to begin.</p>}
          </div>
        </aside>
      </div>

      <footer className="ludo-footer"><span>Six to leave home · Safe squares protect tokens · Exact roll to finish</span><span>Room {room.code}</span></footer>
    </section>
  );
}
