import express from 'express';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PEOPLE } from './people.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

// ---- tiny .env loader (no extra dependency) ----
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
} catch {}
const env = process.env;
const PORT = Number(env.PORT || 3001);
const USER_PASSWORD = env.USER_PASSWORD || 'login123';
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || 'change-me-admin';
const DRY_RUN = env.WA_DRY_RUN === '1';

// ---- database ----
const db = new DatabaseSync(path.join(__dirname, 'data.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
    photo TEXT, joined_at TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER, is_admin INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS assignments (
    giver_id INTEGER PRIMARY KEY, receiver_id INTEGER NOT NULL UNIQUE,
    opened_at TEXT, wa_status TEXT DEFAULT 'pending', wa_error TEXT,
    CHECK (giver_id <> receiver_id)
  );
  CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT);
`);
// seed / sync people (keeps joined_at, updates name/photo)
const upsert = db.prepare(`INSERT INTO users (name, phone, photo) VALUES (?, ?, ?)
  ON CONFLICT(phone) DO UPDATE SET name = excluded.name, photo = excluded.photo`);
for (const p of PEOPLE) upsert.run(p.name, p.phone, p.photo);

const getState = (k) => db.prepare('SELECT value FROM state WHERE key = ?').get(k)?.value;
const setState = (k, v) => db.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

// ---- helpers ----
const normPhone = (s) => String(s || '').replace(/\D/g, '').slice(-10);
const publicUser = (u) => u && { id: u.id, name: u.name, phone: u.phone, photo: u.photo ? `/photos/${u.photo}` : null };

// Live picking: giver `g` gets a random free receiver (never self), choosing only receivers
// that still let everyone else be matched (avoids the last person being left with only themself).
function pickReceiver(g) {
  const givers = db.prepare('SELECT id FROM users WHERE id NOT IN (SELECT giver_id FROM assignments)').all().map((r) => r.id);
  const free = db.prepare('SELECT id FROM users WHERE id NOT IN (SELECT receiver_id FROM assignments)').all().map((r) => r.id);
  const ok = free.filter((r) => {
    if (r === g) return false;
    const gl = givers.filter((x) => x !== g);
    const fl = free.filter((x) => x !== r);
    return !(gl.length === 1 && fl.length === 1 && gl[0] === fl[0]);
  });
  if (!ok.length) throw new Error('No valid friend left to pick');
  return ok[crypto.randomInt(0, ok.length)];
}

function assign(giverId, { opened, status }) {
  const r = pickReceiver(giverId);
  db.prepare('INSERT INTO assignments (giver_id, receiver_id, opened_at, wa_status) VALUES (?, ?, ?, ?)')
    .run(giverId, r, opened ? new Date().toISOString() : null, status);
  return r;
}

// ---- WhatsApp via OpenWA ----
async function waPost(endpoint, body) {
  const res = await fetch(`${env.OPENWA_URL}/api/sessions/${env.OPENWA_SESSION_ID}/messages/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': env.OPENWA_API_KEY },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`OpenWA ${endpoint} ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function sendWhatsApp(giver, receiver) {
  const chatId = `91${normPhone(giver.phone)}@c.us`;
  const text =
    `🎄🎁 *Christmas Friend 2026* 🎁🎄\n\nHi ${giver.name}! Your Christmas Friend is:\n\n` +
    `🎅 *${receiver.name}*\n📱 ${receiver.phone}\n\nShhh... keep it a secret! Happy gifting ✨`;
  const only = env.WA_ONLY_PHONE && normPhone(env.WA_ONLY_PHONE);
  if (DRY_RUN || (only && only !== normPhone(giver.phone))) { console.log(`[DRY RUN] -> ${chatId}\n${text}\n`); return; }
  await waPost('send-text', { chatId, text });
  if (receiver.photo) {
    try {
      const file = path.join(__dirname, 'photos', receiver.photo);
      await waPost('send-image', {
        chatId, caption: `${receiver.name} 🎁`,
        base64: fs.readFileSync(file).toString('base64'), mimetype: 'image/jpeg', filename: receiver.photo,
      });
    } catch (e) { console.warn('photo send failed (text was sent):', e.message); }
  }
}

const inFlight = new Set();
async function deliver(giverId) {
  if (inFlight.has(giverId)) return;
  inFlight.add(giverId);
  try { await deliverNow(giverId); } finally { inFlight.delete(giverId); }
}
async function deliverNow(giverId) {
  const a = db.prepare('SELECT * FROM assignments WHERE giver_id = ?').get(giverId);
  if (!a) return; // draw was reset while sending
  const giver = db.prepare('SELECT * FROM users WHERE id = ?').get(giverId);
  const receiver = db.prepare('SELECT * FROM users WHERE id = ?').get(a.receiver_id);
  try {
    await sendWhatsApp(giver, receiver);
    db.prepare("UPDATE assignments SET wa_status = 'sent', wa_error = NULL WHERE giver_id = ?").run(giverId);
  } catch (e) {
    console.error('WhatsApp failed for', giver.name, e.message);
    db.prepare("UPDATE assignments SET wa_status = 'failed', wa_error = ? WHERE giver_id = ?").run(e.message, giverId);
  }
}

// ---- app ----
const app = express();
app.use(express.json());
app.use('/photos', express.static(path.join(__dirname, 'photos')));

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const s = token && db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if (!s) return res.status(401).json({ error: 'Please log in again' });
  req.session = s;
  req.user = s.user_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id) : null;
  next();
}
const adminOnly = (req, res, next) => (req.session.is_admin ? next() : res.status(403).json({ error: 'Admin only' }));

