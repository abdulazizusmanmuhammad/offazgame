import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Flag, Handshake, Maximize2, RefreshCw, X } from "lucide-react";
import { Chess } from "chess.js";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./ChessGame.css";

const PIECE_SYMBOLS = { wk: "♔", wq: "♕", wr: "♖", wb: "♗", wn: "♘", wp: "♙", bk: "♚", bq: "♛", br: "♜", bb: "♝", bn: "♞", bp: "♟" };
const PROMOTIONS = ["q", "r", "b", "n"];
const PROMOTION_NAMES = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" };
const FILES = "abcdefgh";

function formatClock(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function resultText(game) {
  if (game.status === "playing") return game.inCheck ? "Check" : `${game.turn === "w" ? "White" : "Black"} to move`;
  if (game.result === "checkmate") return "Checkmate";
  if (game.finishReason === "timeout") return "Time expired";
  if (game.finishReason === "resignation") return "Resignation";
  if (game.finishReason === "agreement") return "Draw by agreement";
  if (game.finishReason === "stalemate") return "Stalemate";
  if (game.finishReason === "insufficient_material") return "Draw · insufficient material";
  if (game.finishReason === "threefold_repetition") return "Draw claimed · threefold repetition";
  if (game.finishReason === "fifty_move_rule") return "Draw claimed · fifty-move rule";
  if (game.finishReason === "fivefold_repetition") return "Draw · fivefold repetition";
  if (game.finishReason === "seventy_five_move_rule") return "Draw · 75-move rule";
  if (game.finishReason === "timeout_insufficient_material") return "Draw · insufficient mating material";
  return "Game finished";
}

export default function ChessGame({ room, playerId, connected, onAction, onRematch }) {
  const game = room.game;
  const [selectedSquare, setSelectedSquare] = useState(null);
  const [promotionMove, setPromotionMove] = useState(null);
  const [showRules, setShowRules] = useState(false);
  const [confirmResign, setConfirmResign] = useState(false);
  const [focusedSquare, setFocusedSquare] = useState("e2");
  const [clockTick, setClockTick] = useState({ syncedAt: game.clock.syncedAt, elapsedMs: 0 });
  const boardRef = useRef(null);
  const position = useMemo(() => {
    const chess = new Chess();
    for (const move of game.moves) chess.move({ from: move.from, to: move.to, promotion: move.promotion });
    return chess;
  }, [game.moves]);
  const board = position.board();
  const playerColor = game.players.find((player) => player.playerId === playerId)?.color ?? "w";
  const canMove = connected && game.status === "playing" && game.turn === playerColor;
  const canOfferDraw = connected && game.status === "playing" && game.moveHistory.at(-1)?.playerId === playerId && !game.drawOfferBy;
  const legalFromSelection = selectedSquare ? game.legalMoves.filter((move) => move.from === selectedSquare) : [];
  const lastMove = game.moveHistory.at(-1);

  useEffect(() => {
    const syncedAt = game.clock.syncedAt;
    const timer = window.setInterval(() => {
      setClockTick((current) => current.syncedAt === syncedAt
        ? { syncedAt, elapsedMs: current.elapsedMs + 250 }
        : { syncedAt, elapsedMs: 250 });
    }, 250);
    return () => window.clearInterval(timer);
  }, [game.clock.syncedAt]);

  const displayedRemaining = (color) => {
    const remaining = game.clock.remainingMs[color] ?? 0;
    const elapsed = game.status === "playing" && game.turn === color
      ? clockTick.syncedAt === game.clock.syncedAt ? clockTick.elapsedMs : 0
      : 0;
    return Math.max(0, remaining - elapsed);
  };

  const sendMove = (from, to, promotion) => {
    setSelectedSquare(null);
    setPromotionMove(null);
    onAction("move", { from, to, promotion });
  };

  const selectBoardSquare = (square) => {
    if (!canMove || promotionMove) return;
    if (selectedSquare) {
      const candidates = legalFromSelection.filter((move) => move.to === square);
      if (candidates.length) {
        if (candidates.some((move) => move.promotion)) setPromotionMove({ from: selectedSquare, to: square });
        else sendMove(selectedSquare, square);
        return;
      }
    }
    const piece = position.get(square);
    setSelectedSquare(piece?.color === playerColor ? square : null);
  };

  const squares = [];
  const rows = [...Array(8).keys()];
  const columns = [...Array(8).keys()];
  if (playerColor === "b") { rows.reverse(); columns.reverse(); }
  rows.forEach((row) => columns.forEach((column) => {
    const square = `${FILES[column]}${8 - row}`;
    const piece = board[row][column];
    const legal = legalFromSelection.some((move) => move.to === square);
    const isLastMove = lastMove?.from === square || lastMove?.to === square;
    const isSelected = selectedSquare === square;
    const inCheck = game.inCheck && game.checkSquare === square;
    squares.push(
      <button key={square} type="button" className={`chess-square ${(row + column) % 2 === 0 ? "light" : "dark"}${isSelected ? " selected" : ""}${legal ? " legal" : ""}${isLastMove ? " last-move" : ""}${inCheck ? " in-check" : ""}${focusedSquare === square ? " keyboard-focus" : ""}`}
        aria-label={`${square}${piece ? ` ${piece.color === "w" ? "white" : "black"} ${piece.type}` : ""}${legal ? ", legal destination" : ""}`}
        onClick={() => selectBoardSquare(square)} onFocus={() => setFocusedSquare(square)} disabled={!connected || game.status !== "playing"}>
        {piece && <span className={`chess-piece ${piece.color}`}>{PIECE_SYMBOLS[`${piece.color}${piece.type}`]}</span>}
        {legal && !piece && <span className="chess-legal-dot" />}
        {legal && piece && <span className="chess-capture-ring" />}
        {column === (playerColor === "w" ? 0 : 7) && <span className="chess-coordinate rank">{8 - row}</span>}
        {row === (playerColor === "w" ? 7 : 0) && <span className="chess-coordinate file">{FILES[column]}</span>}
      </button>,
    );
  }));

  const handleKeys = (event) => {
    if (event.target.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.key === "Escape") {
      setSelectedSquare(null); setPromotionMove(null); setShowRules(false); setConfirmResign(false);
    } else if (event.key.toLowerCase() === "h") {
      setShowRules((visible) => !visible);
    } else if (event.key.toLowerCase() === "f") {
      boardRef.current?.classList.toggle("chess-board-expanded");
    } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
      if (!event.target.classList.contains("chess-square")) return;
      event.preventDefault();
      const displayRow = playerColor === "w" ? 8 - Number(focusedSquare[1]) : Number(focusedSquare[1]) - 1;
      const displayColumn = playerColor === "w" ? FILES.indexOf(focusedSquare[0]) : 7 - FILES.indexOf(focusedSquare[0]);
      const index = displayColumn + displayRow * 8;
      const next = Math.max(0, Math.min(63, index + (event.key === "ArrowUp" ? -8 : event.key === "ArrowDown" ? 8 : event.key === "ArrowLeft" ? -1 : 1)));
      const row = Math.floor(next / 8), column = next % 8;
      setFocusedSquare(`${playerColor === "w" ? FILES[column] : FILES[7 - column]}${playerColor === "w" ? 8 - row : row + 1}`);
    } else if (event.key === "Enter" || event.key === " ") {
      if (!event.target.classList.contains("chess-square")) return;
      event.preventDefault(); selectBoardSquare(focusedSquare);
    } else if (event.key.toLowerCase() === "r" && game.status !== "playing") {
      onRematch();
    }
  };

  const ownPlayer = game.players.find((player) => player.playerId === playerId);
  const opponent = game.players.find((player) => player.playerId !== playerId);
  const capturedFor = (color) => game.captured[color].map((type, index) => (
    <span key={`${type}-${index}`} className={`captured-piece ${color === "w" ? "black" : "white"}`}>{PIECE_SYMBOLS[`${color === "w" ? "b" : "w"}${type}`]}</span>
  ));
  const canClaimDraw = position.isThreefoldRepetition() || position.isDrawByFiftyMoves();

  return (
    <section className="chess-game" onKeyDown={handleKeys} aria-label="Chess game">
      <div className="chess-match-layout">
        <div className="chess-board-column">
          <PlayerCard player={opponent} isTurn={game.turn === opponent?.color && game.status === "playing"} remaining={displayedRemaining(opponent?.color ?? "b")} />
          <div className="chess-captured-row">{capturedFor(playerColor)}</div>
          <div className="chess-board" ref={boardRef} role="grid" aria-label="Chessboard">{squares}</div>
          <div className="chess-captured-row">{capturedFor(opponent?.color ?? "b")}</div>
          <PlayerCard player={ownPlayer} isTurn={game.turn === playerColor && game.status === "playing"} remaining={displayedRemaining(playerColor)} isOwn color={playerColor} />
        </div>
        <aside className="chess-match-panel">
          <div className="chess-status" role="status"><span className={game.inCheck ? "check-indicator" : "chess-status-dot"} /><strong>{resultText(game)}</strong></div>
          <p className="chess-time-control">{game.clock.timeControl.label}{game.clock.incrementMs ? ` · +${game.clock.incrementMs / 1000}s` : ""}</p>
          <div className="chess-action-row">
            {game.drawOfferBy && game.drawOfferBy !== playerId ? <>
              <button type="button" onClick={() => onAction("accept-draw")} disabled={!connected || game.status !== "playing"}><Handshake size={15} /> Accept draw</button>
              <button type="button" className="chess-secondary" onClick={() => onAction("decline-draw")} disabled={!connected || game.status !== "playing"}><X size={15} /> Decline</button>
            </> : <button type="button" onClick={() => onAction("offer-draw")} disabled={!canOfferDraw}><Handshake size={15} />{game.drawOfferBy === playerId ? "Draw offered" : "Offer draw"}</button>}
            <button type="button" className="chess-secondary" onClick={() => setConfirmResign(true)} disabled={!canMove}><Flag size={15} /> Resign</button>
          </div>
          <button type="button" className="chess-claim-button" onClick={() => onAction("claim-draw")} disabled={!canMove || !canClaimDraw}>Claim draw</button>
          <div className="chess-history"><h4>Move history</h4>{game.moveHistory.length ? <ol>
            {Array.from({ length: Math.ceil(game.moveHistory.length / 2) }, (_, index) => <li key={index}><span>{index + 1}.</span><span>{game.moveHistory[index * 2]?.san}</span><span>{game.moveHistory[index * 2 + 1]?.san ?? "…"}</span></li>)}
          </ol> : <p>Moves will appear here.</p>}</div>
          {game.status !== "playing" && <button type="button" className="chess-rematch-button" onClick={onRematch} disabled={!connected}><RefreshCw size={16} />{game.rematchVotes.includes(playerId) ? "Rematch requested" : "Request rematch"}</button>}
          <div className="chess-tools"><button type="button" className="chess-secondary" onClick={() => setShowRules(true)}><BookOpen size={15} /> Controls</button><button type="button" className="chess-secondary" onClick={() => boardRef.current?.classList.toggle("chess-board-expanded")}><Maximize2 size={15} /> Board size</button></div>
        </aside>
      </div>
      {promotionMove && <div className="chess-dialog-backdrop"><section className="chess-dialog" role="dialog" aria-modal="true" aria-labelledby="promotion-title"><h3 id="promotion-title">Promote pawn</h3><p>Choose the piece for your pawn.</p><div className="promotion-options">{PROMOTIONS.map((type) => <button type="button" key={type} onClick={() => sendMove(promotionMove.from, promotionMove.to, type)} aria-label={`Promote to ${PROMOTION_NAMES[type]}`}><span>{PIECE_SYMBOLS[`${playerColor}${type}`]}</span>{PROMOTION_NAMES[type]}</button>)}</div></section></div>}
      {confirmResign && <div className="chess-dialog-backdrop"><section className="chess-dialog" role="dialog" aria-modal="true" aria-labelledby="resign-title"><h3 id="resign-title">Resign this game?</h3><p>Your opponent will win the match.</p><div className="chess-dialog-actions"><button type="button" className="chess-secondary" onClick={() => setConfirmResign(false)}>Keep playing</button><button type="button" onClick={() => { setConfirmResign(false); onAction("resign"); }}>Resign</button></div></section></div>}
      {showRules && <div className="chess-dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setShowRules(false)}><section className="chess-dialog" role="dialog" aria-modal="true" aria-labelledby="controls-title"><button type="button" className="chess-dialog-close" onClick={() => setShowRules(false)} aria-label="Close controls"><X size={17} /></button><h3 id="controls-title">Chess controls</h3><p>Click a piece, then a highlighted legal square. The server validates every move.</p><ul><li>Arrow keys · navigate squares</li><li>Enter or Space · select square or move</li><li>Escape · cancel selection or dialog</li><li>H · open controls</li><li>F · toggle board size</li><li>R · request rematch after the game</li></ul><p>Online games do not support undo.</p></section></div>}
    </section>
  );
}

function PlayerCard({ player, isTurn, remaining, isOwn = false, color }) {
  return <div className={`chess-player-card${isTurn ? " active-turn" : ""}`}><PlayerAvatar player={{ username: player?.playerName, avatarUrl: player?.avatarUrl, customization: player?.customization }} className="chess-player-avatar" /><span className="chess-player-name"><strong>{player?.playerName ?? "Opponent"}</strong><small>{isOwn ? `${color === "w" ? "White" : "Black"} · You` : player?.color === "w" ? "White" : "Black"}</small></span><span className={`chess-clock${isTurn ? " running" : ""}`}>{formatClock(remaining)}</span></div>;
}