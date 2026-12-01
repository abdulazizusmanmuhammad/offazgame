function positiveInteger(value, name, fallback, { allowZero = false } = {}) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (
    !Number.isInteger(parsed)
    || parsed < (allowZero ? 0 : 1)
  ) {
    throw new Error(`${name} must be a ${allowZero ? "non-negative" : "positive"} integer.`);
  }
  return parsed;
}

export function readConfig(environment = process.env) {
  const origins = (environment.CLIENT_ORIGINS
    ?? "http://localhost:5173,http://127.0.0.1:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    throw new Error("CLIENT_ORIGINS must contain at least one allowed frontend origin.");
  }

  const roomCodeLength = positiveInteger(
    environment.ROOM_CODE_LENGTH,
    "ROOM_CODE_LENGTH",
    6,
  );
  if (roomCodeLength < 4 || roomCodeLength > 10) {
    throw new Error("ROOM_CODE_LENGTH must be between 4 and 10.");
  }

  return {
    host: environment.HOST || "0.0.0.0",
    port: positiveInteger(environment.PORT, "PORT", 3001, { allowZero: true }),
    clientOrigins: origins,
    roomCodeLength,
    playerReconnectGraceMs: positiveInteger(
      environment.PLAYER_RECONNECT_GRACE_MS,
      "PLAYER_RECONNECT_GRACE_MS",
      60_000,
    ),
    databasePath: environment.DATABASE_PATH || "./data/offazgame.sqlite",
  };
}
