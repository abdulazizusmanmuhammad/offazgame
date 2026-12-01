import { io } from "socket.io-client";

export const multiplayerSocket = io(
  import.meta.env.VITE_SOCKET_URL || undefined,
  {
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5_000,
  },
);

const ACCOUNT_TOKEN_KEY = "offazgame.account-token";

export function requestRoomEvent(eventName, payload) {
  return new Promise((resolve, reject) => {
    if (!multiplayerSocket.connected) {
      reject(new Error("The multiplayer server is not connected."));
      return;
    }

    let authToken;
    try {
      authToken = sessionStorage.getItem(ACCOUNT_TOKEN_KEY);
    } catch {
      authToken = null;
    }
    const requestPayload = authToken && payload && typeof payload === "object"
      ? { ...payload, authToken }
      : payload;

    multiplayerSocket.timeout(8_000).emit(eventName, requestPayload, (timeoutError, response) => {
      if (timeoutError) {
        reject(new Error("The server did not respond. Please try again."));
        return;
      }
      if (!response?.ok) {
        const error = new Error(response?.error?.message || "The server could not complete that request.");
        error.code = response?.error?.code;
        reject(error);
        return;
      }
      resolve(response);
    });
  });
}
