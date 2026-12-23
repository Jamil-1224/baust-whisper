import "dotenv/config";
import http from "http";
import crypto from "crypto";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { Server, Socket } from "socket.io";
import Redis from "ioredis";
import { z } from "zod";

const PORT = Number(process.env.PORT || 4000);
const ORIGIN = process.env.FRONTEND_ORIGIN || "http://localhost:3000";
const SECRET = process.env.SESSION_SECRET || "";
const SESSION_TTL = Number(process.env.SESSION_TTL_SECONDS || 43200);
const REPORT_TTL = Number(process.env.REPORT_TTL_SECONDS || 2592000);
const MAX_MESSAGE = Number(process.env.MAX_MESSAGE_LENGTH || 1000);
const RATE_LIMIT = Number(process.env.MESSAGE_RATE_LIMIT || 5);
const RATE_WINDOW = Number(process.env.MESSAGE_RATE_WINDOW_SECONDS || 10);
const PRESENCE_TTL_MS = 60_000;
const PRESENCE_REFRESH_MS = 20_000;
const RULES_VERSION = process.env.COMMUNITY_RULES_VERSION || "2026-12-23";
const MINIMUM_AGE = Number(process.env.MINIMUM_AGE || 18);
const QUEUE_RATE_LIMIT = Number(process.env.QUEUE_RATE_LIMIT || 8);
const QUEUE_RATE_WINDOW = Number(process.env.QUEUE_RATE_WINDOW_SECONDS || 60);
const REPORT_RATE_LIMIT = Number(process.env.REPORT_RATE_LIMIT || 5);
const REPORT_RATE_WINDOW = Number(process.env.REPORT_RATE_WINDOW_SECONDS || 600);
const RECENT_MATCH_TTL = Number(process.env.RECENT_MATCH_TTL_SECONDS || 300);

if (SECRET.length < 32) {
  throw new Error("SESSION_SECRET must be at least 32 characters. Set it in .env.");
}

const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  maxRetriesPerRequest: 2,
  enableReadyCheck: true
});
redis.on("error", (error) => console.error("Redis error:", error.message));

const app = express();
app.set("trust proxy", 1);
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      "default-src": ["'self'"],
      "frame-ancestors": ["'none'"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"]
    }
  }
}));
const allowedOrigins = ORIGIN.split(",").map((value) => value.trim()).filter(Boolean);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) callback(null, true);
    else callback(new Error("Origin is not allowed."));
  },
  methods: ["GET", "POST"],
  credentials: false
}));
app.use(express.json({ limit: "20kb" }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins, methods: ["GET", "POST"] },
  maxHttpBufferSize: 16 * 1024,
  pingInterval: 25000,
  pingTimeout: 20000
});

const names = ["Quiet Panda", "Midnight Owl", "Curious Fox", "Blue Penguin", "Silent Moon", "Gentle Koala", "Amber Cat", "Cloud Rabbit"];
const messageSchema = z.object({ text: z.string().trim().min(1).max(MAX_MESSAGE) });
const reportSchema = z.object({
  category: z.enum(["sexual_content", "harassment", "personal_data", "spam_scam", "impersonation", "threat", "other"]),
  reason: z.string().trim().max(300).optional()
});
const sessionSchema = z.object({
  minimumAgeConfirmed: z.boolean(),
  rulesAccepted: z.boolean(),
  rulesVersion: z.string().min(1).max(100)
});

