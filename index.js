import express from "express";
import http from "http";
import { Server } from "socket.io";
import cors from "cors";

const PORT = process.env.PORT || 3000;
const app = express();
app.use(cors());
app.get("/", (_req, res) => res.send("Door Survival server ✅"));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*", methods: ["GET","POST"] } });

// -------------- Game Types ---------------
const PHASES = { LOBBY: "lobby", ROUND: "round", SHOP: "shop", ENDED: "ended" };

// Room state structure:
// {
//   players: Map(socketId, {id,name,x,y,alive,coins,lives,speed,skin}),
//   hostId, phase, wave, doors: [{id,x,y,type,openedBy:null}], aliveCount,
//   shopEndsAt: timestamp, roundTimerId
// }
const rooms = new Map();

function initRoom(code) {
  if (!rooms.has(code)) {
    rooms.set(code, {
      players: new Map(),
      hostId: null,
      phase: PHASES.LOBBY,
      wave: 0,
      doors: [],
      roundTimerId: null,
      shopEndsAt: 0
    });
  }
  return rooms.get(code);
}

function roomPlayersArray(room) {
  return Array.from(room.players.values()).map(p => ({
    id: p.id, name: p.name, x: p.x, y: p.y, alive: p.alive,
    coins: p.coins, lives: p.lives, speed: p.speed, skin: p.skin
  }));
}

function rand(min, max) { return Math.floor(Math.random()*(max-min+1))+min; }

function generateDoors(num, W, H) {
  // Guarantee at least these: death, treasure(big), life, outfit
  const base = [
    { type: "death" },
    { type: "treasure_big" },
    { type: "extra_life" },
    { type: "king_outfit" }
  ];
  const pool = ["safe","safe","safe","treasure","speed","clue","swap","dance","portal"];
  while (base.length < num) base.push({ type: pool[rand(0, pool.length-1)] });
  // shuffle
  for (let i = base.length-1; i > 0; i--) {
    const j = Math.floor(Math.random()*(i+1));
    [base[i], base[j]] = [base[j], base[i]];
  }
  // place
  const doors = base.map((d, i) => ({
    id: i+1,
    x: rand(80, W-80),
    y: rand(80, H-140),
    type: d.type,
    openedBy: null
  }));
  return doors;
}

function alivePlayers(room) {
  return Array.from(room.players.values()).filter(p => p.alive);
}

function startWave(code) {
  const room = rooms.get(code);
  if (!room) return;
  room.phase = PHASES.ROUND;
  room.wave += 1;
  room.doors = generateDoors(10, 1200, 700);
  for (const p of room.players.values()) {
    if (p.alive) {
      // spawn near bottom center
      p.x = rand(560, 640);
      p.y = rand(600, 660);
    }
  }
  io.to(code).emit("round:start", { wave: room.wave, doors: room.doors });
  broadcastState(code);
}

function endGameIfNeeded(code) {
  const room = rooms.get(code);
  if (!room) return;
  const alive = alivePlayers(room);
  if (alive.length <= 1) {
    room.phase = PHASES.ENDED;
    const winner = alive[0] || null;
    if (winner) {
      winner.coins += 30; // winner bonus
    }
    io.to(code).emit("game:ended", { winner: winner ? { id:winner.id, name:winner.name } : null });
    startShop(code);
    return true;
  }
  return false;
}

function startShop(code) {
  const room = rooms.get(code);
  if (!room) return;
  room.phase = PHASES.SHOP;
  room.shopEndsAt = Date.now() + 20000; // 20s shop
  io.to(code).emit("shop:start", { endsAt: room.shopEndsAt });
  broadcastState(code);
  clearTimeout(room.roundTimerId);
  room.roundTimerId = setTimeout(() => {
    // reset lives/alive for next game, keep coins/skins/speed
    for (const p of room.players.values()) {
      p.alive = true;
      if (p.lives < 1) p.lives = 0;
      // soft reset position
      p.x = rand(560, 640);
      p.y = rand(600, 660);
    }
    room.wave = 0;
    startWave(code);
  }, 20000);
}

function broadcastState(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("room:update", {
    phase: room.phase,
    wave: room.wave,
    players: roomPlayersArray(room),
    doors: room.doors.map(d => ({ id:d.id, x:d.x, y:d.y, openedBy:d.openedBy, revealed: !!d.openedBy }))
  });
}