app.post('/api/login', (req, res) => {
  const { phone, password } = req.body || {};
  const token = crypto.randomBytes(24).toString('hex');
  if (String(phone).trim().toLowerCase() === 'admin') {
    if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'Wrong admin password' });
    db.prepare('INSERT INTO sessions (token, user_id, is_admin) VALUES (?, NULL, 1)').run(token);
    return res.json({ token, admin: true });
  }
  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(normPhone(phone));
  if (!user || password !== USER_PASSWORD) return res.status(401).json({ error: 'Wrong mobile number or password' });
  db.prepare('INSERT INTO sessions (token, user_id, is_admin) VALUES (?, ?, 0)').run(token, user.id);
  if (!user.joined_at) db.prepare('UPDATE users SET joined_at = ? WHERE id = ?').run(new Date().toISOString(), user.id);
  res.json({ token, admin: false });
});

app.get('/api/state', auth, (req, res) => {
  const started = getState('started') === '1';
  const users = db.prepare('SELECT * FROM users ORDER BY name').all();
  const openedSet = new Set(db.prepare('SELECT giver_id FROM assignments WHERE opened_at IS NOT NULL').all().map((r) => r.giver_id));
  const out = {
    started,
    ended: getState('ended') === '1',
    admin: !!req.session.is_admin,
    total: users.length,
    openedCount: openedSet.size,
    joinedCount: users.filter((u) => u.joined_at).length,
    members: users.map((u) => ({ id: u.id, name: u.name, photo: u.photo ? `/photos/${u.photo}` : null, joined: !!u.joined_at, opened: openedSet.has(u.id) })),
  };
  if (req.user) {
    out.me = publicUser(req.user);
    const a = db.prepare('SELECT * FROM assignments WHERE giver_id = ?').get(req.user.id);
    if (a) {
      out.opened = !!a.opened_at;
      out.waStatus = a.wa_status;
      if (a.opened_at) out.match = publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(a.receiver_id));
    }
  }
  res.json(out);
});

// Open the gift box: picks a friend live if needed, reveals only the caller's own match, sends WhatsApp once.
app.post('/api/open', auth, async (req, res) => {
  if (!req.user) return res.status(400).json({ error: 'Admins have no gift box' });
  if (getState('started') !== '1') return res.status(409).json({ error: 'The gift boxes are not open yet!' });
  let a = db.prepare('SELECT * FROM assignments WHERE giver_id = ?').get(req.user.id);
  try {
    if (!a) {
      assign(req.user.id, { opened: true, status: 'pending' });
      a = db.prepare('SELECT * FROM assignments WHERE giver_id = ?').get(req.user.id);
    } else if (!a.opened_at) {
      db.prepare('UPDATE assignments SET opened_at = ? WHERE giver_id = ?').run(new Date().toISOString(), req.user.id);
    }
  } catch (e) { return res.status(500).json({ error: e.message }); }
  // send (or retry) unless already sent or currently being sent
  if (['pending', 'failed'].includes(a.wa_status) || (a.wa_status === 'sending' && !inFlight.has(req.user.id))) await deliver(req.user.id);
  const fresh = db.prepare('SELECT * FROM assignments WHERE giver_id = ?').get(req.user.id);
  res.json({
    match: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(a.receiver_id)),
    waStatus: fresh.wa_status,
  });
});

app.post('/api/admin/start', auth, adminOnly, (req, res) => {
  if (getState('started') === '1') return res.status(409).json({ error: 'Already started' });
  const joined = db.prepare('SELECT COUNT(*) c FROM users WHERE joined_at IS NOT NULL').get().c;
  if (joined < 2) return res.status(400).json({ error: 'Need at least 2 people who have logged in' });
  setState('started', '1'); // boxes open for everyone; each person picks live when they open theirs
  res.json({ ok: true });
});

// End: everyone who hasn't picked yet is matched with the remaining teammates automatically,
// and their WhatsApp messages go out in the background.
app.post('/api/admin/end', auth, adminOnly, (req, res) => {
  if (getState('started') !== '1') return res.status(409).json({ error: 'Not started yet' });
  if (getState('ended') === '1') return res.status(409).json({ error: 'Already ended' });
  const pending = db.prepare('SELECT id FROM users WHERE id NOT IN (SELECT giver_id FROM assignments)').all().map((r) => r.id);
  for (let i = pending.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [pending[i], pending[j]] = [pending[j], pending[i]]; }
  db.exec('BEGIN');
  try {
    for (const id of pending) assign(id, { opened: false, status: 'sending' });
    setState('ended', '1');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return res.status(500).json({ error: e.message }); }
  (async () => {
    for (const id of pending) {
      try { await deliver(id); } catch (e) { console.error('auto-send error', e.message); }
      await new Promise((r) => setTimeout(r, 1500));
    }
  })();
  res.json({ ok: true, autoAssigned: pending.length });
});

app.post('/api/admin/reset', auth, adminOnly, (req, res) => {
  db.exec('DELETE FROM assignments; DELETE FROM state;');
  if (req.body?.clearJoined) db.exec('UPDATE users SET joined_at = NULL');
  res.json({ ok: true });
});

// ---- serve built React app ----
const dist = path.join(ROOT, 'client', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.listen(PORT, () => console.log(`🎄 Christmas Friend server on http://localhost:${PORT}${DRY_RUN ? '  (WhatsApp DRY RUN)' : ''}`));