function sign(value: string) {
  return crypto.createHmac("sha256", SECRET).update(value).digest("hex");
}
function makeToken(sid: string, exp: number) {
  const payload = `${sid}.${exp}`;
  return `${payload}.${sign(payload)}`;
}
function verifyToken(token: string): { sid: string } | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [sid, expText, signature] = parts;
  const exp = Number(expText);
  if (!sid || !Number.isFinite(exp) || exp < Date.now()) return null;
  const payload = `${sid}.${expText}`;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { sid };
}
function hash(value: string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function randomName() {
  return names[crypto.randomInt(0, names.length)];
}
function sessionKey(sid: string) { return `session:${sid}`; }
function roomKey(roomId: string) { return `room:${roomId}`; }

app.get("/health", async (_req, res) => {
  try {
    await redis.ping();
    res.json({ ok: true, service: "baust-whisper-api", redis: "connected" });
  } catch {
    res.status(503).json({ ok: false, redis: "unavailable" });
  }
});

app.get("/stats", async (_req, res) => {
  try {
    await redis.zremrangebyscore("online_sessions", "-inf", Date.now() - PRESENCE_TTL_MS);
    const [online, waiting] = await Promise.all([
      redis.zcard("online_sessions"),
      redis.zcard("waiting_queue")
    ]);
    res.setHeader("Cache-Control", "no-store");
    res.json({ online, waiting });
  } catch (error) {
    console.error("Stats request failed:", error);
    res.status(503).json({ error: "Stats are temporarily unavailable." });
  }
});

app.post("/api/session", async (req, res) => {
  try {
    const acceptance = sessionSchema.safeParse(req.body);
    if (!acceptance.success || !acceptance.data.minimumAgeConfirmed ||
        !acceptance.data.rulesAccepted || acceptance.data.rulesVersion !== RULES_VERSION) {
      return res.status(400).json({ error: "The minimum-age and community-rules confirmations are required." });
    }
    if (MINIMUM_AGE > 18) {
      // The default remains 18+. Values above 18 require an explicit owner policy decision.
    }
    // Basic per-IP protection against automated session creation. Only a hash of
    // the IP is used in the Redis key; the raw address is not stored.
    const ipKey = `rate:session:${hash(String(req.ip || "unknown"))}`;
    const attempts = await redis.incr(ipKey);
    if (attempts === 1) await redis.expire(ipKey, 900);
    if (attempts > 20) {
      res.setHeader("Retry-After", "900");
      return res.status(429).json({ error: "Too many session requests. Please try again later." });
    }
    const sid = crypto.randomUUID();
    const exp = Date.now() + SESSION_TTL * 1000;
    const token = makeToken(sid, exp);
    await redis.hset(sessionKey(sid), {
      status: "idle",
      nickname: randomName(),
      createdAt: String(Date.now()),
      rulesAccepted: "1",
      rulesVersion: RULES_VERSION,
      minimumAge: String(MINIMUM_AGE)
    });
    await redis.expire(sessionKey(sid), SESSION_TTL);
    res.setHeader("Cache-Control", "no-store");
    return res.json({ token, expiresAt: exp });
  } catch (error) {
    console.error("Session creation failed:", error);
    return res.status(503).json({ error: "Chat service is temporarily unavailable. Please try again." });
  }
});

const connected = new Map<string, string>();
const presenceRefresh = setInterval(() => {
  const sessions = [...connected.keys()];
  if (!sessions.length) return;
  const now = Date.now();
  const args: Array<string | number> = [];
  for (const sid of sessions) args.push(now, sid);
  redis.zadd("online_sessions", ...args).catch((error) => {
    console.error("Online presence refresh failed:", error.message);
  });
}, PRESENCE_REFRESH_MS);

server.on("close", () => clearInterval(presenceRefresh));

type SessionSocket = Socket & { data: { sid: string; nickname: string; roomId?: string } };

io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    const parsed = typeof token === "string" ? verifyToken(token) : null;
    if (!parsed) return next(new Error("Invalid or expired anonymous session."));
    const data = await redis.hgetall(sessionKey(parsed.sid));
    if (!data.status) return next(new Error("Session expired. Refresh the page."));
    socket.data.sid = parsed.sid;
    socket.data.nickname = data.nickname || randomName();
    if (data.rulesAccepted !== "1" || data.rulesVersion !== RULES_VERSION) {
      return next(new Error("Safety confirmations are required."));
    }
    next();
  } catch {
    next(new Error("Could not verify session."));
  }
});