io.on("connection", (socket) => {
  socket.on("room:join", ({ roomCode, name }) => {
    const code = (roomCode||"").toUpperCase().slice(0,6);
    let playerName = (name||"Player").slice(0,16);
    if (!code) return;
    const room = initRoom(code);
    socket.join(code);
    if (!room.hostId) room.hostId = socket.id;
    // new player
    room.players.set(socket.id, {
      id: socket.id,
      name: playerName,
      x: 600, y: 650,
      alive: true,
      coins: 0,
      lives: 0,
      speed: 1,
      skin: "default"
    });
    socket.data.roomCode = code;
    io.to(code).emit("chat:system", `${playerName} joined.`);
    broadcastState(code);
  });

  socket.on("game:start", () => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    // reset to fresh game
    for (const p of room.players.values()) { p.alive = true; }
    room.wave = 0;
    startWave(code);
  });

  socket.on("player:move", ({ x, y }) => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p || !p.alive) return;
    p.x = Math.max(20, Math.min(1180, x|0));
    p.y = Math.max(20, Math.min(680, y|0));
    io.to(code).emit("player:pos", { id: p.id, x: p.x, y: p.y });
  });

  socket.on("door:open", ({ doorId }) => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room || room.phase !== PHASES.ROUND) return;
    const p = room.players.get(socket.id);
    if (!p || !p.alive) return;

    const door = room.doors.find(d => d.id === doorId);
    if (!door || door.openedBy) return;

    // must be close enough (90px)
    const dx = (p.x - door.x);
    const dy = (p.y - door.y);
    if ((dx*dx + dy*dy) > 90*90) return;

    door.openedBy = p.id;

    // Resolve outcome
    let message = "";
    switch (door.type) {
      case "death":
        if (p.lives > 0) {
          p.lives -= 1;
          message = `${p.name} triggered DEATH but used an extra life!`;
        } else {
          p.alive = false;
          message = `${p.name} opened DEATH. Eliminated!`;
        }
        break;
      case "treasure_big":
        p.coins += 40;
        message = `${p.name} found BIG TREASURE (+40 coins)!`;
        break;
      case "extra_life":
        p.lives += 1;
        message = `${p.name} gained an EXTRA LIFE!`;
        break;
      case "king_outfit":
        p.skin = "king";
        message = `${p.name} got the KING outfit 👑!`;
        break;
      case "treasure":
        p.coins += 15;
        message = `${p.name} found treasure (+15 coins)!`;
        break;
      case "speed":
        p.speed = Math.min(2, p.speed + 0.25);
        message = `${p.name} got SPEED BOOST!`;
        break;
      case "clue":
        message = `${p.name} found a clue… or did they? 🤡 (Clues are unreliable!)`;
        break;
      case "swap": {
        const others = alivePlayers(room).filter(o => o.id !== p.id);
        if (others.length) {
          const t = others[rand(0, others.length-1)];
          const ox = t.x, oy = t.y;
          t.x = p.x; t.y = p.y; p.x = ox; p.y = oy;
          io.to(code).emit("player:pos", { id: t.id, x: t.x, y: t.y });
          io.to(code).emit("player:pos", { id: p.id, x: p.x, y: p.y });
          message = `${p.name} swapped places with ${t.name}!`;
        } else message = `${p.name} tried to swap but no one else alive.`;
        break;
      }
      case "dance":
        message = `${p.name} got cursed to DANCE 💃 (can't open for 5s)!`;
        io.to(socket.id).emit("status:dance", { ms: 5000 });
        break;
      case "portal":
        // safe pass: move near top
        p.x = rand(560, 640);
        p.y = rand(120, 180);
        io.to(code).emit("player:pos", { id: p.id, x: p.x, y: p.y });
        message = `${p.name} used a portal!`;
        break;
      default:
        message = `${p.name} is safe.`;
    }

    io.to(code).emit("door:reveal", { id: door.id, type: door.type, by: p.id });
    io.to(code).emit("chat:system", message);
    broadcastState(code);

    // After all alive players have opened a door, start next wave
    const stillAlive = alivePlayers(room);
    const openedBySet = new Set(room.doors.filter(d => d.openedBy).map(d => d.openedBy));
    const aliveIds = new Set(stillAlive.map(a => a.id));
    let allOpened = true;
    for (const id of aliveIds) {
      if (!openedBySet.has(id)) { allOpened = false; break; }
    }

    // Check end game
    if (endGameIfNeeded(code)) return;

    if (allOpened) {
      // next wave after 1s
      setTimeout(() => startWave(code), 1000);
    }
  });

  // Chat
  socket.on("chat:message", (text) => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p) return;
    const msg = (text||"").toString().slice(0,140);
    if (!msg) return;
    io.to(code).emit("chat:message", { from: p.name, text: msg });
  });

  // Shop
  socket.on("shop:buy", ({ item }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.phase !== PHASES.SHOP) return;
    const p = room.players.get(socket.id);
    if (!p) return;
    const prices = { life: 50, speed: 30, outfit: 20 };
    if (!(item in prices)) return;
    const cost = prices[item];
    if (p.coins < cost) { io.to(socket.id).emit("chat:system", "Not enough coins."); return; }
    p.coins -= cost;
    if (item === "life") p.lives += 1;
    if (item === "speed") p.speed = Math.min(2, p.speed + 0.25);
    if (item === "outfit") p.skin = "king";
    io.to(socket.id).emit("chat:system", `Purchased ${item}!`);
    broadcastState(code);
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p) return;
    room.players.delete(socket.id);
    if (room.hostId === socket.id) {
      room.hostId = room.players.keys().next().value || null;
    }
    io.to(code).emit("chat:system", `${p.name} left.`);
    if (alivePlayers(room).length === 0) rooms.delete(code);
    else broadcastState(code);
  });
});

server.listen(PORT, () => console.log(`Door Survival server on ${PORT}`));
