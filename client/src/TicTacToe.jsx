import { RotateCcw } from "lucide-react";
import "./TicTacToe.css";

function TicTacToe({ room, playerId, connected, onMove, onRematch }) {
  const game = room.game;
  const yourPlayer = game.players.find((player) => player.playerId === playerId);
  const currentPlayer = game.players.find((player) => player.playerId === game.currentPlayerId);
  const winner = game.players.find((player) => player.playerId === game.winnerPlayerId);
  const opponent = game.players.find((player) => player.playerId !== playerId);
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

  return (
    <section className="tic-tac-toe" aria-labelledby="tic-tac-toe-title">
      <div className="tic-tac-toe-heading">
        <div>
          <span className="tic-tac-toe-eyebrow">LIVE MATCH</span>
          <h3 id="tic-tac-toe-title">Tic Tac Toe</h3>
        </div>
        <p className={`tic-tac-toe-status ${game.status}`} role="status" aria-live="polite">
          {statusMessage}
        </p>
      </div>

      <div className="tic-tac-toe-players" aria-label="Player marks">
        {game.players.map((player) => (
          <div className={`tic-player ${player.playerId === playerId ? "you" : ""}`} key={player.playerId}>
            <span className={`tic-player-mark ${player.mark.toLowerCase()}`}>{player.mark}</span>
            <span className="tic-player-name">
              {player.playerName}
              {player.playerId === playerId && <small>YOU</small>}
            </span>
            <span className="tic-player-connection">
              {room.players.find((roomPlayer) => roomPlayer.id === player.playerId)?.status === "connected"
                ? "Connected"
                : "Reconnecting"}
            </span>
          </div>
        ))}
      </div>

      <div className="tic-tac-toe-board" role="group" aria-label="Tic Tac Toe board">
        {game.board.map((mark, index) => {
          const winningSquare = game.winningLine?.includes(index);
          const squareLabel = mark
            ? `Row ${Math.floor(index / 3) + 1}, column ${(index % 3) + 1}: ${mark}`
            : `Row ${Math.floor(index / 3) + 1}, column ${(index % 3) + 1}: empty`;

          return (
            <button
              className={`tic-square ${mark ? mark.toLowerCase() : ""} ${winningSquare ? "winning" : ""}`}
              key={index}
              type="button"
              aria-label={squareLabel}
              disabled={!canPlay || mark !== null}
              onClick={() => onMove(index)}
            >
              {mark}
            </button>
          );
        })}
      </div>

      {(game.status === "won" || game.status === "draw") && (
        <div className="tic-rematch">
          <div>
            <strong>{rematchMessage}</strong>
            <p>Both players must agree before the board resets.</p>
          </div>
          <button
            className="tic-rematch-button"
            type="button"
            disabled={!connected || hasRequestedRematch}
            onClick={onRematch}
          >
            <RotateCcw size={16} /> {rematchLabel}
          </button>
        </div>
      )}

      {!yourPlayer && <p className="tic-game-note">This session is not assigned to a player in this match.</p>}
    </section>
  );
}

export default TicTacToe;