const pairScript = `
local candidates = redis.call('ZRANGE', KEYS[1], 0, 20)
 local waitingCount = redis.call('ZCARD', KEYS[1])
 local onlineCount = redis.call('ZCARD', KEYS[3])
 local allowRecentPairInLowPopulation = waitingCount <= 2 and onlineCount <= 2
for _, candidate in ipairs(candidates) do
  if candidate ~= ARGV[1] then
    local candidateKey = 'session:' .. candidate
    local candidateStatus = redis.call('HGET', candidateKey, 'status')
    local candidateSocket = redis.call('HGET', candidateKey, 'socketId')
    local blockedByCurrent = redis.call('SISMEMBER', 'blocked:' .. ARGV[1], candidate)
    local blockedByCandidate = redis.call('SISMEMBER', 'blocked:' .. candidate, ARGV[1])
    local recentWithCurrent = redis.call('SISMEMBER', 'recent:' .. ARGV[1], candidate)
    local recentWithCandidate = redis.call('SISMEMBER', 'recent:' .. candidate, ARGV[1])
    if candidateStatus ~= 'waiting' or not candidateSocket then
      redis.call('ZREM', KEYS[1], candidate)
    elseif blockedByCurrent == 0 and blockedByCandidate == 0 and
      (allowRecentPairInLowPopulation or (recentWithCurrent == 0 and recentWithCandidate == 0)) then
      redis.call('ZREM', KEYS[1], ARGV[1], candidate)
      redis.call('HSET', KEYS[2], 'status', 'connected', 'roomId', ARGV[2])
      redis.call('HSET', candidateKey, 'status', 'connected', 'roomId', ARGV[2])
      redis.call('HSET', ARGV[3], 'a', ARGV[1], 'b', candidate)
      redis.call('EXPIRE', ARGV[3], 7200)
      return {candidate, candidateSocket}
    end
  end
end
redis.call('ZADD', KEYS[1], ARGV[4], ARGV[1])
redis.call('HSET', KEYS[2], 'status', 'waiting')
return nil
`;

async function removeFromQueue(sid: string) {
  await redis.zrem("waiting_queue", sid);
}
async function closeRoom(roomId: string, leavingSid?: string, reason = "This conversation has ended.") {
  const key = roomKey(roomId);
  const members = await redis.hgetall(key);
  await redis.del(key);
  const sids = [members.a, members.b].filter(Boolean);
  if (members.a && members.b) {
    await redis.sadd(`recent:${members.a}`, members.b);
    await redis.sadd(`recent:${members.b}`, members.a);
    await redis.expire(`recent:${members.a}`, RECENT_MATCH_TTL);
    await redis.expire(`recent:${members.b}`, RECENT_MATCH_TTL);
  }
  for (const sid of sids) {
    await redis.hset(sessionKey(sid), { status: "idle" });
    await redis.hdel(sessionKey(sid), "roomId");
    const socketId = connected.get(sid);
    if (socketId) {
      const peer = io.sockets.sockets.get(socketId) as SessionSocket | undefined;
      if (peer) {
        if (sid !== leavingSid) peer.emit("chat:ended", { reason, partnerLeft: true });
        peer.leave(roomId);
        peer.data.roomId = undefined;
      } else if (sid !== leavingSid) {
        io.to(socketId).emit("chat:ended", { reason, partnerLeft: true });
      }
    }
  }
}
async function findMatch(socket: SessionSocket) {
  const sid = socket.data.sid;
  await removeFromQueue(sid);
  const oldRoom = socket.data.roomId;
  if (oldRoom) {
    await closeRoom(oldRoom, sid, "The other visitor left the conversation.");
    socket.data.roomId = undefined;
  }
  const roomId = crypto.randomUUID();
  const result = await redis.eval(
    pairScript,
    3,
    "waiting_queue",
    sessionKey(sid),
    "online_sessions",
    sid,
    roomId,
    roomKey(roomId),
    String(Date.now())
  );
  if (Array.isArray(result) && result.length === 2) {
    const partnerSid = String(result[0]);
    const partnerSocketId = String(result[1]);
    const partnerSocket = io.sockets.sockets.get(partnerSocketId) as SessionSocket | undefined;
    if (!partnerSocket || !partnerSocket.connected) {
      await redis.zrem("waiting_queue", partnerSid);
      await redis.hset(sessionKey(partnerSid), "status", "idle");
      await redis.del(roomKey(roomId));
      socket.emit("match:searching");
      await findMatch(socket);
      return;
    }
    socket.data.roomId = roomId;
    partnerSocket.data.roomId = roomId;
    await socket.join(roomId);
    await partnerSocket.join(roomId);
    socket.emit("match:found", { roomId, nickname: socket.data.nickname, partnerNickname: partnerSocket.data.nickname });
    partnerSocket.emit("match:found", { roomId, nickname: partnerSocket.data.nickname, partnerNickname: socket.data.nickname });
  } else {
    socket.emit("match:searching");
  }
}

