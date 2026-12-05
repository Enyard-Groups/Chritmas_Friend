import React, { useCallback, useEffect, useMemo, useState } from 'react';

const api = async (path, opts = {}) => {
  const token = localStorage.getItem('xmas_token');
  const res = await fetch(path, {
    method: opts.body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status, data });
  return data;
};

function Snow() {
  const flakes = useMemo(
    () => Array.from({ length: 60 }, (_, i) => ({
      left: Math.random() * 100, size: 4 + Math.random() * 8,
      dur: 8 + Math.random() * 12, delay: -Math.random() * 20, drift: Math.random() * 60 - 30,
    })), []);
  return (
    <div className="snow" aria-hidden>
      {flakes.map((f, i) => (
        <i key={i} style={{ left: `${f.left}%`, width: f.size, height: f.size, animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s`, '--drift': `${f.drift}px` }} />
      ))}
    </div>
  );
}

function Avatar({ person, size = 64 }) {
  const initials = person.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  return person.photo
    ? <img className="avatar" style={{ width: size, height: size }} src={person.photo} alt={person.name} />
    : <div className="avatar fallback" style={{ width: size, height: size, fontSize: size * 0.36 }}>{initials}</div>;
}

function Login({ onLogin }) {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const { token } = await api('/api/login', { body: { phone, password } });
      localStorage.setItem('xmas_token', token); onLogin();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };
  return (
    <form className="card login" onSubmit={submit}>
      <div className="tree">🎄</div>
      <h1>Christmas Friend</h1>
      <p className="sub">Log in to join the gift exchange</p>
      <input inputMode="numeric" placeholder="Mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />
      <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {err && <div className="error">{err}</div>}
      <button className="btn" disabled={busy || !phone || !password}>{busy ? 'Logging in…' : 'Join the party 🎅'}</button>
    </form>
  );
}

function Lobby({ s }) {
  return (
    <div className="card wide">
      <h2>Waiting for everyone… ⏳</h2>
      <p className="sub">{s.joinedCount} of {s.total} teammates have joined. The gift boxes open when the host starts the draw.</p>
      <div className="grid">
        {s.members.map((m) => (
          <div key={m.id} className={`member ${m.joined ? 'on' : 'off'}`}>
            <Avatar person={m} size={56} />
            <span>{m.name}</span>
            <small>{m.joined ? '✅ joined' : 'not yet'}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

function Confetti() {
  const bits = useMemo(() => Array.from({ length: 70 }, () => ({
    left: Math.random() * 100, delay: Math.random() * 1.2, dur: 2.5 + Math.random() * 2,
    color: ['#e63946', '#2a9d5c', '#ffd166', '#fff', '#f4a6b7'][Math.floor(Math.random() * 5)], rot: Math.random() * 360,
  })), []);
  return <div className="confetti" aria-hidden>{bits.map((b, i) => (
    <i key={i} style={{ left: `${b.left}%`, background: b.color, animationDelay: `${b.delay}s`, animationDuration: `${b.dur}s`, transform: `rotate(${b.rot}deg)` }} />
  ))}</div>;
}

function GiftBox({ s, refresh }) {
  const [opening, setOpening] = useState(false);
  const [err, setErr] = useState('');
  const [wa, setWa] = useState(s.waStatus);
  const [match, setMatch] = useState(s.match || null);
  const [shake, setShake] = useState(false);

  const open = async () => {
    if (opening) return;
    setErr(''); setOpening(true);
    try {
      const [res] = await Promise.all([api('/api/open', { body: {} }), new Promise((r) => setTimeout(r, 1800))]);
      setMatch(res.match); setWa(res.waStatus); refresh();
    } catch (e) { setErr(e.message); setOpening(false); }
  };
  const retry = async () => { try { const r = await api('/api/open', { body: {} }); setWa(r.waStatus); } catch (e) { setErr(e.message); } };

  if (match) {
    return (
      <div className="card reveal">
        <Confetti />
        <p className="sub">🎁 Your Christmas Friend is…</p>
        <Avatar person={match} size={170} />
        <h2 className="matchname">{match.name}</h2>
        <a className="phone" href={`tel:+91${match.phone}`}>📱 {match.phone}</a>
        <div className={`wa ${wa}`}>
          {wa === 'sent' && '✅ Details also sent to your WhatsApp'}
          {wa === 'failed' && <>⚠️ Couldn't send the WhatsApp message. <button className="link" onClick={retry}>Try again</button></>}
          {(wa === 'pending' || wa === 'sending') && 'Sending to WhatsApp…'}
        </div>
        <p className="secret">🤫 Keep it a secret until the gift exchange!</p>
      </div>
    );
  }
  return (
    <div className="card boxcard">
      <h2>{opening ? 'Unwrapping…' : 'Your gift is ready!'}</h2>
      <p className="sub">Tap the box to find out who your Christmas Friend is</p>
      <button className={`gift ${opening ? 'opening' : ''} ${shake ? 'shake' : ''}`} onClick={open} onMouseEnter={() => setShake(true)} onAnimationEnd={() => setShake(false)} aria-label="Open gift box">
        <div className="lid" /><div className="bow">🎀</div><div className="base" />
        <div className="ribbon-v" />
      </button>
      {err && <div className="error">{err}</div>}
    </div>
  );
}

function Admin({ s, refresh }) {
  const [msg, setMsg] = useState('');
  const start = async () => {
    setMsg('');
    try {
      if (s.joinedCount < s.total && !confirm(`${s.joinedCount} of ${s.total} have joined. Open the gift boxes now? People can still join and open until you press End.`)) return;
      await api('/api/admin/start', { body: {} }); refresh();
    } catch (e) { setMsg(e.message); }
  };
  const end = async () => {
    setMsg('');
    const left = s.total - s.openedCount;
    if (!confirm(`End the draw? The ${left} ${left === 1 ? 'person' : 'people'} who haven't opened a box will be matched automatically and get their friend on WhatsApp.`)) return;
    try { await api('/api/admin/end', { body: {} }); refresh(); } catch (e) { setMsg(e.message); }
  };
  const reset = async () => {
    if (!confirm('Reset the draw? All matches are deleted.')) return;
    const clearJoined = confirm('Also make everyone log in again (clear "joined")?\nOK = yes, Cancel = keep joined list');
    await api('/api/admin/reset', { body: { clearJoined } }); refresh();
  };
  return (
    <div className="card wide">
      <h2>🎅 Host panel</h2>
      <p className="sub">
        {s.ended ? `Draw finished. Everyone has a friend (${s.openedCount} of ${s.total} opened their box themselves).`
          : s.started ? `Gift boxes are open: ${s.openedCount} of ${s.total} have opened theirs. Press End to auto-match the rest.`
          : `${s.joinedCount} of ${s.total} have joined.`}
      </p>
      <div className="grid">
        {s.members.map((m) => (
          <div key={m.id} className={`member ${m.opened || (!s.started && m.joined) ? 'on' : 'off'}`}>
            <Avatar person={m} size={56} /><span>{m.name}</span>
            <small>{s.started ? (m.opened ? '🎁 opened' : m.joined ? '⏳ not opened' : 'not joined') : (m.joined ? '✅ joined' : 'not yet')}</small>
          </div>
        ))}
      </div>
      {msg && <div className="error">{msg}</div>}
      <div className="row">
        {!s.started && <button className="btn" onClick={start} disabled={s.joinedCount < 2}>🎁 Start</button>}
        {s.started && !s.ended && <button className="btn" onClick={end}>🏁 End &amp; auto-match the rest</button>}
        <button className="btn ghost" onClick={reset}>Reset</button>
      </div>
      <p className="secret">As host you can't see who got whom — it stays a surprise.</p>
    </div>
  );
}

export default function App() {
  const [s, setS] = useState(null);
  const [authed, setAuthed] = useState(!!localStorage.getItem('xmas_token'));

  const refresh = useCallback(async () => {
    try { setS(await api('/api/state')); }
    catch (e) { if (e.status === 401) { localStorage.removeItem('xmas_token'); setAuthed(false); setS(null); } }
  }, []);

  useEffect(() => {
    if (!authed) return;
    refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [authed, refresh]);

  const logout = () => { localStorage.removeItem('xmas_token'); setAuthed(false); setS(null); };

  let body;
  if (!authed) body = <Login onLogin={() => setAuthed(true)} />;
  else if (!s) body = <div className="card">Loading…</div>;
  else if (s.admin) body = <Admin s={s} refresh={refresh} />;
  else if (!s.started) body = <Lobby s={s} />;
  else body = <GiftBox key={s.opened ? 'o' : 'c'} s={s} refresh={refresh} />;

  return (
    <>
      <Snow />
      <header>
        <span className="brand">🎄 Christmas Friend</span>
        {authed && s && <span className="who">{s.me ? `Hi, ${s.me.name}!` : 'Host'} <button className="link" onClick={logout}>Log out</button></span>}
      </header>
      <main>{body}</main>
      <footer>Made with ❄️ for the team</footer>
    </>
  );
}
