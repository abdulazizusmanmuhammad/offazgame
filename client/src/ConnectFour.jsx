import { useState } from "react";
import { ArrowDown, CircleDot, RotateCcw } from "lucide-react";
import "./ConnectFour.css";

const COLUMNS = 7;
const ROWS = 6;

function ConnectFour({ room, playerId, connected, onDrop, onRematch, onReturnToLobby }) {
  const game = room.game;
  const yourPlayer = game.players.find((player) => player.playerId === playerId);
  const currentPlayer = game.players.find((player) => player.playerId === game.currentPlayerId);
  const winner = game.players.find((player) => player.playerId === game.winnerPlayerId);
  const opponent = game.players.find((player) => player.playerId !== playerId);
  const [selectedColumn, setSelectedColumn] = useState(null);
  const hasRequestedRematch = game.rematchVotes.includes(playerId);
  const opponentRequestedRematch = game.rematchVotes.includes(opponent?.playerId);
  const canPlay = connected && game.status === "playing" && game.currentPlayerId === playerId;

  let statusMessage;
  if (game.status === "playing") {
    if (!connected) statusMessage = "Reconnecting to the game…";
    else if (game.currentPlayerId === playerId) statusMessage = "Your turn";
    else statusMessage = `${currentPlayer?.playerName ?? "Opponent"}'s turn`;
  } else if (game.status === "won") {
    statusMessage = winner?.playerId === playerId
      ? "You win!"
      : `${winner?.playerName ?? "Your opponent"} wins`;
  } else if (game.status === "draw") {
    statusMessage = "It's a draw";
  } else {
    const departingPlayer = game.players.find((player) => player.playerId === game.abandonedPlayerId);
    statusMessage = `${departingPlayer?.playerName ?? "A player"} left. This game has ended.`;
  }

  const rematchLabel = hasRequestedRematch
    ? "Rematch requested"
    : opponentRequestedRematch ? "Accept rematch" : "Request rematch";
  const rematchMessage = hasRequestedRematch
    ? opponent?.status === "reconnecting"
      ? "Your opponent needs to reconnect before the rematch can begin."
      : "Waiting for your opponent to accept."
    : opponentRequestedRematch
      ? "Your opponent wants to play again."
      : "Both players must agree to start a new game.";

  const isColumnFull = (column) => game.board[column] !== null;

  return (
    <section className="connect-four" aria-labelledby="connect-four-title">
      <div className="connect-four-heading">
        <div>
          <span className="connect-four-eyebrow">LIVE MATCH</span>
          <h3 id="connect-four-title">Connect 4</h3>
        </div>
        <p className={`connect-four-status ${game.status}`} role="status" aria-live="polite">
          {statusMessage}
        </p>
      </div>

      <div className="connect-four-scoreboard" aria-label="Player scoreboard">
        {game.players.map((player) => {
          const playerStatus = room.players.find((roomPlayer) => roomPlayer.id === player.playerId)?.status;
          return (
            <div className={`connect-four-player ${player.playerId === playerId ? "you" : ""}`} key={player.playerId}>
              <span className={`connect-four-avatar ${player.color}`} aria-hidden="true">
                {player.color === "red" ? "R" : "Y"}
              </span>
              <span className="connect-four-player-info">
                <strong>{player.playerName}{player.playerId === playerId && <small>YOU</small>}</strong>
                <span>{playerStatus === "connected" ? "Connected" : "Reconnecting"}</span>
              </span>
              <span className="connect-four-score" aria-label={`${game.scores[player.playerId] ?? 0} wins`}>
                {game.scores[player.playerId] ?? 0}
              </span>
            </div>
          );
        })}
      </div>

      <div className="connect-four-controls" aria-label="Choose a column">
        {Array.from({ length: COLUMNS }, (_, column) => (
          <button
            className={`connect-column-button ${selectedColumn === column ? "selected" : ""}`}
            key={column}
            type="button"
            aria-label={`Drop ${yourPlayer?.color ?? "a"} disc in column ${column + 1}`}
            title={`Drop in column ${column + 1}`}
            disabled={!canPlay || isColumnFull(column)}
            onMouseEnter={() => setSelectedColumn(column)}
            onFocus={() => setSelectedColumn(column)}
            onClick={() => {
              setSelectedColumn(column);
              onDrop(column);
            }}
          >
            <ArrowDown size={17} aria-hidden="true" />
          </button>
        ))}
      </div>

      <div className="connect-four-board" role="grid" aria-label="Connect 4 board, 6 rows by 7 columns">
        {Array.from({ length: ROWS }, (_, row) => (
          <div className="connect-four-row" role="row" key={row}>
            {Array.from({ length: COLUMNS }, (_, column) => {
              const index = row * COLUMNS + column;
              const disc = game.board[index];
              const winning = game.winningCells.includes(index);
              const isLastMove = game.lastMove?.index === index;
              const label = disc
                ? `Row ${row + 1}, column ${column + 1}: ${disc}`
                : `Row ${row + 1}, column ${column + 1}: empty`;

              return (
                <div
                  className={`connect-four-cell ${selectedColumn === column ? "selected-column" : ""}`}
                  role="gridcell"
                  aria-label={label}
                  key={index}
                >
                  {disc && (
                    <span
                      className={`connect-four-disc ${disc} ${winning ? "winning" : ""} ${isLastMove ? "dropping" : ""}`}
                      key={`${index}-${disc}`}
                      style={{ "--drop-distance": `-${(ROWS - row) * 100}%` }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {(game.status === "won" || game.status === "draw") && (
        <div className="connect-four-rematch">
          <div>
            <strong>{rematchMessage}</strong>
            <p>Both players must agree before a new round begins.</p>
          </div>
          <button
            className="connect-four-rematch-button"
            type="button"
            disabled={!connected || hasRequestedRematch}
            onClick={onRematch}
          >
            <RotateCcw size={16} /> {rematchLabel}
          </button>
        </div>
      )}

      <div className="connect-four-actions">
        <span><CircleDot size={14} /> Red and Yellow take turns dropping one disc.</span>
        <button type="button" className="connect-four-return" onClick={onReturnToLobby}>
          Return to lobby
        </button>
      </div>

      {!yourPlayer && <p className="connect-four-note">This session is not assigned to a player in this match.</p>}
    </section>
  );
}

export default ConnectFour;