io.on("connection", async (rawSocket) => {
  const socket = rawSocket as SessionSocket;
  const sid = socket.data.sid;
  connected.set(sid, socket.id);
  await redis.hset(sessionKey(sid), { socketId: socket.id, status: "idle" });
  await redis.zadd("online_sessions", Date.now(), sid);
  socket.emit("session:ready", { nickname: socket.data.nickname });

  socket.on("match:find", async () => {
    try {
      const queueKey = `rate:queue:${sid}`;
      const count = await redis.incr(queueKey);
      if (count === 1) await redis.expire(queueKey, QUEUE_RATE_WINDOW);
      if (count > QUEUE_RATE_LIMIT) return socket.emit("match:error", { message: "Please wait before joining the queue again." });
      await findMatch(socket);
    }
    catch (error) { console.error(error); socket.emit("match:error", { message: "Matching is temporarily unavailable. Please try again." }); }
  });

  socket.on("match:next", async () => {
    try {
      const roomId = socket.data.roomId;
      if (roomId) await closeRoom(roomId, sid, "The other visitor moved on.");
      socket.data.roomId = undefined;
      await findMatch(socket);
    }
    catch (error) { socket.emit("match:error", { message: "Could not find another visitor. Please try again." }); }
  });

  socket.on("match:cancel", async () => {
    await removeFromQueue(sid);
    await redis.hset(sessionKey(sid), "status", "idle");
    socket.emit("match:cancelled");
  });

  socket.on("chat:send", async (payload, ack) => {
    try {
      const parsed = messageSchema.safeParse(payload);
      if (!parsed.success) return socket.emit("chat:error", { message: "Message is empty or too long." });
      const roomId = socket.data.roomId;
      if (!roomId || !(await redis.exists(roomKey(roomId)))) return socket.emit("chat:error", { message: "This chat has ended." });
      const rateKey = `rate:msg:${sid}`;
      const count = await redis.incr(rateKey);
      if (count === 1) await redis.expire(rateKey, RATE_WINDOW);
      if (count > RATE_LIMIT) return socket.emit("chat:error", { message: "You are sending messages too quickly. Please slow down." });
      const text = parsed.data.text;
      const suspicious = /https?:\/\/|www\.|\b(?:\+?\d[\d\s-]{7,}\d)\b|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|otp|one[- ]time password|bank account|card number/i.test(text);
      if (suspicious) {
        socket.emit("chat:error", { message: "Warning: links and personal or financial information can put you at risk. Avoid sharing them." });
      }
      const messageHash = hash(parsed.data.text.toLowerCase());
      const repeatedKey = `repeat:msg:${sid}`;
      if (await redis.get(repeatedKey) === messageHash) {
        return socket.emit("chat:error", { message: "Repeated messages may be spam. Please wait or change the message." });
      }
      await redis.set(repeatedKey, messageHash, "EX", 30);
      const message = { id: crypto.randomUUID(), text: parsed.data.text, nickname: socket.data.nickname, createdAt: new Date().toISOString() };
      socket.emit("chat:sent", message);
      socket.to(roomId).emit("chat:message", message);
      if (typeof ack === "function") ack({ ok: true });
    } catch {
      socket.emit("chat:error", { message: "Message could not be sent." });
    }
  });

  socket.on("chat:typing", async (payload) => {
    const roomId = socket.data.roomId;
    if (!roomId || !(await redis.exists(roomKey(roomId)))) return;
    socket.to(roomId).emit("chat:typing", { typing: Boolean(payload?.typing) });
  });

  socket.on("chat:end", async () => {
    const roomId = socket.data.roomId;
    if (roomId) {
      await closeRoom(roomId, sid, "The other visitor ended the conversation.");
      socket.leave(roomId);
      socket.data.roomId = undefined;
    }
    await removeFromQueue(sid);
    await redis.hset(sessionKey(sid), "status", "idle");
    socket.emit("chat:ended", { reason: "Conversation ended." });
  });

  socket.on("chat:block", async (ack) => {
    try {
      const roomId = socket.data.roomId;
      if (!roomId) {
        if (typeof ack === "function") ack({ ok: false, message: "There is no active conversation to block." });
        return;
      }
      const room = await redis.hgetall(roomKey(roomId));
      const partnerSid = room.a === sid ? room.b : room.a;
      if (!partnerSid) {
        if (typeof ack === "function") ack({ ok: false, message: "Conversation already ended." });
        return;
      }
      const ttl = SESSION_TTL;
      await redis.sadd(`blocked:${sid}`, partnerSid);
      await redis.expire(`blocked:${sid}`, ttl);
      await redis.sadd(`blocked:${partnerSid}`, sid);
      await redis.expire(`blocked:${partnerSid}`, ttl);
      await closeRoom(roomId, sid, "The other visitor ended this conversation.");
      socket.data.roomId = undefined;
      if (typeof ack === "function") ack({ ok: true, message: "Visitor blocked for this session." });
      socket.emit("chat:ended", { reason: "Conversation ended. This visitor will not be matched with you again during this session." });
    } catch {
      if (typeof ack === "function") ack({ ok: false, message: "Could not block this visitor." });
    }
  });

  socket.on("report:create", async (payload, ack) => {
    const parsed = reportSchema.safeParse(payload);
    if (!parsed.success) return typeof ack === "function" && ack({ ok: false, message: "Please select a report category." });
    const reportKey = `rate:report:${sid}`;
    const reportCount = await redis.incr(reportKey);
    if (reportCount === 1) await redis.expire(reportKey, REPORT_RATE_WINDOW);
    if (reportCount > REPORT_RATE_LIMIT) {
      if (typeof ack === "function") ack({ ok: false, message: "Too many reports submitted. Please wait before reporting again." });
      return;
    }
    const roomId = socket.data.roomId;
    const room = roomId ? await redis.hgetall(roomKey(roomId)) : {};
    const targetSid = room.a === sid ? room.b : room.a;
    const report = {
      id: crypto.randomUUID(),
      reporter: hash(sid),
      target: targetSid ? hash(targetSid) : "unknown",
      category: parsed.data.category,
      reason: parsed.data.reason || "",
      roomIdHash: roomId ? hash(roomId) : "none",
      createdAt: new Date().toISOString()
    };
    await redis.set(`report:${report.id}`, JSON.stringify(report), "EX", REPORT_TTL);
    await redis.lpush("reports:index", report.id);
    await redis.expire("reports:index", REPORT_TTL);
    if (typeof ack === "function") ack({ ok: true });
  });

  socket.on("disconnect", async () => {
    if (connected.get(sid) !== socket.id) return;
    connected.delete(sid);
    await redis.zrem("online_sessions", sid);
    await removeFromQueue(sid);
    const roomId = socket.data.roomId;
    if (roomId) await closeRoom(roomId, sid, "The other visitor disconnected.");
    const currentSocket = await redis.hget(sessionKey(sid), "socketId");
    if (currentSocket === socket.id) await redis.hset(sessionKey(sid), "status", "idle");
  });
});

server.listen(PORT, () => console.log(`BAUST Whisper backend listening on ${PORT}`));
