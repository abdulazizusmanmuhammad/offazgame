import { useEffect, useRef, useState } from "react";
import { BookOpen, Check, Crown, Flag, Handshake, Maximize2, Volume2, VolumeX } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./CheckersGame.css";

const files = "abcdefgh";
const squares = Array.from({ length: 64 }, (_, index) => index);
const pieceLabel = (piece) => `${piece.color} ${piece.king ? "king" : "checker"}`;
const squareName = (index) => `${files[index % 8]}${8 - Math.floor(index / 8)}`;
const isTyping = (target) => target instanceof HTMLElement && Boolean(target.closest("input, textarea, select, [contenteditable=true]"));

function formatClock(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function CheckersGame({ room, playerId, connected, onAction, onRematch }) {
  const game = room.game;
  const player = game.players.find((candidate) => candidate.playerId === playerId);
  const opponent = game.players.find((candidate) => candidate.playerId !== playerId);
  const color = player?.color ?? "red";
  const boardOrder = color === "red" ? squares : [...squares].reverse();
  const [selected, setSelected] = useState(null);
  const activeSelection = game.continuationSquare ?? selected;
  const [focusedSquare, setFocusedSquare] = useState(color === "red" ? 42 : 21);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const [confirmRematch, setConfirmRematch] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [actionError, setActionError] = useState("");
  const [clockTick, setClockTick] = useState({ syncedAt: game.clock.syncedAt, elapsedMs: 0 });
  const boardRef = useRef(null);
  const audioRef = useRef(null);
  const canMove = connected && game.status === "playing" && game.turn === color;
  const movesFromSelected = game.legalMoves.filter((move) => move.from === activeSelection);
  const captureRequired = game.legalMoves.some((move) => move.capture);
  const opponentRoomPlayer = room.players.find((candidate) => candidate.id === opponent?.playerId);

  useEffect(() => {
    const syncedAt = game.clock.syncedAt;
    const timer = window.setInterval(() => {
      setClockTick((current) => current.syncedAt === syncedAt
        ? { syncedAt, elapsedMs: current.elapsedMs + 250 }
        : { syncedAt, elapsedMs: 250 });
    }, 250);
    return () => window.clearInterval(timer);
  }, [game.clock.syncedAt]);

  useEffect(() => {
    if (!soundEnabled || !game.moveCount || !audioRef.current) return;
    const context = audioRef.current;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const lastMove = game.moveHistory.at(-1);
    oscillator.type = "sine";
    oscillator.frequency.value = lastMove?.capture ? 260 : lastMove?.promoted ? 740 : 430;
    gain.gain.value = 0.045;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.09);
  }, [game.moveCount, game.moveHistory, soundEnabled]);

  const remaining = (side) => {
    const base = game.clock.remainingMs[side] ?? 0;
    const elapsed = game.status === "playing" && game.turn === side
      ? clockTick.syncedAt === game.clock.syncedAt ? clockTick.elapsedMs : 0
      : 0;
    return Math.max(0, base - elapsed);
  };

  const activateSquare = (index) => {
    setFocusedSquare(index);
    if (!canMove) return;
    if (activeSelection !== null) {
      const targetMove = movesFromSelected.find((move) => move.to === index);
      if (targetMove) {
        setActionError("");
        setSelected(null);
        onAction("move", { from: activeSelection, to: index });
        return;
      }
    }
    if (game.board[index]?.color === color && (game.continuationSquare === null || game.continuationSquare === index)) {
      setSelected(index);
    } else if (game.continuationSquare === null) {
      setSelected(null);
    }
  };

  const requestAction = async (action) => {
    setActionError("");
    try { await onAction(action); }
    catch (error) { setActionError(error.message); }
  };

  const toggleSound = () => {
    const AudioContextConstructor = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioContextConstructor) {
      setActionError("Sound is unavailable in this browser.");
      return;
    }
    if (!audioRef.current) audioRef.current = new AudioContextConstructor();
    if (audioRef.current.state === "suspended") void audioRef.current.resume();
    setSoundEnabled((enabled) => !enabled);
  };

  const toggleFullscreen = () => {
    if (!boardRef.current) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void boardRef.current.requestFullscreen().catch(() => setActionError("Fullscreen is unavailable in this browser."));
  };

  const onKeyDown = (event) => {
    if (isTyping(event.target)) return;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      const displayIndex = boardOrder.indexOf(focusedSquare);
      const displayRow = Math.floor(displayIndex / 8);
      const displayColumn = displayIndex % 8;
      const nextRow = Math.max(0, Math.min(7, displayRow + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0)));
      const nextColumn = Math.max(0, Math.min(7, displayColumn + (event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0)));
      setFocusedSquare(boardOrder[nextRow * 8 + nextColumn]);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activateSquare(focusedSquare);
    } else if (event.key === "Escape") {
      if (game.continuationSquare === null) setSelected(null);
      setHelpOpen(false);
      setConfirmResign(false);
      setConfirmRematch(false);
    } else if (event.key.toLowerCase() === "h") setHelpOpen((open) => !open);
    else if (event.key.toLowerCase() === "m") toggleSound();
    else if (event.key.toLowerCase() === "f") toggleFullscreen();
    else if (event.key.toLowerCase() === "r" && ["won", "draw"].includes(game.status)) setConfirmRematch(true);
  };

  const currentPlayer = game.players.find((candidate) => candidate.color === game.turn);
  const outcome = game.status === "won"
    ? game.winnerPlayerId === playerId ? "You won!" : `${opponent?.playerName ?? "Opponent"} wins`
    : game.status === "draw" ? "Game drawn" : game.status === "abandoned" ? "Game abandoned" : "";

  return (
    <section className="checkers-game" aria-label="American Checkers match" onKeyDown={onKeyDown} tabIndex={0}>
      <header className="checkers-header">
        <div><span className="checkers-eyebrow">ENGLISH DRAUGHTS · ONLINE MATCH</span><h2>Checkers</h2></div>
        <div className="checkers-header-actions">
          <button type="button" className={`checkers-icon-button${soundEnabled ? " active" : ""}`} onClick={toggleSound} aria-label={soundEnabled ? "Mute sounds" : "Enable sounds"} title="Sound (M)">{soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
          <button type="button" className="checkers-icon-button" onClick={() => setHelpOpen(true)} aria-label="Show rules" title="Rules (H)"><BookOpen size={17} /></button>
          <button type="button" className="checkers-icon-button" onClick={toggleFullscreen} aria-label="Toggle fullscreen" title="Fullscreen (F)"><Maximize2 size={17} /></button>
        </div>
      </header>

      <div className="checkers-players">
        {[opponent, player].map((candidate) => {
          const isYou = candidate.playerId === playerId;
          return <div key={candidate.playerId} className={`checkers-player-card ${candidate.color}${game.turn === candidate.color && game.status === "playing" ? " active-turn" : ""}`}>
            <PlayerAvatar player={{ username: candidate.playerName, avatarUrl: candidate.avatarUrl, customization: candidate.customization }} className="player-avatar checkers-avatar" />
            <div className="checkers-player-name"><strong>{candidate.playerName}{isYou ? " (You)" : ""}</strong><span>{candidate.color === "red" ? "Red" : "Black"}{isYou ? " · You" : opponentRoomPlayer?.status === "reconnecting" ? " · Reconnecting" : ""}</span></div>
            <div className={`checkers-clock${game.turn === candidate.color && game.status === "playing" ? " running" : ""}`} aria-label={`${candidate.color} clock`}>{formatClock(remaining(candidate.color))}</div>
          </div>;
        })}
      </div>

      <div className="checkers-game-layout">
        <div className="checkers-board-column">
          <div className="checkers-turnbar" aria-live="polite">
            {game.status === "playing" ? <><span className={`checkers-turn-dot ${game.turn}`} /><strong>{game.continuationSquare !== null ? `${currentPlayer?.playerName} must continue the capture` : `${currentPlayer?.playerName} to move`}</strong>{captureRequired && <span className="checkers-capture-required">CAPTURE REQUIRED</span>}</> : <strong>{outcome}</strong>}
          </div>
          <div className="checkers-board" ref={boardRef} role="grid" aria-label="Checkers board">
            {boardOrder.map((index) => {
              const row = Math.floor(index / 8);
              const column = index % 8;
              const piece = game.board[index];
              const legalMove = movesFromSelected.find((move) => move.to === index);
              const selectedPiece = activeSelection === index;
              const focused = focusedSquare === index;
              return <button key={index} role="gridcell" type="button" aria-label={`${squareName(index)}${piece ? ` ${pieceLabel(piece)}` : ""}${legalMove ? legalMove.capture ? ", capture available" : ", legal move" : ""}`}
                className={`checkers-square ${(row + column) % 2 === 0 ? "light" : "dark"}${selectedPiece ? " selected" : ""}${focused ? " keyboard-focused" : ""}${legalMove ? legalMove.capture ? " capture-target" : " move-target" : ""}`}
                onClick={() => activateSquare(index)} disabled={(row + column) % 2 === 0 || !connected || game.status !== "playing"}>
                {legalMove && <span className={`checkers-hint${legalMove.capture ? " capture" : ""}`} />}
                {piece && <span className={`checkers-piece ${piece.color}${piece.king ? " king" : ""}${game.moveHistory.at(-1)?.to === index ? " just-moved" : ""}`}><span>{piece.king ? <Crown size={18} fill="currentColor" /> : null}</span></span>}
                {column === 0 && <span className="checkers-coordinate rank">{8 - row}</span>}
                {row === (color === "red" ? 7 : 0) && <span className="checkers-coordinate file">{files[column]}</span>}
              </button>;
            })}
          </div>
          <div className="checkers-captured-counts"><span><i className="red" /> Red captured {game.captured.red.length}</span><span><i className="black" /> Black captured {game.captured.black.length}</span></div>
        </div>

        <aside className="checkers-sidebar">
          <div className="checkers-panel"><h3>Match status</h3><div className="checkers-status-row"><span>Turn</span><strong>{game.status === "playing" ? currentPlayer?.playerName : outcome}</strong></div><div className="checkers-status-row"><span>Moves</span><strong>{game.moveHistory.length}</strong></div><div className="checkers-status-row"><span>Draw rule</span><strong>{game.noProgressHalfMoves}/80 quiet half-moves</strong></div></div>
          <div className="checkers-panel checkers-history"><h3>Move history</h3>{game.moveHistory.length ? <ol>{game.moveHistory.slice(-24).map((move) => <li key={move.number} className={move.color}><span>{move.number}.</span><span>{squareName(move.from)} → {squareName(move.to)}{move.capture ? " ×" : ""}{move.promoted ? " ♛" : ""}</span></li>)}</ol> : <p>Moves will appear here as you play.</p>}</div>
          {game.drawOfferBy === playerId && game.status === "playing" && <p className="checkers-rematch-waiting" role="status">Draw offer sent · waiting for your opponent.</p>}
          {game.drawOfferBy && game.drawOfferBy !== playerId && game.status === "playing" && <div className="checkers-draw-incoming" role="status"><strong>{opponent?.playerName} offered a draw</strong><div><button type="button" onClick={() => requestAction("accept-draw")}><Check size={14} /> Accept</button><button type="button" onClick={() => requestAction("decline-draw")}>Decline</button></div></div>}
          {game.status === "playing" ? <div className="checkers-controls"><button type="button" className="checkers-secondary-button" disabled={!connected || Boolean(game.drawOfferBy)} onClick={() => requestAction("offer-draw")}><Handshake size={15} /> Offer draw</button><button type="button" className="checkers-resign-button" disabled={!connected} onClick={() => setConfirmResign(true)}><Flag size={15} /> Resign</button></div> : ["won", "draw"].includes(game.status) ? <div className="checkers-controls"><button type="button" className="checkers-secondary-button" disabled={!connected || game.rematchVotes.includes(playerId)} onClick={() => setConfirmRematch(true)}>{game.rematchVotes.includes(playerId) ? "Rematch requested" : "Rematch"}</button></div> : null}
          {game.rematchVotes.length > 0 && game.status !== "playing" && <p className="checkers-rematch-waiting" role="status">Waiting for the other player to accept the rematch.</p>}
          {actionError && <p className="checkers-error" role="alert">{actionError}</p>}
          {!connected && <p className="checkers-error" role="status">Reconnecting. Your game will resume when the connection returns.</p>}
        </aside>
      </div>

      {helpOpen && <div className="checkers-modal-backdrop" role="presentation" onClick={() => setHelpOpen(false)}><div className="checkers-modal" role="dialog" aria-modal="true" aria-labelledby="checkers-rules-title" onClick={(event) => event.stopPropagation()}><button type="button" className="checkers-modal-close" onClick={() => setHelpOpen(false)} aria-label="Close rules">×</button><h3 id="checkers-rules-title">How to play</h3><ul><li>Move diagonally forward onto empty dark squares.</li><li>Captures are compulsory; jump an opponent to capture it.</li><li>Continue jumping with the same piece while captures remain.</li><li>Reach the opposite back row to become a king; kings move both ways.</li><li>Win by capturing all opposing pieces or blocking every legal move.</li><li>Threefold repetition and 40 quiet moves per player are draws.</li></ul><p>Keyboard: arrows navigate · Enter/Space select · Esc cancel · H rules · M sound · F fullscreen · R rematch.</p><button type="button" className="checkers-primary-button" onClick={() => setHelpOpen(false)}>Got it</button></div></div>}
      {confirmResign && <div className="checkers-modal-backdrop"><div className="checkers-modal" role="dialog" aria-modal="true" aria-labelledby="checkers-resign-title"><h3 id="checkers-resign-title">Resign this match?</h3><p>Your opponent will win the game.</p><div className="checkers-modal-actions"><button type="button" className="checkers-secondary-button" onClick={() => setConfirmResign(false)}>Keep playing</button><button type="button" className="checkers-resign-button" onClick={() => { setConfirmResign(false); void requestAction("resign"); }}>Resign</button></div></div></div>}
      {confirmRematch && <div className="checkers-modal-backdrop"><div className="checkers-modal" role="dialog" aria-modal="true" aria-labelledby="checkers-rematch-title"><h3 id="checkers-rematch-title">Request a rematch?</h3><p>Both players must agree. You will switch sides for the next game.</p><div className="checkers-modal-actions"><button type="button" className="checkers-secondary-button" onClick={() => setConfirmRematch(false)}>Cancel</button><button type="button" className="checkers-primary-button" onClick={() => { setConfirmRematch(false); onRematch(); }}>Request rematch</button></div></div></div>}
    </section>
  );
}
