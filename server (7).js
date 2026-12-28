// Запуск: BOT_TOKEN=токен node server.js   (Node 18+)
const http = require("http"), fs = require("fs"), crypto = require("crypto");
const { BOT_TOKEN: BOT, PORT = 3000 } = process.env;
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync("config.json")); } catch {}
let feed = [], images = {}, scores = {}, inbox = {};
const PASSWORDS = { admin: process.env.ADMIN_PASSWORD || "Elka-7Qm4Tx92", tester: process.env.TESTER_PASSWORD || "Sneg-5Kd8Wp36" };
const waiting = {}, results = {};
const users = new Map(), tries = new Map();
const live = { rocket: new Map(), pickaxe: new Map() };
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

// Live-выигрыши в группу Telegram (нужны BOT_TOKEN и CHAT_ID)
const chat = [], reacted = new Set(), cleanAva = a => ({ a: String((a || {}).a || "🙂").slice(0, 4), f: String((a || {}).f || "").slice(0, 7) });
const queue = [];
let best = null; // крупнейший выигрыш за день
function summary() {
  if (!BOT || !process.env.CHAT_ID) return;
  const top = [...users.values()].sort((x, y) => y.rub - x.rub).slice(0, 3);
  const text = "🌙 Итоги дня\n" + (top.map((u, i) => `${["🥇", "🥈", "🥉"][i]} ${u.name}: ${u.rub} монет`).join("\n") || "Сегодня никто не играл") + (best ? `\n💥 Лучший выигрыш: ${best.name}, ${best.amount} монет` : "");
  tgApi("sendMessage", { chat_id: process.env.CHAT_ID, text }).catch(() => {});
  best = null;
}
let summaryDay = "";
setInterval(() => { // каждый день в 21:00 (пояс задаётся TZ_OFFSET, по умолчанию +5)
  const local = new Date(Date.now() + Number(process.env.TZ_OFFSET || 5) * 36e5), day = local.toISOString().slice(0, 10);
  if (local.getUTCHours() === 21 && summaryDay !== day) { summaryDay = day; summary(); }
}, 60000);
let photo = null; // картинка самого крупного выигрыша в пачке
async function sendLive(text) {
  const chat_id = process.env.CHAT_ID, pic = photo; photo = null;
  const reply_markup = { inline_keyboard: [[{ text: "🎮 Играть", url: "https://t.me/papeuprobot?startapp" }]] };
  if (pic) {
    const form = new FormData();
    form.append("chat_id", chat_id); form.append("caption", text.slice(0, 1024)); form.append("reply_markup", JSON.stringify(reply_markup));
    const [head, data] = pic.img.split(",");
    form.append("photo", new Blob([Buffer.from(data, "base64")], { type: head.slice(5).split(";")[0] }), "win." + head.split("/")[1].split(";")[0]);
    const r = await (await fetch(`https://api.telegram.org/bot${BOT}/sendPhoto`, { method: "POST", body: form })).json();
    if (r.ok) return r;
  }
  return tgApi("sendMessage", { chat_id, text, reply_markup });
}
const tgApi = async (method, body) => (await fetch(`https://api.telegram.org/bot${BOT}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
if (BOT) {
  setInterval(() => { // не чаще раза в 10 секунд, чтобы Telegram не ограничил бота
    if (!process.env.CHAT_ID || !queue.length) return;
    sendLive("🔴 LIVE\n" + queue.splice(0, 15).join("\n")).then(r => { if (!r.ok) console.log("Группа:", r.description); }).catch(() => {});
  }, 10000);
  let offset = 0;
  (async function listen() { // команда /id в группе показывает её номер
    try {
      const r = await tgApi("getUpdates", { offset, timeout: 30 });
      if (!r.ok) console.log("Команда /id:", r.description);
      for (const u of r.result || []) {
        offset = u.update_id + 1;
        const m = u.message;
        if (m && /^\/id(@|\s|$)/.test(m.text || "")) await tgApi("sendMessage", { chat_id: m.chat.id, text: "CHAT_ID: " + m.chat.id });
      }
    } catch {}
    setTimeout(listen, 3000);
  })();
}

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
    if (path === "/config.json") return send(200, { ...cfg, banned: undefined, extraPromos: undefined, giftImages: { ...images, ...cfg.giftImages } });
    if (path === "/feed") return send(200, feed.filter(x => x.pid !== url.searchParams.get("pid")).map(({ pid, ...x }) => x));
    const pid = String(b.pid || "").slice(0, 40), name = String(b.name || "Игрок").slice(0, 20);
    if (req.method !== "POST" || !pid) return send(404, "Не найдено", "text/plain");
    cfg.banned = cfg.banned || {};
    if (path === "/admin") {
      const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",")[0], now = Date.now();
      let t = tries.get(ip); if (!t || now > t.until) t = { n: 0, until: 0 };
      if (t.n >= 3) return send(429, "Попытки закончились. Подождите 15 минут", "text/plain");
      const role = b.action === "login" && b.role === "tester" ? "tester" : "admin";
      if (b.pass !== PASSWORDS[role]) { tries.set(ip, { n: t.n + 1, until: now + 9e5 }); return send(403, "Неверный пароль. Осталось попыток: " + (2 - t.n), "text/plain"); }
      tries.delete(ip);
      if (role === "tester") return send(200, {});
      const id = String(b.user || ""), u = users.get(id);
      if (b.action === "ban" && id) { cfg.banned[id] = true; R.players = R.players.filter(p => p.id !== id); }
      if (b.action === "unban") delete cfg.banned[id];
      if (b.action === "give" && u) { u.coins += Math.floor(Number(b.coins)) || 0; if (b.gift) u.gifts.push(String(b.gift)); }
      if (b.action === "promo") {
        const code = String(b.code).trim().toUpperCase();
        if (!code || !(b.sum > 0)) return send(400, "Введите код и сумму", "text/plain");
        cfg.extraPromos = { ...cfg.extraPromos, [code]: { rub: Math.floor(b.sum) } };
      }
      if (b.action === "save" && b.config) cfg = { ...b.config, banned: cfg.banned, tasks: cfg.tasks };
      if (b.action === "task_add") {
        const sub = b.type === "sub", channel = "@" + String(b.channel || "").replace(/^.*[@\/]/, "").slice(0, 32);
        if (!b.text || !(b.reward > 0) || !["sub", "games", "wins", "turnover"].includes(b.type) || (sub ? channel.length < 5 : !(b.goal > 0))) return send(400, "Заполните все поля", "text/plain");
        cfg.tasks = [...(cfg.tasks || []), { id: "t" + now, text: String(b.text).slice(0, 80), type: b.type, channel, goal: sub ? 1 : Math.floor(b.goal), reward: Math.floor(b.reward) }];
      }
      const everyone = [...users.values()];
      if (b.action === "all_coins") everyone.forEach(x => x.coins += Math.floor(Number(b.coins)) || 0);
      if (b.action === "all_gift" && b.gift) everyone.forEach(x => x.gifts.push(String(b.gift)));
      if (b.action === "say" || b.action === "summary") {
        if (!BOT || !process.env.CHAT_ID) return send(400, "Нужны BOT_TOKEN и CHAT_ID", "text/plain");
        if (b.action === "summary") summary(); else if (b.text) tgApi("sendMessage", { chat_id: process.env.CHAT_ID, text: "📢 " + String(b.text).slice(0, 500) }).catch(() => {});
      }
      if (b.action === "clear_chat") chat.length = 0;
      if (b.action === "clear_feed") feed = [];
      if (b.action === "unban_all") cfg.banned = {};
      if (b.action === "pvp_reset") R = { ...R, round: R.round + 1, phase: "wait", players: [], winner: null, payout: 0 };
      if (b.action === "task_del") cfg.tasks = (cfg.tasks || []).filter(t => t.id !== b.id);
      fs.writeFileSync("config.json", JSON.stringify(cfg, null, 2));
      return send(200, { config: cfg, users: [...users.values()].map(x => ({ id: x.id, name: x.name, rub: x.rub, banned: !!(cfg.banned || {})[x.id] })) });
    }
    if (path === "/me") {
      const u = users.get(pid) || { id: pid, coins: 0, gifts: [] };
      u.title = String(b.title || "").slice(0, 30); u.show = (Array.isArray(b.show) ? b.show : []).slice(0, 6).map(String);
      u.ava = cleanAva(b.ava);
      u.name = name; u.rub = Math.floor(Number(b.rub)) || 0; users.set(pid, u);
      const out = { banned: !!cfg.banned[pid], coins: u.coins, gifts: u.gifts, promos: cfg.extraPromos || {}, tasks: cfg.tasks || [], friends: [...users.values()].filter(x => x.id !== pid && x.show && x.show.length).slice(0, 20).map(x => ({ name: x.name, title: x.title, show: x.show, ava: x.ava })) };
      u.coins = 0; u.gifts = [];
      return send(200, out);
    }
    if (cfg.banned[pid]) return send(403, "Вы заблокированы", "text/plain");
    if (path === "/nick") { // уровень, имя и описание игрока из Telegram
      if (!BOT) return send(404, "Нет BOT_TOKEN", "text/plain");
      tgApi("getChat", { chat_id: Number(b.uid) }).then(r => {
        if (!r.ok) return send(404, "Напишите боту /start", "text/plain");
        const c = r.result, has = t => String(t || "").toLowerCase().includes("@papeuprobot");
        send(200, { level: c.rating ? c.rating.level : 0, nameOk: has(c.first_name + " " + (c.last_name || "")), bioOk: has(c.bio) });
      }).catch(() => send(502, "Telegram не отвечает", "text/plain"));
      return;
    }
    if (path === "/react") {
      const x = feed.find(f => f.id === b.id), key = b.id + pid;
      if (x && ["🔥", "👏", "😱"].includes(b.r) && !reacted.has(key)) { reacted.add(key); x.reacts[b.r] = (x.reacts[b.r] || 0) + 1; }
      return send(200, {});
    }
    if (path === "/chat") {
      if (Number.isInteger(b.i) && b.i >= 0 && b.i < 6) { chat.push({ name, i: b.i, ava: cleanAva(b.ava) }); if (chat.length > 8) chat.shift(); }
      return send(200, chat);
    }
    if (path === "/sub") { // бот должен быть администратором канала
      const t = (cfg.tasks || []).find(x => x.id === b.id && x.type === "sub");
      if (!t || !BOT) return send(404, "Задание недоступно", "text/plain");
      tgApi("getChatMember", { chat_id: t.channel, user_id: Number(b.uid) }).then(r => {
        if (r.ok && ["member", "administrator", "creator"].includes(r.result.status)) return send(200, {});
        send(403, r.ok ? "Вы ещё не подписаны на канал" : "Не получилось проверить. Бот должен быть администратором канала", "text/plain");
      }).catch(() => send(502, "Telegram не отвечает", "text/plain"));
      return;
    }
    if (path === "/battle") {
      const room = String(b.room).slice(0, 30), value = Math.max(0, Math.floor(Number(b.value)) || 0), w = waiting[room], now = Date.now();
      if (b.action === "join") {
        if (w && w.pid !== pid && now - w.ts < 30000) {
          delete waiting[room]; results[w.pid] = { theirs: value, foe: name };
          return send(200, { theirs: w.value, foe: w.name });
        }
        waiting[room] = { pid, name, value, ts: now }; delete results[pid];
        return send(200, { wait: true });
      }
      const r = results[pid];
      if (r) { delete results[pid]; return send(200, r); }
      if (b.action === "leave") { if (w && w.pid === pid) delete waiting[room]; return send(200, {}); }
      return send(200, { wait: true });
    }
    if (path === "/win") {
      if (!best || Number(b.amount) > best.amount) best = { name, amount: Math.floor(Number(b.amount)) || 0 };
      if (/^data:image\/(webp|png|jpeg);base64,/.test(b.img) && (!photo || Number(b.amount) > photo.amount)) photo = { img: b.img, amount: Number(b.amount) };
      if (process.env.CHAT_ID && queue.length < 50) queue.push(`${String(b.icon || "🎉").slice(0, 4)} ${name} выиграл ${Math.floor(Number(b.amount)) || 0} монет · ${String(b.game).slice(0, 20)}`);
      if (scores[pid]) scores[pid].best = Math.max(scores[pid].best, Math.floor(Number(b.amount)) || 0);
      const who = users.get(pid) || {};
      feed = [{ pid, name, id: crypto.randomUUID(), reacts: {}, ava: who.ava, title: who.title, show: who.show, game: String(b.game).slice(0, 20), amount: Math.floor(Number(b.amount)) || 0, ts: Date.now() }, ...feed].slice(0, 30);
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
    if (path === "/top") {
      const week = Math.floor((Date.now() / 864e5 + 3) / 7), old = scores[pid];
      scores[pid] = { name, rub: Math.max(0, Math.floor(Number(b.rub)) || 0), week, best: old && old.week === week ? old.best : 0 };
      return send(200, { players: Object.values(scores).map(p => ({ ...p, best: p.week === week ? p.best : 0 })) });
    }
    if (path === "/gift/send") {
      const to = String(b.to || "");
      if (!scores[to] || to === pid || !/^[a-z]{1,20}$/.test(b.gift)) return send(409, "Друг не найден", "text/plain");
      (inbox[to] = inbox[to] || []).push({ from: name, gift: b.gift });
      return send(200, {});
    }
    if (path === "/gift/inbox") {
      const gifts = inbox[pid] || []; delete inbox[pid];
      return send(200, { gifts });
    }
    if (path === "/live") {
      const game = b.game === "pickaxe" ? "pickaxe" : "rocket", now = Date.now();
      live[game].set(pid, { name, stake: Math.max(0, Math.floor(Number(b.stake)) || 0), ts: now });
      return send(200, [...live[game].values()].filter(p => now - p.ts < 6000));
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
