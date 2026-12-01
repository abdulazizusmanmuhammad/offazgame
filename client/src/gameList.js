export const games = [
  { id: "tic-tac-toe", name: "Tic Tac Toe", players: "2 Players", icon: "❌", color: "#7557ff" },
  { id: "ludo", name: "Ludo", players: "2–4 Players", icon: "🎲", color: "#ff7043" },
  { id: "snake-and-ladders", name: "Snakes and Ladders", players: "2–4 Players", icon: "🐍", color: "#24b47e" },
  { id: "connect-4", name: "Connect 4", players: "2 Players", icon: "🔴", color: "#e9a23b" },
  { id: "8-ball-pool", name: "8 Ball Pool", players: "2 Players", icon: "🎱", color: "#358caa" },
  { id: "rock-paper-scissors", name: "Rock Paper Scissors", players: "2 Players", icon: "✊", color: "#ec65a5" },
  { id: "chess", name: "Chess", players: "2 Players", icon: "♟️", color: "#5688e8" },
  { id: "checkers", name: "Checkers", players: "2 Players", icon: "🔴", color: "#d65c5c" },
  { id: "battleship", name: "Battleship", players: "2 Players", icon: "🚢", color: "#358caa" },
  { id: "car-racing", name: "Car Racing", players: "2–4 Players", icon: "🏎️", color: "#df873b" },
];

export function gameName(gameId) {
  return games.find((game) => game.id === gameId)?.name ?? gameId;
}
