import { useEffect, useMemo, useRef, useState } from "react";
import { Clock3, Flag, HelpCircle, LogOut, RotateCcw, Search, ShieldAlert, Sparkles } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import "./EightBallPool.css";

const TABLE = { width: 1000, height: 500, ballRadius: 10 };
const POCKETS = [
  [48, 48], [500, 38], [952, 48], [48, 452], [500, 462], [952, 452],
];
const BALL_COLORS = {
  1: "#f2d233", 2: "#276bc5", 3: "#d8343b", 4: "#7e50a6", 5: "#ef8b2d",
  6: "#328b50", 7: "#813c35", 8: "#171a20", 9: "#f2d233", 10: "#276bc5",
  11: "#d8343b", 12: "#7e50a6", 13: "#ef8b2d", 14: "#328b50", 15: "#813c35",
};

function formatDuration(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function frameBalls(game, elapsedMs) {
  const frames = game.lastShot?.frames;
  if (!frames?.length) return game.balls;
  if (elapsedMs <= frames[0].timeMs) {
    return game.balls.map((ball, index) => ({ ...ball, x: frames[0].balls[index][0], y: frames[0].balls[index][1], pocketed: Boolean(frames[0].balls[index][2]) }));
  }
  let afterIndex = frames.findIndex((frame) => frame.timeMs >= elapsedMs);
  if (afterIndex < 0) return game.balls;
  const before = frames[Math.max(0, afterIndex - 1)];
  const after = frames[afterIndex];
  const amount = after.timeMs === before.timeMs ? 1 : (elapsedMs - before.timeMs) / (after.timeMs - before.timeMs);
  return game.balls.map((ball, index) => {
    const first = before.balls[index];
    const second = after.balls[index];
    return {
      ...ball,
      x: first[0] + (second[0] - first[0]) * amount,
      y: first[1] + (second[1] - first[1]) * amount,
      pocketed: amount < 0.55 ? Boolean(first[2]) : Boolean(second[2]),
    };
  });
}

function ballLabel(ball) {
  return ball.kind === "cue" ? "Cue ball" : `Ball ${ball.number}${ball.number === 8 ? ", black eight ball" : `, ${ball.kind}`}`;
}

export default function EightBallPool({
  room,
  playerId,
  connected,
  onShoot,
  onPlaceCue,
  onSurrender,
  onRematch,
  onFindAnother,
  onReturnToDashboard,
}) {
  const game = room.game;
  const svgRef = useRef(null);
  const pointerStart = useRef(null);
  const [aimAngle, setAimAngle] = useState(0);
  const [power, setPower] = useState(0.72);
  const [shotBusy, setShotBusy] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [animationShotId, setAnimationShotId] = useState(null);
  const [animationElapsedMs, setAnimationElapsedMs] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [placementPreview, setPlacementPreview] = useState(null);
  const currentPlayer = game.players.find((player) => player.playerId === game.currentPlayerId);
  const winner = game.players.find((player) => player.playerId === game.winnerPlayerId);
  const victoryEffect = winner?.customization?.["victory-effect"];
  const abandoned = game.players.find((player) => player.playerId === game.abandonedPlayerId);
  const cueBall = game.balls.find((ball) => ball.kind === "cue");
  const isMyTurn = connected && game.status === "playing" && game.currentPlayerId === playerId;
  const canAim = isMyTurn && game.phase === "aiming";
  const canPlaceCue = isMyTurn && game.phase === "ball-in-hand";
  const shotIsAnimating = game.phase === "animating";
  const remainingMs = game.animationRemainingMs ?? game.lastShot?.durationMs ?? 0;
  const displayElapsed = animationShotId === game.lastShot?.id ? animationElapsedMs : 0;
  const displayBalls = shotIsAnimating ? frameBalls(game, displayElapsed) : game.balls;
  const pocketedNumbers = useMemo(() => new Set(game.balls.filter((ball) => ball.pocketed && ball.number > 0).map((ball) => ball.number)), [game.balls]);

  useEffect(() => {
    const startedAt = game.startedAt ?? room.startedAt ?? Date.now();
    const tick = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [game.startedAt, room.startedAt]);

  useEffect(() => {
    if (!shotIsAnimating || !game.lastShot?.frames?.length) return undefined;
    const shotId = game.lastShot.id;
    const duration = game.lastShot.durationMs;
    const startElapsed = Math.max(0, duration - remainingMs);
    let frameHandle;
    const startedAt = performance.now() - startElapsed;
    const animate = (now) => {
      const elapsed = Math.min(duration, Math.max(0, now - startedAt));
      setAnimationShotId(shotId);
      setAnimationElapsedMs(elapsed);
      if (elapsed < duration) frameHandle = window.requestAnimationFrame(animate);
    };
    frameHandle = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(frameHandle);
  }, [shotIsAnimating, game.lastShot?.id, game.lastShot?.durationMs, game.lastShot?.frames?.length, remainingMs]);

  const localPoint = (event) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: (event.clientX - rect.left) * TABLE.width / rect.width,
      y: (event.clientY - rect.top) * TABLE.height / rect.height,
    };
  };

  const aimAt = (point) => {
    if (!point || !cueBall || cueBall.pocketed) return;
    setAimAngle(Math.atan2(point.y - cueBall.y, point.x - cueBall.x));
  };

  const handlePointerDown = (event) => {
    const point = localPoint(event);
    if (!point) return;
    if (canPlaceCue) {
      setPlacementPreview(point);
      onPlaceCue(point);
      return;
    }
    if (!canAim || shotBusy) return;
    pointerStart.current = point;
    svgRef.current?.setPointerCapture?.(event.pointerId);
    aimAt(point);
  };

  const handlePointerMove = (event) => {
    const point = localPoint(event);
    if (canPlaceCue) setPlacementPreview(point);
    else if (canAim && !pointerStart.current) aimAt(point);
  };

  const handlePointerUp = async (event) => {
    const point = localPoint(event);
    if (!pointerStart.current || !point) return;
    const start = pointerStart.current;
    pointerStart.current = null;
    const dx = point.x - start.x;
    const dy = point.y - start.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 28 || !canAim || shotBusy) {
      aimAt(point);
      return;
    }
    const angle = Math.atan2(dy, dx);
    setAimAngle(angle);
    setPower(Math.min(1, Math.max(0.08, distance / 240)));
    await takeShot(angle, Math.min(1, Math.max(0.08, distance / 240)));
  };

  const takeShot = async (angle = aimAngle, shotPower = power) => {
    if (!canAim || shotBusy) return;
    setShotBusy(true);
    await onShoot(angle, shotPower);
    setShotBusy(false);
  };

  const surrender = () => {
    if (window.confirm("Surrender this 8 Ball Pool match? It will be recorded as abandoned and will not award coins or ranking points.")) {
      onSurrender();
    }
  };

  const statusText = game.status === "won"
    ? winner?.playerId === playerId ? "You won the match!" : `${winner?.playerName ?? "Your opponent"} wins the match`
    : game.status === "abandoned" ? `${abandoned?.playerName ?? "A player"} surrendered. No rewards were recorded.`
      : !connected ? "Reconnecting to the table…"
        : shotIsAnimating ? "Balls are rolling…"
          : canPlaceCue ? "Foul — place the cue ball anywhere on the felt"
            : isMyTurn ? "Your turn — aim and take a shot"
              : `${currentPlayer?.playerName ?? "Opponent"}'s turn`;

  const cueEndX = cueBall ? cueBall.x + Math.cos(aimAngle) * 300 : 0;
  const cueEndY = cueBall ? cueBall.y + Math.sin(aimAngle) * 300 : 0;
  const cueBackX = cueBall ? cueBall.x - Math.cos(aimAngle) * 63 : 0;
  const cueBackY = cueBall ? cueBall.y - Math.sin(aimAngle) * 63 : 0;

  return (
    <section className="pool-game" aria-label="8 Ball Pool match">
      <header className="pool-header">
        <div>
          <span className="pool-eyebrow">OFFAZGAME · LIVE MATCH</span>
          <h2>8 Ball Pool</h2>
          <p className={`pool-status ${game.status} ${shotIsAnimating ? "animating" : ""}`} role="status" aria-live="polite">{statusText}</p>
        </div>
        <div className="pool-header-actions">
          <div className="pool-timer"><Clock3 size={15} /><span>{formatDuration(elapsedSeconds)}</span><small>MATCH TIME</small></div>
          <button type="button" className="pool-help-button" onClick={() => setRulesOpen((open) => !open)} aria-expanded={rulesOpen}><HelpCircle size={16} /> Rules</button>
        </div>
      </header>

      <div className="pool-scoreboard">
        {game.players.map((player) => {
          const active = game.currentPlayerId === player.playerId && game.status === "playing";
          const remaining = player.group
            ? game.balls.filter((ball) => !ball.pocketed && ball.kind === player.group).length
            : null;
          return (
            <article className={`pool-player ${active ? "active" : ""} ${player.playerId === playerId ? "you" : ""}`} key={player.playerId}>
              <PlayerAvatar player={{ username: player.playerName, avatarUrl: player.avatarUrl, customization: player.customization }} className="pool-avatar" />
              <div className="pool-player-copy"><strong>{player.playerName}{player.playerId === playerId ? " (You)" : ""}</strong><small>{player.group ? `${player.group} · ${remaining} left` : "Group not assigned"}</small></div>
              {active && <span className="pool-turn-chip">AT TABLE</span>}
            </article>
          );
        })}
      </div>

      {rulesOpen && (
        <aside className="pool-rules" aria-label="8 Ball Pool rules">
          <strong>How to win</strong>
          <p>Pot a solid or stripe to claim that group. Keep your turn by pocketing one of your balls. After clearing your group, hit and pocket the 8 ball legally to win.</p>
          <p>A scratch, no contact, or wrong first contact is a foul. Your opponent gets ball-in-hand. Pocketing the 8 early or on a foul loses the match.</p>
        </aside>
      )}

      <div className="pool-table-layout">
        <div className={`pool-table-shell ${canAim ? "aimable" : ""} ${canPlaceCue ? "place-cue" : ""}`}>
          <svg
            className="pool-table"
            ref={svgRef}
            viewBox={`0 0 ${TABLE.width} ${TABLE.height}`}
            role="img"
            aria-label="Pool table with cue ball, numbered object balls, six pockets, and aiming line"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => { pointerStart.current = null; }}
          >
            <defs>
              <linearGradient id="pool-wood" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#6c3f29" /><stop offset="0.48" stopColor="#bd8050" /><stop offset="1" stopColor="#57301f" /></linearGradient>
              <linearGradient id="pool-felt" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#147555" /><stop offset="0.55" stopColor="#0d684c" /><stop offset="1" stopColor="#07563f" /></linearGradient>
              <radialGradient id="pool-ball-shine" cx="32%" cy="26%"><stop offset="0" stopColor="#fff" stopOpacity="0.85" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.12" /><stop offset="1" stopColor="#000" stopOpacity="0.28" /></radialGradient>
              {game.balls.filter((ball) => ball.number > 0).map((ball) => <clipPath id={`pool-clip-${ball.number}`} key={ball.number}><circle r={TABLE.ballRadius} /></clipPath>)}
            </defs>
            <rect x="7" y="8" width="986" height="484" rx="42" fill="#10141c" />
            <rect x="18" y="17" width="964" height="466" rx="39" fill="url(#pool-wood)" stroke="#d19a64" strokeWidth="4" />
            <rect x="35" y="32" width="930" height="436" rx="29" fill="#173b31" stroke="#44291f" strokeWidth="5" />
            <rect x="52" y="49" width="896" height="402" rx="13" fill="url(#pool-felt)" stroke="#2aaa7a" strokeWidth="3" />
            <path d="M 95 250 H 905" stroke="#c6f0d8" strokeOpacity="0.13" strokeWidth="1.5" strokeDasharray="5 8" />
            <path d="M 285 63 V 437" stroke="#d9f0db" strokeOpacity="0.28" strokeWidth="1.4" strokeDasharray="4 6" />
            <circle cx="285" cy="250" r="92" fill="none" stroke="#d9f0db" strokeOpacity="0.22" strokeWidth="1.5" />
            <circle cx="285" cy="250" r="2.5" fill="#d9f0db" fillOpacity="0.55" />
            {POCKETS.map(([x, y], index) => <g key={index}><circle cx={x} cy={y} r="24" fill="#070a0d" stroke="#d19a64" strokeWidth="4" /><circle cx={x} cy={y} r="18" fill="#030406" /></g>)}
            {canAim && cueBall && !cueBall.pocketed && (
              <g className="pool-aiming-guide" pointerEvents="none">
                <line x1={cueBall.x} y1={cueBall.y} x2={cueEndX} y2={cueEndY} stroke="#f4f6dc" strokeOpacity="0.62" strokeWidth="2" strokeDasharray="8 6" />
                <line x1={cueBackX} y1={cueBackY} x2={cueBall.x - Math.cos(aimAngle) * 18} y2={cueBall.y - Math.sin(aimAngle) * 18} stroke="#e3ad67" strokeWidth="5" strokeLinecap="round" />
              </g>
            )}
            {canPlaceCue && placementPreview && <circle cx={placementPreview.x} cy={placementPreview.y} r="11" fill="#fff" fillOpacity="0.35" stroke="#fff" strokeDasharray="3 3" pointerEvents="none" />}
            {displayBalls.filter((ball) => !ball.pocketed).map((ball) => {
              const isCue = ball.kind === "cue";
              const fill = isCue ? "#f7f7ee" : BALL_COLORS[ball.number];
              return (
                <g className={`pool-ball ${isCue ? "cue" : ball.kind}`} key={ball.id} transform={`translate(${ball.x} ${ball.y})`} aria-label={ballLabel(ball)}>
                  {!isCue && ball.kind === "stripes" && <><circle r="10" fill="#f8f6ed" /><rect x="-9.6" y="-5.7" width="19.2" height="11.4" fill={fill} clipPath={`url(#pool-clip-${ball.number})`} /></>}
                  {!isCue && ball.kind !== "stripes" && <circle r="10" fill={fill} />}
                  {isCue && <circle r="10" fill={fill} />}
                  <circle r="10" fill="url(#pool-ball-shine)" />
                  {!isCue && <><circle r="5.2" fill="#f8f7ef" /><text y="2.7" textAnchor="middle" fontSize="7" fontWeight="800" fill="#182027">{ball.number}</text></>}
                  {isCue && <circle cx="-3" cy="-3" r="1.3" fill="#d8dad0" />}
                </g>
              );
            })}
          </svg>
          <div className="pool-table-caption"><span>OFFAZGAME · 8 BALL</span><span>ROOM {room.code}</span></div>
        </div>

        <aside className="pool-controls">
          <div className="pool-power-panel">
            <div className="pool-power-heading"><span>SHOT POWER</span><strong>{Math.round(power * 100)}%</strong></div>
            <div className="pool-power-track" aria-hidden="true"><span style={{ width: `${power * 100}%` }} /></div>
            <input aria-label="Shot power" type="range" min="0.08" max="1" step="0.01" value={power} onChange={(event) => setPower(Number(event.target.value))} disabled={!canAim || !connected || shotBusy} />
            <div className="pool-power-labels"><span>SOFT</span><span>FULL</span></div>
          </div>
          {game.status === "playing" ? (
            <>
              {canPlaceCue ? <div className="pool-ball-in-hand-note"><ShieldAlert size={17} /><span>Tap or click a clear spot on the felt to place the cue ball.</span></div> : null}
              <button type="button" className="pool-action primary" onClick={() => takeShot()} disabled={!canAim || !connected || shotBusy}><Sparkles size={16} />{shotBusy ? "Shooting…" : "Shoot"}</button>
              <div className="pool-aim-actions"><button type="button" onClick={() => setAimAngle((angle) => angle - Math.PI / 36)} disabled={!canAim}>↶</button><span>AIM</span><button type="button" onClick={() => setAimAngle((angle) => angle + Math.PI / 36)} disabled={!canAim}>↷</button></div>
              <button type="button" className="pool-action subtle" onClick={surrender} disabled={!connected || shotIsAnimating}><Flag size={15} /> Surrender</button>
              <p className="pool-control-hint">Move over the table to aim. Drag in the shot direction for a quick power shot.</p>
            </>
          ) : (
            <>
              <div className={`pool-result ${winner ? "won" : "abandoned"}`}>{winner ? `${winner.playerName} wins` : "Match abandoned"}</div>
              <p className="pool-control-hint">{game.rematchVotes.length} of 2 rematch requests</p>
              <button type="button" className="pool-action primary" onClick={onRematch} disabled={!connected || game.phase !== "finished" || game.rematchVotes.includes(playerId)}><RotateCcw size={16} />{game.rematchVotes.includes(playerId) ? "Rematch requested" : "Request rematch"}</button>
              <button type="button" className="pool-action subtle" onClick={onFindAnother} disabled={!connected}><Search size={15} /> Find another opponent</button>
              <button type="button" className="pool-action subtle" onClick={onReturnToDashboard}><LogOut size={15} /> Return to dashboard</button>
            </>
          )}
          {game.lastShot?.foulReason && <p className="pool-foul-note"><ShieldAlert size={14} /> Foul: {game.lastShot.foulReason.replaceAll("_", " ")}</p>}
          <section className="pool-shot-history">
            <h3>Shot history</h3>
            {game.shotHistory.length ? game.shotHistory.slice(-5).reverse().map((shot) => (
              <div className="pool-shot-row" key={shot.id}>
                <span className="pool-shot-player"><i className={shot.shooterId === game.players[0].playerId ? "first" : "second"} /><strong>{shot.shooterName}</strong></span>
                <span>{shot.pocketedNumbers.length ? `Pocketed ${shot.pocketedNumbers.join(", ")}` : "No ball pocketed"}{shot.foulReason ? " · Foul" : ""}</span>
              </div>
            )) : <p className="pool-empty-history">No shots yet. Line up the cue and take your break.</p>}
          </section>
          <p className="pool-remaining-balls">Balls pocketed: {pocketedNumbers.size}/15</p>
        </aside>
      </div>

      {game.status !== "playing" && <div className={`pool-match-result${victoryEffect ? " has-effect" : ""}`} role="status"><span className="pool-eyebrow">MATCH RESULT</span><strong>{winner ? `${victoryEffect?.icon ? `${victoryEffect.icon} ` : ""}${winner.playerName} wins${victoryEffect ? ` · ${victoryEffect.name}` : ""}` : "Match abandoned"}</strong><span>{winner ? "Winner receives 50 coins and 20 ranking points when both players are signed in." : "Abandoned matches do not award coins or ranking points."}</span></div>}
      <footer className="pool-footer"><span>Solids 1–7 · Stripes 9–15 · Clear your group, then pocket the 8</span><span>Shot state is verified by the game server</span></footer>
    </section>
  );
}
