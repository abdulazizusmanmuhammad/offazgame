import { useEffect, useState } from "react";
import { Check, Hand, RotateCcw, Trophy } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./RockPaperScissors.css";

const options = [
  { id: "rock", name: "Rock", icon: "✊" },
  { id: "paper", name: "Paper", icon: "✋" },
  { id: "scissors", name: "Scissors", icon: "✌️" },
];

function Countdown({ remainingMs }) {
  const [seconds, setSeconds] = useState(Math.max(1, Math.ceil(remainingMs / 1000)));
  useEffect(() => {
    const deadline = Date.now() + remainingMs;
    const tick = () => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [remainingMs]);
  return <div className="rps-countdown" aria-live="assertive">{seconds > 0 ? seconds : "GO!"}</div>;
}

export default function RockPaperScissors({ room, playerId, connected, onAction, onRematch }) {
  const game = room.game;
  const players = game.players;
  const you = players.find((player) => player.playerId === playerId);
  const opponent = players.find((player) => player.playerId !== playerId);
  const ready = game.readyPlayerIds.includes(playerId);
  const submitted = game.submittedPlayerIds.includes(playerId);
  const lastRound = game.roundHistory.at(-1);
  const statusText = game.status === "won"
    ? game.winnerPlayerId === playerId ? "You won the match!" : `${players.find((player) => player.playerId === game.winnerPlayerId)?.playerName ?? "Opponent"} won the match`
    : game.status === "draw" ? "Match drawn"
      : game.status === "abandoned" ? `${players.find((player) => player.playerId === game.abandonedPlayerId)?.playerName ?? "A player"} disconnected. Match abandoned.` : "";

  const playerCard = (player, isYou) => (
    <div className={`rps-player-card${isYou ? " is-you" : ""}`} key={player.playerId}>
      <PlayerAvatar player={{ username: player.playerName, avatarUrl: player.avatarUrl, customization: player.customization }} className="player-avatar rps-avatar" />
      <div className="rps-player-copy"><strong>{player.playerName}{isYou ? " (You)" : ""}</strong><span>{isYou ? "Your score" : "Opponent"}</span></div>
      <b className="rps-score">{game.scores[player.playerId] ?? 0}</b>
    </div>
  );

  return (
    <section className="rps-game" aria-label="Rock Paper Scissors match">
      <header className="rps-header"><div><span className="rps-kicker">OFFAZGAME · HEAD TO HEAD</span><h2>Rock Paper Scissors</h2></div><span className="rps-format">BEST OF {game.bestOf}</span></header>
      <div className="rps-scoreboard">{playerCard(you, true)}<span className="rps-versus">VS</span>{playerCard(opponent, false)}</div>
      <div className="rps-round-heading"><span>ROUND {game.currentRound} OF {game.bestOf}</span><span>{game.roundsRequiredToWin} wins to take the match</span></div>

      {game.phase === "ready" && <div className="rps-ready-panel"><div className="rps-emblem"><Hand size={31} /></div><h3>Ready when you are</h3><p>Both players must be ready before the server starts the countdown.</p><div className="rps-ready-status"><span className={ready ? "ready" : ""}>{ready ? <Check size={15} /> : null}{you?.playerName}: {ready ? "Ready" : "Not ready"}</span><span className={game.readyPlayerIds.includes(opponent.playerId) ? "ready" : ""}>{game.readyPlayerIds.includes(opponent.playerId) ? <Check size={15} /> : null}{opponent.playerName}: {game.readyPlayerIds.includes(opponent.playerId) ? "Ready" : "Not ready"}</span></div><button className="rps-primary-button" type="button" disabled={ready || !connected} onClick={() => onAction("ready")}>{ready ? "Waiting for opponent" : "I'm ready"}</button></div>}

      {game.phase === "countdown" && <div className="rps-round-panel"><span className="rps-phase-label">GET READY</span><Countdown key={`${game.currentRound}-${game.countdownEndsAt}`} remainingMs={game.countdownRemainingMs} /><p>Choose your move when the countdown ends</p></div>}

      {game.phase === "choosing" && <div className="rps-round-panel"><span className="rps-phase-label">MAKE YOUR MOVE</span>{submitted ? <div className="rps-locked"><Check size={22} /><strong>Choice locked</strong><span>Waiting for {opponent.playerName} to choose. Your move stays hidden.</span></div> : <><p>Choose one. Your selection stays secret until your opponent locks theirs.</p><div className="rps-options">{options.map((option) => <button key={option.id} className="rps-option" type="button" disabled={!connected} onClick={() => onAction("choose", { choice: option.id })}><span aria-hidden="true">{option.icon}</span><strong>{option.name}</strong></button>)}</div></>}</div>}

      {(game.phase === "reveal" || game.phase === "finished") && lastRound && <div className="rps-round-panel rps-result-panel"><span className="rps-phase-label">ROUND {lastRound.round} RESULT</span><div className="rps-reveal"><div><span>{you?.playerName}</span><b>{options.find((option) => option.id === lastRound.choices[playerId])?.icon}</b><strong>{options.find((option) => option.id === lastRound.choices[playerId])?.name}</strong></div><em>VS</em><div><span>{opponent.playerName}</span><b>{options.find((option) => option.id === lastRound.choices[opponent.playerId])?.icon}</b><strong>{options.find((option) => option.id === lastRound.choices[opponent.playerId])?.name}</strong></div></div><p>{lastRound.outcome === "draw" ? "It's a draw!" : `${players.find((player) => player.playerId === lastRound.winnerPlayerId)?.playerName} takes the round!`}</p>{game.status !== "playing" && <div className={`rps-match-result${game.status === "won" && game.winnerPlayerId === playerId ? " is-win" : ""}`}><Trophy size={22} /><strong>{statusText}</strong></div>}{["won", "draw"].includes(game.status) && <button className="rps-rematch-button" type="button" disabled={!connected || game.rematchVotes.includes(playerId)} onClick={onRematch}>{game.rematchVotes.includes(playerId) ? "Rematch requested · waiting" : "Play again"}</button>}</div>}

      {game.status === "abandoned" && !lastRound && <div className="rps-round-panel"><span className="rps-phase-label">MATCH ENDED</span><p>{statusText}</p></div>}
      {game.roundHistory.length > 0 && <div className="rps-history"><h3><RotateCcw size={15} /> Round history</h3><ol>{game.roundHistory.map((round) => <li key={round.round}><span>R{round.round}</span><span>{options.find((option) => option.id === round.choices[playerId])?.icon} {options.find((option) => option.id === round.choices[playerId])?.name}</span><span>{options.find((option) => option.id === round.choices[opponent.playerId])?.icon} {options.find((option) => option.id === round.choices[opponent.playerId])?.name}</span><strong>{round.outcome === "draw" ? "Draw" : round.winnerPlayerId === playerId ? "You won" : "Opponent won"}</strong></li>)}</ol></div>}
      {room.players.some((player) => player.id === opponent.playerId && player.status === "reconnecting") && <p className="rps-connection-note" role="status">{opponent.playerName} disconnected. Their match can resume if they reconnect.</p>}
      {!connected && <p className="rps-connection-note" role="status">Reconnecting to the match…</p>}
    </section>
  );
}