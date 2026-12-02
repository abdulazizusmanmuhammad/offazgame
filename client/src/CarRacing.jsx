import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Flag, Gauge, Home, Pause, Play, RotateCcw, Volume2, VolumeX, Zap } from "lucide-react";
import { PlayerAvatar } from "./AccountPanel.jsx";
import { getRacingTrackGeometry, RACING_CHECKPOINT_COUNT, RACING_TRACKS } from "../../shared/racing.js";
import "./CarRacing.css";

const WORLD_WIDTH = 1000;
const WORLD_HEIGHT = 700;
const EMPTY_INPUT = { accelerate: false, brake: false, left: false, right: false, drift: false, nitro: false };
const KEY_CONTROLS = {
  KeyW: "accelerate", ArrowUp: "accelerate", KeyS: "brake", ArrowDown: "brake",
  KeyA: "left", ArrowLeft: "left", KeyD: "right", ArrowRight: "right",
  Space: "drift", ShiftLeft: "nitro", ShiftRight: "nitro",
};

function formatRaceTime(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}.${String(Math.floor((milliseconds % 1000) / 100))}`;
}

function formatPosition(position) {
  const lastTwoDigits = position % 100;
  const suffix = lastTwoDigits >= 11 && lastTwoDigits <= 13 ? "th" : ["th", "st", "nd", "rd"][position % 10];
  return `${position}${suffix}`;
}

function roundedRect(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function drawEnvironment(context, track) {
  context.fillStyle = track.background;
  context.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
  if (track.environment === "city") {
    context.strokeStyle = "rgba(131, 224, 214, .09)";
    context.lineWidth = 2;
    for (let x = 25; x < WORLD_WIDTH; x += 74) {
      context.beginPath(); context.moveTo(x, 0); context.lineTo(x, WORLD_HEIGHT); context.stroke();
    }
    for (let y = 28; y < WORLD_HEIGHT; y += 74) {
      context.beginPath(); context.moveTo(0, y); context.lineTo(WORLD_WIDTH, y); context.stroke();
    }
    for (let row = 0; row < 7; row += 1) {
      for (let column = 0; column < 10; column += 1) {
        const x = 24 + column * 102;
        const y = 22 + row * 96;
        const centerDistance = Math.hypot((x + 25 - 500) / 310, (y + 22 - 350) / 210);
        if (centerDistance > 1.48 && centerDistance < 2.45) {
          context.fillStyle = (row + column) % 2 ? "#263b3b" : "#304443";
          context.fillRect(x, y, 44, 42);
          context.fillStyle = "rgba(113, 231, 211, .2)";
          context.fillRect(x + 7, y + 7, 5, 5);
          context.fillRect(x + 18, y + 7, 5, 5);
        }
      }
    }
  } else if (track.environment === "desert") {
    context.strokeStyle = "rgba(255, 215, 149, .14)";
    context.lineWidth = 3;
    for (let row = 0; row < 8; row += 1) {
      context.beginPath();
      context.moveTo(0, row * 100 + 20);
      context.bezierCurveTo(250, row * 100 - 30, 690, row * 100 + 60, WORLD_WIDTH, row * 100 + 4);
      context.stroke();
    }
    [[80, 90], [904, 86], [76, 620], [921, 620], [146, 328], [854, 351]].forEach(([x, y], index) => {
      context.fillStyle = "#604838";
      context.fillRect(x - 9, y + 12, 18, 30);
      context.fillStyle = index % 2 ? "#a9794b" : "#ba8b57";
      context.beginPath(); context.arc(x, y, 24, 0, Math.PI * 2); context.fill();
    });
  } else {
    for (let row = 0; row < 8; row += 1) {
      for (let column = 0; column < 12; column += 1) {
        const x = 28 + column * 84 + (row % 2) * 32;
        const y = 24 + row * 91;
        const distance = Math.hypot((x - 500) / 310, (y - 350) / 215);
        if (distance > 1.3) {
          context.fillStyle = (row + column) % 2 ? "#1c3e31" : "#2c5840";
          context.beginPath(); context.arc(x, y, 17 + ((row * 3 + column) % 9), 0, Math.PI * 2); context.fill();
          context.fillStyle = "rgba(155, 227, 139, .18)";
          context.beginPath(); context.arc(x - 5, y - 6, 6, 0, Math.PI * 2); context.fill();
        }
      }
    }
  }
}

function drawTrack(context, track, geometry) {
  const drawPath = () => {
    context.beginPath();
    geometry.forEach((point, index) => {
      if (index === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    });
    context.closePath();
  };
  drawPath();
  context.strokeStyle = "rgba(10, 14, 21, .48)";
  context.lineWidth = track.roadWidth + 26;
  context.lineJoin = "round";
  context.stroke();
  drawPath();
  context.strokeStyle = track.accent;
  context.lineWidth = track.roadWidth + 12;
  context.stroke();
  drawPath();
  context.strokeStyle = track.road;
  context.lineWidth = track.roadWidth;
  context.stroke();
  drawPath();
  context.strokeStyle = "rgba(242, 240, 223, .46)";
  context.lineWidth = 2;
  context.setLineDash([15, 17]);
  context.stroke();
  context.setLineDash([]);

  const startX = 500;
  const startY = 350 - track.radiusY;
  const blockSize = 10;
  for (let row = -Math.ceil(track.roadWidth / 2 / blockSize); row < Math.ceil(track.roadWidth / 2 / blockSize); row += 1) {
    for (let column = 0; column < 2; column += 1) {
      context.fillStyle = (row + column) % 2 ? "#f4f4ee" : "#151a22";
      context.fillRect(startX - blockSize + column * blockSize, startY + row * blockSize, blockSize, blockSize);
    }
  }
}

function drawCar(context, runner, position) {
  const paint = runner.customization?.["racing-car"]?.accent || runner.color;
  context.save();
  context.translate(position.x, position.y);
  context.rotate(runner.heading);
  if (runner.speed > 280) {
    context.fillStyle = "rgba(90, 227, 255, .78)";
    context.beginPath(); context.moveTo(-20, -4); context.lineTo(-42, 0); context.lineTo(-20, 4); context.fill();
  }
  if (runner.drifting) {
    context.strokeStyle = "rgba(230, 238, 241, .48)";
    context.lineWidth = 4;
    context.beginPath(); context.moveTo(-13, -11); context.lineTo(-33, -18); context.moveTo(-13, 11); context.lineTo(-33, 18); context.stroke();
  }
  context.fillStyle = "#10131a";
  [[-12, -13], [8, -13], [-12, 8], [8, 8]].forEach(([x, y]) => context.fillRect(x, y, 9, 5));
  context.fillStyle = paint;
  roundedRect(context, -21, -10, 42, 20, 6);
  context.fill();
  context.fillStyle = "rgba(16, 29, 42, .88)";
  roundedRect(context, -5, -7, 13, 14, 4);
  context.fill();
  context.fillStyle = "#fff0c1";
  context.fillRect(16, -7, 4, 4);
  context.fillRect(16, 3, 4, 4);
  context.fillStyle = "#ff596d";
  context.fillRect(-20, -7, 3, 4);
  context.fillRect(-20, 3, 3, 4);
  context.restore();
}

function playCue(audioRef, enabled, kind) {
  if (!enabled || typeof window === "undefined") return;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioRef.current) audioRef.current = new AudioContextClass();
    const context = audioRef.current;
    void context.resume();
    const notes = kind === "win" ? [523, 659, 784, 1047] : kind === "start" ? [440, 660] : [330];
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const startAt = context.currentTime + index * 0.1;
      oscillator.type = "triangle";
      oscillator.frequency.setValueAtTime(frequency, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(0.045, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.2);
      oscillator.connect(gain); gain.connect(context.destination);
      oscillator.start(startAt); oscillator.stop(startAt + 0.21);
    });
  } catch {
    // Sound is optional; the race remains playable if browser audio is unavailable.
  }
}

export default function CarRacing({ room, playerId, connected, onInput, onRematch, onReturnToDashboard }) {
  const canvasRef = useRef(null);
  const gameRef = useRef(room.game);
  const inputRef = useRef({ ...EMPTY_INPUT });
  const touchRef = useRef({});
  const lastSentRef = useRef(JSON.stringify(EMPTY_INPUT));
  const onInputRef = useRef(onInput);
  const connectedRef = useRef(connected);
  const pausedRef = useRef(false);
  const renderedCarsRef = useRef(new Map());
  const audioRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [soundOn, setSoundOn] = useState(false);

  useEffect(() => { gameRef.current = room.game; }, [room.game]);
  useEffect(() => { onInputRef.current = onInput; }, [onInput]);
  useEffect(() => { connectedRef.current = connected; }, [connected]);
  useEffect(() => { pausedRef.current = paused; }, [paused]);

  const track = RACING_TRACKS.find((candidate) => candidate.id === room.game.trackId) ?? RACING_TRACKS[0];
  const geometry = useMemo(() => getRacingTrackGeometry(track.id, 120), [track.id]);
  const miniPath = geometry.map((point) => `${point.x},${point.y}`).join(" ");
  const myCar = room.game.players.find((runner) => runner.playerId === playerId);
  const rankings = [...room.game.players].sort((a, b) => a.position - b.position);
  const remainingTime = room.game.raceElapsedMs;
  const timeLabel = formatRaceTime(remainingTime);
  const nextCheckpoint = room.game.status === "racing" && myCar
    ? `${myCar.nextCheckpoint}/${RACING_CHECKPOINT_COUNT}`
    : "—";

  const publishInput = useCallback(() => {
    const input = connectedRef.current && !pausedRef.current
      ? { ...inputRef.current }
      : { ...EMPTY_INPUT };
    const serialized = JSON.stringify(input);
    if (serialized === lastSentRef.current) return;
    lastSentRef.current = serialized;
    const game = gameRef.current;
    if (game && ["countdown", "racing"].includes(game.status)) onInputRef.current(input);
  }, []);

  const setControl = useCallback((key, active) => {
    inputRef.current[key] = active;
    publishInput();
  }, [publishInput]);

  useEffect(() => {
    const isTyping = (target) => target instanceof HTMLElement
      && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    const keyDown = (event) => {
      if (isTyping(event.target)) return;
      if (event.code === "Escape") {
        event.preventDefault();
        pausedRef.current = !pausedRef.current;
        setPaused(pausedRef.current);
        publishInput();
        return;
      }
      const control = KEY_CONTROLS[event.code];
      if (!control) return;
      event.preventDefault();
      if (event.repeat || inputRef.current[control]) return;
      inputRef.current[control] = true;
      publishInput();
    };
    const keyUp = (event) => {
      const control = KEY_CONTROLS[event.code];
      if (!control) return;
      event.preventDefault();
      if (!inputRef.current[control]) return;
      inputRef.current[control] = false;
      publishInput();
    };
    const clearControls = () => {
      inputRef.current = { ...EMPTY_INPUT };
      touchRef.current = {};
      publishInput();
    };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", clearControls);
    return () => {
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", clearControls);
      inputRef.current = { ...EMPTY_INPUT };
      lastSentRef.current = "";
      const game = gameRef.current;
      if (game && ["countdown", "racing"].includes(game.status)) onInputRef.current({ ...EMPTY_INPUT });
    };
  }, [publishInput]);

  useEffect(() => {
    if (!connected) {
      inputRef.current = { ...EMPTY_INPUT };
      touchRef.current = {};
      publishInput();
    }
  }, [connected, publishInput]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    canvas.width = WORLD_WIDTH * 2;
    canvas.height = WORLD_HEIGHT * 2;
    const context = canvas.getContext("2d");
    context.scale(2, 2);
    let animationFrame;
    const draw = () => {
      const game = gameRef.current;
      if (!game) return;
      drawEnvironment(context, track);
      drawTrack(context, track, geometry);
      for (const runner of game.players) {
        let rendered = renderedCarsRef.current.get(runner.playerId);
        if (!rendered) {
          rendered = { x: runner.x, y: runner.y, heading: runner.heading };
          renderedCarsRef.current.set(runner.playerId, rendered);
        }
        rendered.x += (runner.x - rendered.x) * 0.32;
        rendered.y += (runner.y - rendered.y) * 0.32;
        let angleDiff = runner.heading - rendered.heading;
        while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
        while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
        rendered.heading += angleDiff * 0.32;
        context.save();
        context.translate(rendered.x, rendered.y);
        context.fillStyle = "rgba(6, 10, 16, .86)";
        roundedRect(context, -32, -26, 64, 18, 8);
        context.fill();
        context.fillStyle = "#fff";
        context.font = "bold 11px system-ui";
        context.textAlign = "center";
        context.fillText(runner.name.slice(0, 14), 0, -13);
        context.restore();
        drawCar(context, runner, rendered);
      }
      if (game.status === "countdown" || (game.status === "racing" && game.serverTime - game.startedAt < 650)) {
        const count = Math.ceil(game.countdownRemainingMs / 1000);
        context.fillStyle = "rgba(7, 11, 19, .45)";
        context.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
        context.fillStyle = "#fff";
        context.font = "900 136px system-ui";
        context.textAlign = "center";
        context.fillText(game.status === "countdown" ? String(Math.max(1, count)) : "GO!", WORLD_WIDTH / 2, WORLD_HEIGHT / 2 + 44);
      }
      animationFrame = window.requestAnimationFrame(draw);
    };
    animationFrame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [geometry, track]);

  const countdownNumber = room.game.countdownRemainingMs > 0 ? Math.ceil(room.game.countdownRemainingMs / 1000) : 0;
  const lastCountdownRef = useRef(countdownNumber);
  useEffect(() => {
    if (countdownNumber !== lastCountdownRef.current && countdownNumber > 0) playCue(audioRef, soundOn, "countdown");
    if (room.game.status === "racing" && lastCountdownRef.current > 0) playCue(audioRef, soundOn, "start");
    if (room.game.status === "won" && lastCountdownRef.current !== -1) playCue(audioRef, soundOn, "win");
    lastCountdownRef.current = room.game.status === "won" ? -1 : countdownNumber;
  }, [countdownNumber, room.game.status, soundOn]);

  const holdControl = useCallback((control) => ({
    onPointerDown: (event) => { event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId); setControl(control, true); },
    onPointerUp: (event) => { event.preventDefault(); setControl(control, false); },
    onPointerCancel: () => setControl(control, false),
    onLostPointerCapture: () => setControl(control, false),
  }), [setControl]);

  return (
    <section className={`car-racing-game track-${track.environment}`} aria-label="Multiplayer car racing game">
      <header className="racing-topbar">
        <div><span className="racing-kicker">OFFAZGAME RACING</span><h2>{track.name}</h2></div>
        <div className="racing-topbar-actions">
          <span className="racing-room-label">Room {room.code}</span>
          <button type="button" className="racing-icon-button" onClick={() => setSoundOn((enabled) => !enabled)} aria-label={soundOn ? "Mute race sounds" : "Enable race sounds"}>{soundOn ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
          <button type="button" className="racing-icon-button" onClick={() => { pausedRef.current = !pausedRef.current; setPaused(pausedRef.current); publishInput(); }} aria-label={paused ? "Resume controls" : "Pause controls"}>{paused ? <Play size={17} /> : <Pause size={17} />}</button>
        </div>
      </header>

      <div className="racing-layout">
        <div className="racing-race-area">
          <div className="racing-canvas-wrap">
            <canvas ref={canvasRef} className="racing-canvas" aria-label={`${track.name} race track`} />
            <div className="racing-position-badge"><span>POSITION</span><strong>{myCar?.position ?? "—"}<small>/{room.game.players.length}</small></strong></div>
            <div className="racing-lap-badge"><span>LAP</span><strong>{Math.min(myCar?.lap ?? 1, room.game.laps)}<small>/{room.game.laps}</small></strong></div>
            {paused && room.game.status === "racing" && <div className="racing-paused-banner"><Pause size={18} /> Controls paused on this device</div>}
          </div>
          <div className="racing-race-hud">
            <div className="racing-speedometer"><Gauge size={17} /><strong>{Math.round(Math.abs(myCar?.speed ?? 0))}</strong><span>KM/H</span></div>
            <div className="racing-nitro"><div><Zap size={15} /><span>NITRO</span><strong>{Math.round(myCar?.nitro ?? 0)}%</strong></div><i><b style={{ width: `${myCar?.nitro ?? 0}%` }} /></i></div>
            <div className="racing-clock"><Flag size={16} /><span>{timeLabel}</span></div>
            <div className="racing-checkpoint"><span>CHECKPOINT</span><strong>{nextCheckpoint}</strong></div>
          </div>
          <div className="racing-mobile-controls" aria-label="Touch driving controls">
            <div className="racing-steering-pad">
              <button type="button" aria-label="Steer left" {...holdControl("left")}><ArrowLeft size={24} /></button>
              <button type="button" aria-label="Steer right" {...holdControl("right")}><ArrowRight size={24} /></button>
            </div>
            <div className="racing-drive-pad">
              <button type="button" className="racing-brake" aria-label="Brake or reverse" {...holdControl("brake")}><ArrowDown size={18} /> BRAKE</button>
              <button type="button" className="racing-accelerate" aria-label="Accelerate" {...holdControl("accelerate")}><ArrowUp size={19} /> GO</button>
              <button type="button" className="racing-drift" aria-label="Drift" {...holdControl("drift")}>DRIFT</button>
              <button type="button" className="racing-nitro-button" aria-label="Nitro boost" {...holdControl("nitro")}><Zap size={17} /> NITRO</button>
            </div>
          </div>
        </div>

        <aside className="racing-sidebar">
          <div className="racing-leaderboard-card">
            <div className="racing-card-heading"><div><span>LIVE ORDER</span><h3>Race standings</h3></div><span className="racing-live-dot">LIVE</span></div>
            <ol className="racing-standings">
              {rankings.map((runner) => (
                <li className={runner.playerId === playerId ? "is-you" : ""} key={runner.playerId}>
                  <span className="racing-rank-number">{runner.position}</span>
                  <PlayerAvatar player={{ username: runner.name, avatarUrl: runner.avatarUrl, customization: runner.customization }} className="player-avatar racing-player-avatar" />
                  <span className="racing-racer-name">{runner.name}{runner.playerId === playerId && <small>YOU</small>}<em>{runner.dnf ? "Did not finish" : runner.finishPosition ? `Finished ${formatPosition(runner.finishPosition)}` : `Lap ${Math.min(runner.lap, room.game.laps)} · CP ${runner.nextCheckpoint}`}</em></span>
                  <i className="racing-car-mark" style={{ "--car-paint": runner.customization?.["racing-car"]?.accent || runner.color }} />
                </li>
              ))}
            </ol>
          </div>
          <div className="racing-map-card">
            <div className="racing-card-heading"><div><span>TRACK MAP</span><h3>{track.name}</h3></div></div>
            <svg viewBox="0 0 1000 700" role="img" aria-label={`${track.name} minimap`}>
              <polyline points={miniPath} fill="none" stroke="rgba(255,255,255,.24)" strokeWidth={track.roadWidth + 10} strokeLinejoin="round" />
              <polyline points={miniPath} fill="none" stroke={track.accent} strokeWidth={track.roadWidth} strokeLinejoin="round" />
              <polyline points={miniPath} fill="none" stroke="#343943" strokeWidth={track.roadWidth - 8} strokeLinejoin="round" />
              {room.game.players.map((runner) => <circle key={runner.playerId} cx={runner.x} cy={runner.y} r="15" fill={runner.customization?.["racing-car"]?.accent || runner.color} stroke="#fff" strokeWidth="5" />)}
            </svg>
          </div>
          <div className="racing-controls-note"><strong>DRIVE</strong><span>WASD / arrows · Space drift · Shift nitro</span><small>{connected ? "Synced to the race server" : "Reconnecting — car controls paused"}</small></div>
        </aside>
      </div>

      {room.game.status === "won" && (
        <div className="racing-results-backdrop" role="dialog" aria-modal="true" aria-labelledby="race-result-title">
          <div className="racing-results-card">
            <span className="racing-kicker">RACE COMPLETE</span>
            <h2 id="race-result-title">{room.game.winnerPlayerId === playerId ? "First place!" : "Checkered flag"}</h2>
            <p>{room.game.winnerPlayerId === playerId ? "You took the lead and won the race." : `${room.game.players.find((runner) => runner.playerId === room.game.winnerPlayerId)?.name ?? "A racer"} won this race.`}</p>
            <ol>{rankings.map((runner) => <li key={runner.playerId}><span>{runner.position}</span><b>{runner.name}</b><small>{runner.dnf ? "DNF" : runner.finishedAt ? formatRaceTime(runner.finishedAt - room.game.startedAt) : "—"}</small></li>)}</ol>
            <div className="racing-result-actions">
              <button type="button" className="create" onClick={onRematch} disabled={room.game.rematchVotes?.includes(playerId)}><RotateCcw size={16} />{room.game.rematchVotes?.includes(playerId) ? "Rematch requested" : "Race again"}</button>
              <button type="button" className="secondary-button" onClick={onReturnToDashboard}><Home size={16} />Leave race</button>
            </div>
          </div>
        </div>
      )}
      {room.game.status === "abandoned" && (
        <div className="racing-results-backdrop" role="dialog" aria-modal="true" aria-labelledby="race-abandoned-title">
          <div className="racing-results-card"><span className="racing-kicker">RACE ENDED</span><h2 id="race-abandoned-title">No finishers</h2><p>All active racers left before anyone finished.</p><div className="racing-result-actions"><button type="button" className="create" onClick={onRematch}><RotateCcw size={16} />Try again</button><button type="button" className="secondary-button" onClick={onReturnToDashboard}><Home size={16} />Leave race</button></div></div>
        </div>
      )}
    </section>
  );
}
