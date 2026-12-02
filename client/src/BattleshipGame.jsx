import { useEffect, useRef, useState } from "react";
import { Anchor, BookOpen, Check, Flag, Maximize2, RotateCw, Ship, Shuffle, Trash2, Undo2, Volume2, VolumeX } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./BattleshipGame.css";

const columns = "ABCDEFGHIJ";
const squares = Array.from({ length: 100 }, (_, index) => index);
const squareName = (index) => `${columns[index % 10]}${Math.floor(index / 10) + 1}`;
const typingTarget = (target) => target instanceof HTMLElement && Boolean(target.closest("input, textarea, select, [contenteditable=true]"));
const shipLengths = { carrier: 5, battleship: 4, cruiser: 3, submarine: 3, destroyer: 2 };

function cellsFor(shipId, start, orientation) {
  const length = shipLengths[shipId];
  if (!Number.isInteger(start) || start < 0 || start >= 100) return null;
  const row = Math.floor(start / 10);
  const column = start % 10;
  if ((orientation === "horizontal" && column + length > 10) || (orientation === "vertical" && row + length > 10)) return null;
  return Array.from({ length }, (_, offset) => orientation === "horizontal" ? start + offset : start + offset * 10);
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function BattleshipGame({ room, playerId, connected, onAction, onRematch, onReturnToLobby }) {
  const game = room.game;
  const player = game.players.find((candidate) => candidate.playerId === playerId);
  const opponent = game.players.find((candidate) => candidate.playerId !== playerId);
  const roomOpponent = room.players.find((candidate) => candidate.id === opponent?.playerId);
  const ownFleet = game.ownFleet ?? [];
  const [selectedShip, setSelectedShip] = useState("carrier");
  const [orientation, setOrientation] = useState("horizontal");
  const [focusedSquare, setFocusedSquare] = useState(55);
  const [helpOpen, setHelpOpen] = useState(false);
  const [resignOpen, setResignOpen] = useState(false);
  const [rematchOpen, setRematchOpen] = useState(false);
  const [actionError, setActionError] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [clockNow, setClockNow] = useState(0);
  const [draggedShip, setDraggedShip] = useState(null);
  const boardRef = useRef(null);
  const audioRef = useRef(null);
  const previousAttackCount = useRef(game.attackHistory.length);
  const placementOpen = game.status === "playing" && game.phase === "placement";
  const battleOpen = game.status === "playing" && game.phase === "battle";
  const canPlace = connected && placementOpen && !player?.ready;
  const canAttack = connected && battleOpen && game.currentPlayerId === playerId;
  const opponentReady = Boolean(opponent?.ready);
  const selectedCells = selectedShip ? cellsFor(selectedShip, focusedSquare, orientation) : null;
  const shipSkin = player?.customization?.["battleship-fleet"];
  const boardTheme = player?.customization?.["board-theme"]?.id ?? "";
  const shipAccent = shipSkin?.accent ?? "#6cd7df";
  const ownTargets = new Map((game.incomingAttacks ?? []).map((attack) => [attack.coordinate, attack]));
  const enemyTargets = new Map((game.ownAttacks ?? []).map((attack) => [attack.coordinate, attack]));
  const ownShipAt = (index) => ownFleet.find((ship) => ship.cells?.includes(index));
  const sunkCount = ownFleet.filter((ship) => ship.sunk).length;
  const remainingTime = Math.max(0, game.placementDeadlineAt - clockNow);
  const elapsedTime = game.battleStartedAt === null ? 0 : clockNow - game.battleStartedAt;
  const ownStats = { hits: player?.hits ?? 0, misses: player?.misses ?? 0, shipsSunk: player?.shipsSunk ?? 0 };
  const outcome = game.status === "won"
    ? game.winnerPlayerId === playerId ? "Victory — fleet destroyed" : `${opponent?.playerName ?? "Opponent"} wins`
    : game.status === "abandoned" ? "Battle abandoned" : "";

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!soundEnabled || game.attackHistory.length <= previousAttackCount.current) {
      previousAttackCount.current = game.attackHistory.length;
      return;
    }
    previousAttackCount.current = game.attackHistory.length;
    const AudioContextConstructor = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioContextConstructor) return;
    if (!audioRef.current) audioRef.current = new AudioContextConstructor();
    const context = audioRef.current;
    const lastAttack = game.attackHistory.at(-1);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = lastAttack.outcome === "hit" ? 160 : 520;
    gain.gain.value = 0.045;
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.12);
  }, [game.attackHistory, soundEnabled]);

  const sendAction = async (action, payload = {}) => {
    setActionError("");
    try {
      await onAction(action, payload);
    } catch (error) {
      setActionError(error.message);
    }
  };

  const placeAt = (index, shipId = selectedShip) => {
    if (!canPlace || !shipId) return;
    void sendAction("place", { shipId, start: index, orientation });
  };

  const activateSquare = (index, board) => {
    setFocusedSquare(index);
    if (board === "own" && placementOpen) {
      placeAt(index);
      return;
    }
    if (board === "enemy" && canAttack) void sendAction("attack", { coordinate: index });
  };

  const boardKeyDown = (event) => {
    if (typingTarget(event.target)) return;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      const row = Math.floor(focusedSquare / 10);
      const column = focusedSquare % 10;
      const nextRow = Math.max(0, Math.min(9, row + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0)));
      const nextColumn = Math.max(0, Math.min(9, column + (event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0)));
      setFocusedSquare(nextRow * 10 + nextColumn);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activateSquare(focusedSquare, placementOpen ? "own" : "enemy");
    } else if (event.key === "Escape") {
      setSelectedShip(null);
      setDraggedShip(null);
      setHelpOpen(false);
      setResignOpen(false);
      setRematchOpen(false);
    } else if (event.key.toLowerCase() === "r" && placementOpen) {
      setOrientation((current) => current === "horizontal" ? "vertical" : "horizontal");
    } else if (event.key.toLowerCase() === "u" && canPlace) {
      void sendAction("undo");
    } else if (event.key.toLowerCase() === "h") {
      setHelpOpen((current) => !current);
    } else if (event.key.toLowerCase() === "m") {
      setSoundEnabled((current) => !current);
    } else if (event.key.toLowerCase() === "f") {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void boardRef.current?.requestFullscreen().catch(() => setActionError("Fullscreen is unavailable in this browser."));
    } else if (event.key.toLowerCase() === "r" && game.status === "won") {
      setRematchOpen(true);
    }
  };

  const renderBoard = (board, title) => {
    const isOwn = board === "own";
    return <div className={`battleship-board-shell ${isOwn ? "friendly" : "enemy"}`}>
      <div className="battleship-board-heading"><div><strong>{title}</strong><span>{isOwn ? "Your fleet · hidden from opponent" : canAttack ? "Select a target coordinate" : `${opponent?.playerName ?? "Opponent"}'s waters`}</span></div><Anchor size={18} aria-hidden="true" /></div>
      <div className="battleship-grid-wrap">
        <span className="battleship-axis-corner" aria-hidden="true">·</span>
        <div className="battleship-axis-top" aria-hidden="true">{columns.split("").map((column) => <span key={column}>{column}</span>)}</div>
        <div className="battleship-axis-side" aria-hidden="true">{squares.filter((index) => index % 10 === 0).map((index) => <span key={index}>{Math.floor(index / 10) + 1}</span>)}</div>
        <div className="battleship-grid" role="grid" aria-label={`${title} 10 by 10 grid`}>
          {squares.map((index) => {
            const ship = isOwn ? ownShipAt(index) : null;
            const attack = isOwn ? ownTargets.get(index) : enemyTargets.get(index);
            const previewContains = canPlace && selectedCells?.includes(index);
            const previewValid = previewContains && selectedCells.every((cell) => !ownFleet.some((placed) => placed.id !== selectedShip && placed.cells?.includes(cell)));
            const previewInvalid = previewContains && !previewValid;
            const alreadyAttacked = !isOwn && Boolean(attack);
            const disabled = !connected || (isOwn ? !canPlace : !canAttack || alreadyAttacked);
            const classes = [
              "battleship-square",
              isOwn ? "friendly-water" : "enemy-water",
              ship ? "has-ship" : "",
              attack?.outcome === "hit" ? "is-hit" : "",
              attack?.outcome === "miss" ? "is-miss" : "",
              previewValid ? "preview-valid" : "",
              previewInvalid ? "preview-invalid" : "",
              focusedSquare === index ? "keyboard-focused" : "",
              alreadyAttacked ? "already-targeted" : "",
              shipSkin ? `skin-${shipSkin.id}` : "",
            ].filter(Boolean).join(" ");
            return <button key={index} type="button" role="gridcell" className={classes} aria-label={`${squareName(index)}${ship ? ` ${ship.name}` : ""}${attack ? ` ${attack.outcome}${attack.sunkShipName ? `, ${attack.sunkShipName} sunk` : ""}` : ""}`} disabled={disabled}
              onClick={() => activateSquare(index, board)} onFocus={() => setFocusedSquare(index)}
              onDragOver={(event) => { if (canPlace) event.preventDefault(); }}
              onDrop={(event) => { event.preventDefault(); const shipId = event.dataTransfer.getData("text/battleship") || draggedShip; if (shipId) { setSelectedShip(shipId); placeAt(index, shipId); } }}>
              {ship && <span className={`battleship-vessel-cell${ship.sunk ? " sunk" : ""}`} aria-hidden="true"><i /></span>}
              {attack && <span className={`battleship-impact ${attack.outcome}`} aria-hidden="true">{attack.outcome === "hit" ? "✹" : "·"}</span>}
              {previewValid && !ship && <span className="battleship-preview-dot" aria-hidden="true" />}
              <span className="battleship-square-coordinate">{squareName(index)}</span>
            </button>;
          })}
        </div>
      </div>
      <div className="battleship-grid-footer"><span>{isOwn ? `${5 - sunkCount} ships afloat` : `${opponent?.remainingShips ?? 5} enemy ships afloat`}</span><span>{isOwn ? `Received ${game.incomingAttacks?.length ?? 0} attacks` : `Fired ${game.ownAttacks?.length ?? 0} shots`}</span></div>
    </div>;
  };

  return <section className={`battleship-game theme-${boardTheme}`} aria-label="Battleship online match" onKeyDown={boardKeyDown} tabIndex={0} style={{ "--fleet-accent": shipAccent }}>
    <header className="battleship-header">
      <div><span className="battleship-eyebrow">NAVAL STRATEGY · ONLINE MATCH</span><h2>Battleship</h2><p>Deploy your fleet. Find theirs. Sink every ship.</p></div>
      <div className="battleship-header-actions">
        <button type="button" className={`battleship-icon-button${soundEnabled ? " active" : ""}`} onClick={() => setSoundEnabled((current) => !current)} aria-label={soundEnabled ? "Mute sounds" : "Enable sounds"} title="Sound (M)">{soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
        <button type="button" className="battleship-icon-button" onClick={() => setHelpOpen(true)} aria-label="Show instructions" title="Instructions (H)"><BookOpen size={17} /></button>
        <button type="button" className="battleship-icon-button" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void boardRef.current?.requestFullscreen().catch(() => setActionError("Fullscreen is unavailable in this browser.")); }} aria-label="Toggle fullscreen" title="Fullscreen (F)"><Maximize2 size={17} /></button>
      </div>
    </header>

    <div className="battleship-player-strip">
      {[opponent, player].map((candidate) => {
        const isYou = candidate.playerId === playerId;
        return <div className={`battleship-player-card${game.currentPlayerId === candidate.playerId && battleOpen ? " active-turn" : ""}`} key={candidate.playerId}>
          <PlayerAvatar player={{ username: candidate.playerName, avatarUrl: candidate.avatarUrl, customization: candidate.customization }} className="player-avatar battleship-avatar" />
          <div className="battleship-player-name"><strong>{candidate.playerName}{isYou ? " (You)" : ""}</strong><span>{isYou ? "Your fleet" : roomOpponent?.status === "reconnecting" ? "Reconnecting…" : "Enemy fleet"}</span></div>
          <div className="battleship-player-count"><strong>{candidate.remainingShips ?? 5}</strong><span>afloat</span></div>
          {battleOpen && game.currentPlayerId === candidate.playerId && <span className="battleship-turn-pip" aria-label="Current turn" />}
        </div>;
      })}
    </div>

    <div className="battleship-statusbar" aria-live="polite">
      {placementOpen ? <><span className="battleship-phase-badge placement">FLEET DEPLOYMENT</span><strong>Place five ships, then ready up</strong><span className="battleship-timer"><Anchor size={14} /> {formatDuration(remainingTime)}</span></>
        : battleOpen ? <><span className="battleship-phase-badge battle">LIVE BATTLE</span><strong>{canAttack ? "Your turn — choose an enemy coordinate" : `${opponent?.playerName ?? "Opponent"} is targeting your fleet`}</strong><span className="battleship-timer">{formatDuration(elapsedTime)}</span></>
          : <><span className={`battleship-phase-badge ${game.status}`}>{game.status === "won" ? "BATTLE COMPLETE" : "MATCH ENDED"}</span><strong>{outcome}</strong><span className="battleship-timer">{formatDuration(elapsedTime)}</span></>}
    </div>

    {placementOpen ? <div className="battleship-placement-layout">
      <section className="battleship-fleet-panel">
        <div className="battleship-section-title"><div><span className="battleship-section-kicker">FLEET COMMAND</span><h3>Your ships</h3></div><span className="battleship-placement-count">{ownFleet.filter((ship) => ship.cells).length}/5 placed</span></div>
        <div className="battleship-ship-list">
          {ownFleet.map((ship) => <button key={ship.id} type="button" draggable={canPlace} className={`battleship-ship-card${selectedShip === ship.id ? " selected" : ""}${ship.cells ? " placed" : ""}`} disabled={!canPlace} onClick={() => setSelectedShip(ship.id)} onDragStart={(event) => { setSelectedShip(ship.id); setDraggedShip(ship.id); event.dataTransfer.setData("text/battleship", ship.id); }} onDragEnd={() => setDraggedShip(null)}>
            <span className="battleship-ship-icon"><Ship size={18} /></span><span className="battleship-ship-label"><strong>{ship.name}</strong><small>{ship.length} squares{ship.cells ? " · deployed" : " · unplaced"}</small></span><span className="battleship-ship-shape" aria-hidden="true">{Array.from({ length: ship.length }, (_, index) => <i key={index} />)}</span>{ship.cells && <Check size={15} className="battleship-ship-check" />}
          </button>)}
        </div>
        <div className="battleship-placement-tools">
          <button type="button" onClick={() => setOrientation((current) => current === "horizontal" ? "vertical" : "horizontal")} disabled={!canPlace}><RotateCw size={15} /> Rotate {orientation}</button>
          <button type="button" onClick={() => void sendAction("undo")} disabled={!canPlace || ownFleet.every((ship) => !ship.cells)}><Undo2 size={15} /> Undo</button>
        </div>
        <div className="battleship-placement-tools secondary">
          <button type="button" onClick={() => void sendAction("randomize")} disabled={!canPlace}><Shuffle size={15} /> Random placement</button>
          <button type="button" onClick={() => void sendAction("reset")} disabled={!canPlace || ownFleet.every((ship) => !ship.cells)}><Trash2 size={15} /> Reset</button>
        </div>
        {player?.ready ? <div className="battleship-ready-message"><Check size={16} /><span>Fleet locked. Waiting for the other admiral.</span>{!opponentReady && <button type="button" onClick={() => void sendAction("unready")}>Cancel readiness</button>}</div>
          : <button type="button" className="battleship-ready-button" disabled={!connected || ownFleet.some((ship) => !ship.cells)} onClick={() => void sendAction("ready")}><Check size={16} /> Ready for battle</button>}
        <p className="battleship-placement-hint">Select a ship, then tap a starting square. Drag ships onto the grid for quick placement.</p>
      </section>
      {renderBoard("own", "Your ocean")}
    </div> : <div className="battleship-battle-layout">
      {renderBoard("own", "Your ocean")}
      {renderBoard("enemy", `${opponent?.playerName ?? "Enemy"}'s ocean`)}
    </div>}

    <div className="battleship-bottom-panels">
      <section className="battleship-info-panel"><div className="battleship-panel-heading"><h3>Battle statistics</h3><span>{formatDuration(elapsedTime)} elapsed</span></div><div className="battleship-stat-grid"><div><strong>{ownStats.hits}</strong><span>Hits</span></div><div><strong>{ownStats.misses}</strong><span>Misses</span></div><div><strong>{ownStats.shipsSunk}</strong><span>Ships sunk</span></div><div><strong>{game.ownAttacks?.length ?? 0}</strong><span>Shots fired</span></div></div></section>
      <section className="battleship-info-panel battleship-history"><div className="battleship-panel-heading"><h3>Attack log</h3><span>{game.attackHistory.length} actions</span></div>{game.attackHistory.length ? <ol>{game.attackHistory.slice(-8).reverse().map((attack, index) => <li key={`${attack.attackerId}-${attack.coordinate}-${attack.at}-${index}`} className={attack.outcome}><span className="battleship-log-dot" /><strong>{attack.attackerId === playerId ? "You" : opponent?.playerName}</strong><span>{squareName(attack.coordinate)} · {attack.outcome.toUpperCase()}{attack.sunkShipName ? ` · ${attack.sunkShipName} sunk` : ""}</span></li>)}</ol> : <p>No shots fired yet.</p>}</section>
    </div>

    <footer className="battleship-controls">
      {battleOpen && <button type="button" className="battleship-resign-button" disabled={!connected} onClick={() => setResignOpen(true)}><Flag size={15} /> Resign</button>}
      {game.status === "won" && <button type="button" className="battleship-rematch-button" disabled={!connected || game.rematchVotes.includes(playerId)} onClick={() => setRematchOpen(true)}>{game.rematchVotes.includes(playerId) ? "Rematch requested" : "Request rematch"}</button>}
      {game.rematchVotes.length > 0 && game.status === "won" && <span className="battleship-rematch-waiting" role="status">Waiting for your opponent to accept.</span>}
      <button type="button" className="battleship-lobby-button" onClick={onReturnToLobby}>Return to lobby</button>
    </footer>
    {actionError && <p className="battleship-error" role="alert">{actionError}</p>}
    {!connected && <p className="battleship-error" role="status">Reconnecting. Your fleet and match will resume when the connection returns.</p>}

    {helpOpen && <div className="battleship-modal-backdrop" role="presentation" onClick={() => setHelpOpen(false)}><div className="battleship-modal" role="dialog" aria-modal="true" aria-labelledby="battleship-help-title" onClick={(event) => event.stopPropagation()}><button type="button" className="battleship-modal-close" onClick={() => setHelpOpen(false)} aria-label="Close instructions">×</button><span className="battleship-section-kicker">FIELD GUIDE</span><h3 id="battleship-help-title">How to play</h3><ul><li>Place the Carrier (5), Battleship (4), Cruiser (3), Submarine (3), and Destroyer (2) without overlap.</li><li>Both players ready before combat begins. Each turn, attack one coordinate on the enemy grid.</li><li>Hit every square of a ship to sink it. Sink all five ships to win.</li><li>Fleet coordinates remain private; the server reveals only your own fleet and attack results.</li></ul><p><strong>Keyboard:</strong> arrows navigate · Enter/Space place or attack · R rotate · U undo placement · Esc cancel · H help · M sound · F fullscreen.</p><button type="button" className="battleship-ready-button" onClick={() => setHelpOpen(false)}>Understood</button></div></div>}
    {resignOpen && <div className="battleship-modal-backdrop"><div className="battleship-modal" role="dialog" aria-modal="true" aria-labelledby="battleship-resign-title"><h3 id="battleship-resign-title">Abandon this battle?</h3><p>Your opponent will win the match.</p><div className="battleship-modal-actions"><button type="button" onClick={() => setResignOpen(false)}>Keep playing</button><button type="button" className="danger" onClick={() => { setResignOpen(false); void sendAction("resign"); }}>Resign</button></div></div></div>}
    {rematchOpen && <div className="battleship-modal-backdrop"><div className="battleship-modal" role="dialog" aria-modal="true" aria-labelledby="battleship-rematch-title"><h3 id="battleship-rematch-title">Request a rematch?</h3><p>A new secret fleet and battle will start after both players agree.</p><div className="battleship-modal-actions"><button type="button" onClick={() => setRematchOpen(false)}>Cancel</button><button type="button" className="primary" onClick={() => { setRematchOpen(false); void onRematch(); }}>Request rematch</button></div></div></div>}
  </section>;
}