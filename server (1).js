// Запуск: BOT_TOKEN=токен node server.js   (Node 18+)
const http = require("http"), fs = require("fs"), crypto = require("crypto");
const { BOT_TOKEN: BOT, PORT = 3000 } = process.env;
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync("config.json")); } catch {}
let feed = [], images = {};
let refs = { invited: {}, pending: {} }; try { refs = JSON.parse(fs.readFileSync("refs.json")); } catch {}
let R = { round: 1, phase: "wait", players: [], endsAt: 0, winner: null, payout: 0, spinMs: 5000 }, last = null;

async function loadGifts() { // настоящие картинки подарков из Telegram
  const api = async (m) => (await (await fetch(`https://api.telegram.org/bot${BOT}/${m}`)).json()).result;
  const ids = { "🧸":"bear" }; // остальные картинки уже вшиты в игру
  for (const g of (await api("getAvailableGifts")).gifts) {
    const s = g.sticker, id = ids[s.emoji];
    if (!id || images[id] || !s.thumbnail) continue;
    const f = await api("getFile?file_id=" + s.thumbnail.file_id);
    const b = Buffer.from(await (await fetch(`https://api.telegram.org/file/bot${BOT}/${f.file_path}`)).arrayBuffer());
    images[id] = `data:image/${f.file_path.endsWith(".jpg") ? "jpeg" : "webp"};base64,` + b.toString("base64");
  }
  console.log("Картинок подарков:", Object.keys(images).length);
}
if (BOT) loadGifts().catch(() => console.log("Не удалось загрузить подарки, проверьте BOT_TOKEN"));

setInterval(() => { // общий раунд PvP, только живые игроки
  const now = Date.now();
  if (R.phase === "wait" && R.players.length > 1) { R.phase = "count"; R.endsAt = now + 20000; }
  else if (R.phase === "count" && R.players.length < 2) R.phase = "wait";
  else if (R.phase === "count" && now >= R.endsAt) {
    const bank = R.players.reduce((s, p) => s + p.stake, 0);
    let x = crypto.randomInt(bank);
    R.winner = R.players.find(p => (x -= p.stake) < 0).id;
    R.payout = Math.floor(bank * (1 - (cfg.pvpRake ?? 0.05)));
    R.phase = "spin"; R.endsAt = now + R.spinMs;
  } else if (R.phase === "spin" && now >= R.endsAt) { R.phase = "result"; R.endsAt = now + 5000; }
  else if (R.phase === "result" && now >= R.endsAt) {
    last = { round: R.round, winner: R.winner, payout: R.payout };
    R = { ...R, round: R.round + 1, phase: "wait", players: [], winner: null, payout: 0 };
  }
}, 500);

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x"), path = url.pathname;
  const send = (code, data, type = "application/json") => {
    res.writeHead(code, { "Content-Type": type + "; charset=utf-8", "Cache-Control": "no-store" });
    res.end(type === "application/json" ? JSON.stringify(data) : data);
  };
  let raw = "";
  req.on("data", c => { raw += c; if (raw.length > 2e6) req.destroy(); });
  req.on("end", () => {
    let b = {}; try { b = JSON.parse(raw || "{}") || {}; } catch { return send(400, "Неверный JSON", "text/plain"); }
    if (path === "/" || path === "/index.html") return send(200, fs.readFileSync("index.html"), "text/html");
    if (path === "/config.json") return send(200, { ...cfg, giftImages: { ...images, ...cfg.giftImages } });
    if (path === "/feed") return send(200, feed.filter(x => x.pid !== url.searchParams.get("pid")).map(({ pid, ...x }) => x));
    const pid = String(b.pid || "").slice(0, 40), name = String(b.name || "Игрок").slice(0, 20);
    if (req.method !== "POST" || !pid) return send(404, "Не найдено", "text/plain");
    if (path === "/win") {
      feed = [{ pid, name, game: String(b.game).slice(0, 20), amount: Math.floor(Number(b.amount)) || 0, ts: Date.now() }, ...feed].slice(0, 30);
      return send(200, {});
    }
    if (path === "/ref") {
      const from = String(b.ref || "");
      if (/^ACC-[A-Z0-9]{1,32}$/.test(from) && from !== pid && !refs.invited[pid]) {
        refs.invited[pid] = from; refs.pending[from] = (refs.pending[from] || 0) + 1;
      }
      const friends = refs.pending[pid] || 0; delete refs.pending[pid];
      fs.writeFileSync("refs.json", JSON.stringify(refs));
      return send(200, { friends });
    }
    const open = R.phase === "wait" || R.phase === "count", i = R.players.findIndex(p => p.id === pid);
    if (path === "/pvp/join") {
      const stake = Math.floor(Number(b.stake));
      if (!open || i >= 0 || !(stake > 0 && stake <= 1e6)) return send(409, "Ставка сейчас не принимается", "text/plain");
      R.players.push({ id: pid, name, stake });
    } else if (path === "/pvp/cancel") {
      if (!open || i < 0) return send(409, "Отменить уже нельзя", "text/plain");
      R.players.splice(i, 1);
    } else if (path !== "/pvp/state") return send(404, "Не найдено", "text/plain");
    send(200, { ...R, me: pid, lastResult: last, serverTime: Date.now() });
  });
}).listen(PORT, () => console.log("Игра: http://localhost:" + PORT));
