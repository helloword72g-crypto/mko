// ============================================================
//  BIGWIN PLAYER v4.0 — API-connected version
//  Backend: Flask + PostgreSQL on Railway
//  Green/Red = 1.95x | Violet = 4.5x | Numbers = 9x
// ============================================================

// ─── API HELPER ──────────────────────────────────────────────
async function api(path, data = null) {
  const opts = {
    method: data ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
  };
  if (data) opts.body = JSON.stringify(data);
  const res = await fetch(path, opts);
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || 'Request failed');
  return json;
}

// ─── STATE ───────────────────────────────────────────────────
let S = {
  me: null,
  settings: {
    upi: 'bigwin@upi',
    notice: 'Welcome to BigWin!',
    min_recharge: 100,
    min_withdraw: 200,
    color_mult: 1.95,
    num_mult: 9,
    violet_mult: 4.5,
    game_active: 'true',
    maintenance: 'false',
  },
};

let currentMode = 1;
let timerSec = 60, totalSec = 60, periodSeq = 1, betLocked = false, timerHandle;
let activeBet = {}, betAmount = 0;
let localHistory = { 1: [], 3: [], 5: [] };

// ─── VIP CONFIG ──────────────────────────────────────────────
const VIP_LEVELS = [
  { level: 0, name: 'Bronze',   minBets: 0,    color: '#cd7f32', icon: '🥉' },
  { level: 1, name: 'Silver',   minBets: 20,   color: '#9e9e9e', icon: '🥈' },
  { level: 2, name: 'Gold',     minBets: 100,  color: '#f59e0b', icon: '🥇' },
  { level: 3, name: 'Platinum', minBets: 500,  color: '#7c3aed', icon: '💎' },
];

function getVipLevel(user) {
  const bets = user.total_bets || 0;
  let vip = VIP_LEVELS[0];
  for (const v of VIP_LEVELS) { if (bets >= v.minBets) vip = v; }
  return vip;
}

const $ = id => document.getElementById(id);
const setText = (id, v) => { const e = $(id); if (e) e.textContent = v; };

// ─── SOUND ENGINE ─────────────────────────────────────────────
let audioCtx = null;
let soundEnabled = false;
function getAudioCtx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}
function playTone(freq, duration, type = 'sine', vol = 0.3) {
  if (!soundEnabled) return;
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(vol, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.start(); osc.stop(ctx.currentTime + duration);
  } catch(e) {}
}
const Sounds = {
  tick:  () => playTone(800, 0.05, 'square', 0.08),
  bet:   () => { playTone(440, 0.1, 'sine', 0.2); setTimeout(() => playTone(660, 0.15, 'sine', 0.15), 80); },
  win:   () => { [523,659,784,1047].forEach((f, i) => setTimeout(() => playTone(f, 0.25, 'sine', 0.25), i * 100)); },
  lose:  () => { playTone(200, 0.3, 'sawtooth', 0.15); setTimeout(() => playTone(150, 0.4, 'sawtooth', 0.12), 200); },
  lock:  () => playTone(300, 0.2, 'square', 0.2),
  click: () => playTone(600, 0.05, 'sine', 0.1),
};
function toggleSound() {}

// ─── AUTH ─────────────────────────────────────────────────────
function authSwitch(t) {
  $('login-form').style.display  = t === 'login'    ? 'block' : 'none';
  $('reg-form').style.display    = t === 'register' ? 'block' : 'none';
  document.querySelectorAll('.auth-tab').forEach((el, i) =>
    el.classList.toggle('on', ['login', 'register'][i] === t));
}

function isValidPhone(num) { return /^[6-9]\d{9}$/.test(num); }

function handlePhoneInput(el, hintId) {
  el.value = el.value.replace(/\D/g, '');
  const hint = $(hintId); if (!hint) return;
  const v = el.value;
  if (v.length === 0) { hint.textContent = ''; return; }
  if (v.length < 10) {
    hint.textContent = (10 - v.length) + ' more digits needed';
    hint.className = 'phone-hint hint-err';
  } else if (!isValidPhone(v)) {
    hint.textContent = '❌ Invalid (must start with 6-9)';
    hint.className = 'phone-hint hint-err';
  } else {
    hint.textContent = '✅ Valid mobile number';
    hint.className = 'phone-hint hint-ok';
  }
}

function togglePass(fieldId, btn) {
  const inp = $(fieldId); if (!inp) return;
  if (inp.type === 'password') { inp.type = 'text'; btn.textContent = '🙈'; }
  else { inp.type = 'password'; btn.textContent = '👁'; }
}

function initPassStrength() {
  const rp = $('rPass'); if (!rp) return;
  rp.addEventListener('input', function() {
    const v = this.value, bar = $('passStrength'); if (!bar) return;
    if (!v.length) { bar.innerHTML = ''; return; }
    let cls = 'ps-weak';
    if (v.length >= 8 && /[A-Z]/.test(v) && /\d/.test(v)) cls = 'ps-strong';
    else if (v.length >= 6) cls = 'ps-medium';
    bar.innerHTML = '<div class="pass-strength-bar ' + cls + '"></div>';
  });
}
setTimeout(initPassStrength, 500);

async function doLogin() {
  const u = $('lUser').value.trim(), p = $('lPass').value.trim();
  $('lErr').textContent = '';
  if (!u || !p) { $('lErr').textContent = 'Please enter mobile number and password'; return; }
  if (!isValidPhone(u)) { $('lErr').textContent = '❌ Enter valid 10-digit mobile number'; return; }
  try {
    const res = await api('/api/login', { username: u, password: p });
    S.me = res.user;
    await loadSettings();
    launch();
  } catch(e) {
    $('lErr').textContent = '❌ ' + e.message;
  }
}

async function demoLogin() {
  try {
    // Try register demo user (may already exist)
    try { await api('/api/register', { username: '9999999999', password: 'demo123', ref: '' }); } catch(e) {}
    const res = await api('/api/login', { username: '9999999999', password: 'demo123' });
    S.me = res.user;
    await loadSettings();
    launch();
  } catch(e) {
    showToast('Demo login failed. Try register.');
  }
}

async function doRegister() {
  const u = $('rUser').value.trim(), p = $('rPass').value.trim(), ref = $('rRef').value.trim().toUpperCase();
  $('rErr').textContent = '';
  if (!u || !p) { $('rErr').textContent = 'Please fill all fields'; return; }
  if (!isValidPhone(u)) { $('rErr').textContent = '❌ Enter valid 10-digit mobile number'; return; }
  if (p.length < 6) { $('rErr').textContent = 'Password must be at least 6 characters'; return; }
  try {
    const res = await api('/api/register', { username: u, password: p, ref });
    S.me = res.user;
    await loadSettings();
    showToast('🎉 Account created! Deposit karo aur khelo!');
    launch();
  } catch(e) {
    $('rErr').textContent = '❌ ' + e.message;
  }
}

async function doLogout() {
  await api('/api/logout', {});
  S.me = null;
  clearInterval(timerHandle);
  $('bottomNav').style.display = 'none';
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  $('sc-auth').classList.add('active');
}

async function loadSettings() {
  try {
    const res = await api('/api/settings');
    S.settings = res;
  } catch(e) {}
}

async function refreshMe() {
  try {
    const res = await api('/api/me');
    S.me = res.user;
  } catch(e) {}
}

// ─── NAVIGATION ───────────────────────────────────────────────
async function goTo(page) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const sc = $('sc-' + page); if (sc) sc.classList.add('active');
  document.querySelectorAll('.bnav-item').forEach(b => b.classList.remove('on'));
  const navMap = { main: 'bn-main', recharge: 'bn-recharge', withdraw: 'bn-withdraw', profile: 'bn-profile' };
  if (navMap[page]) { const bn = $(navMap[page]); if (bn) bn.classList.add('on'); }
  const avFab = $('bn-aviator');
  if (avFab) avFab.style.background = page === 'aviator'
    ? 'linear-gradient(135deg,#6d28d9,#4f46e5)'
    : 'linear-gradient(135deg,#4f46e5,#7c3aed)';

  if (!S.me) return;
  await refreshMe();
  const u = S.me;
  switch (page) {
    case 'main':
      refreshBalance();
      setTimeout(renderWinFeed, 100);
      setTimeout(() => loadAndRenderHistory(), 200);
      break;
    case 'recharge':
      setText('rechBalDisp', u.balance.toFixed(2));
      setText('upiIdDisp', S.settings.upi || 'bigwin@upi');
      loadRechHist();
      break;
    case 'withdraw':
      setText('withBalDisp', u.balance.toFixed(2));
      loadWithHist();
      break;
    case 'profile':
      renderProfile();
      break;
    case 'team':
      setText('teamRefCode', u.usercode);
      renderTeam();
      break;
    case 'transactions':
      loadTxns();
      break;
    case 'aviator':
      setText('avBalDisp', u.balance.toFixed(2));
      if (window.initAviatorGame) window.initAviatorGame();
      break;
  }
  Sounds.click();
}

// ─── APP LAUNCH ───────────────────────────────────────────────
function launch() {
  if (S.settings.maintenance === 'true' && S.me && !S.me.is_admin) {
    $('sc-auth').classList.add('active');
    setTimeout(() => $('lErr').textContent = '🔧 Platform under maintenance. Try again later.', 100);
    return;
  }
  $('bottomNav').style.display = 'flex';
  setText('noticeTxt', S.settings.notice || 'Welcome to BigWin!');
  goTo('main');
  renderProfile();
  renderBetsList();
  renderWinFeed();
  setPeriodId();
  startGameTimer();
  updateVipBadge();
}

function refreshBalance() {
  const u = S.me; if (!u) return;
  const b = parseFloat(u.balance).toFixed(2);
  ['balDisp', 'rechBalDisp', 'withBalDisp', 'phBal', 'bshBal'].forEach(id => setText(id, b));
  updateVipBadge();
}

function updateVipBadge() {
  const u = S.me; if (!u) return;
  const vip = getVipLevel(u);
  document.querySelectorAll('.vip-badge').forEach(el => {
    el.textContent = vip.icon + ' ' + vip.name;
    el.style.color = vip.color;
  });
  const streak = u.win_streak || 0;
  document.querySelectorAll('.streak-display').forEach(el => {
    el.textContent = streak > 0 ? `🔥 ${streak} Streak!` : '';
    el.style.display = streak > 0 ? 'block' : 'none';
  });
}

function renderProfile() {
  const u = S.me; if (!u) return;
  const vip = getVipLevel(u);
  const winRate = u.total_bets > 0 ? Math.round((u.total_wins / u.total_bets) * 100) : 0;
  setText('phAv',    u.username[0].toUpperCase());
  setText('phName',  u.username);
  setText('phCode',  u.usercode);
  setText('phBal',   parseFloat(u.balance).toFixed(2));
  setText('phVip',   vip.icon + ' ' + vip.name);
  setText('psBets',  u.total_bets || 0);
  setText('psWins',  u.total_wins || 0);
  setText('psRech',  '₹' + (u.total_recharge || 0));
  setText('psWdraw', '₹' + (u.total_withdraw || 0));
  setText('psWinRate', winRate + '%');
  setText('psBestStreak', (u.best_streak || 0) + '🔥');
  setText('psRefEarnings', '₹' + (u.referral_earnings || 0));
  setText('psTeamCount', u.team_count || 0);
  const avEl = $('phAv');
  if (avEl) avEl.style.background = vip.color;
}

// ─── GAME TIMER ───────────────────────────────────────────────
function setMode(mode) {
  currentMode = 1; mode = 1; totalSec = 60; timerSec = totalSec;
  betLocked = false; periodSeq = 1; clearInterval(timerHandle);
  document.querySelectorAll('.mode-tab').forEach((el, i) => el.classList.toggle('on', [1][i] === mode));
  const ls = $('lockStrip'); if (ls) ls.classList.remove('show');
  document.querySelectorAll('.cbtn,.nbtn').forEach(b => { b.style.opacity = ''; b.style.pointerEvents = ''; });
  setPeriodId(); startGameTimer(); loadAndRenderHistory();
  showToast(`⏱ Switched to ${mode}-min mode!`);
}

function setPeriodId() {
  const d = new Date();
  const pid = `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}${String(periodSeq).padStart(3,'0')}`;
  setText('periodId', pid);
  setText('periodIdDisp', pid);
}

function startGameTimer() {
  clearInterval(timerHandle);
  timerHandle = setInterval(() => {
    timerSec--;
    updateTimerUI();
    if (timerSec <= 10 && !betLocked) lockBetting();
    if (timerSec <= 5 && timerSec > 0) Sounds.tick();
    if (timerSec <= 0) { clearInterval(timerHandle); resolveRound(); }
  }, 1000);
}

function updateTimerUI() {
  const m = Math.floor(timerSec / 60), s = timerSec % 60;
  setText('timerDisp', `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`);
  const pEl = $('progBar'); if (pEl) pEl.style.width = (timerSec / totalSec * 100) + '%';
  const tEl = $('timerDisp');
  if (tEl) {
    if (timerSec <= 10) { tEl.style.color = '#ff4757'; tEl.style.textShadow = '0 0 20px rgba(255,71,87,0.6)'; }
    else if (timerSec <= 30) { tEl.style.color = '#f59e0b'; tEl.style.textShadow = '0 0 20px rgba(245,158,11,0.4)'; }
    else { tEl.style.color = '#ff4757'; tEl.style.textShadow = '0 0 20px rgba(255,71,87,0.35)'; }
  }
}

function lockBetting() {
  betLocked = true;
  Sounds.lock();
  const ls = $('lockStrip'); if (ls) ls.classList.add('show');
  document.querySelectorAll('.cbtn,.nbtn').forEach(b => { b.style.opacity = '0.4'; b.style.pointerEvents = 'none'; });
  const bo = $('betOverlay'); if (bo) bo.classList.remove('open');
  showToast('🔒 Betting locked! Waiting for result...');
}

// ─── RESULT LOGIC ─────────────────────────────────────────────
function getNumData(num) {
  let color, hex, bigSmall;
  if (num === 0)          { color = 'Violet+Red';   hex = '#7c3aed'; }
  else if (num === 5)     { color = 'Violet+Green'; hex = '#7c3aed'; }
  else if (num % 2 === 0) { color = 'Red';          hex = '#f0483e'; }
  else                    { color = 'Green';         hex = '#06b96f'; }
  bigSmall = num >= 5 ? 'Big' : 'Small';
  return { num, color, hex, bigSmall };
}

async function resolveRound() {
  if (!S.me) return;
  const pid = $('periodId') ? $('periodId').textContent : '';
  let result;
  try {
    result = await api('/api/result', { mode: currentMode, period: pid });
    S.me.balance = result.balance;
    S.me.win_streak = result.win_streak;
  } catch(e) {
    // Fallback: random result client-side
    const num = Math.floor(Math.random() * 10);
    result = { result: getNumData(num), total_win: 0, had_bet: false, balance: S.me.balance, win_streak: 0 };
  }

  const rd  = result.result;
  const num = rd.num !== undefined ? rd.num : rd.number;
  const rdData = getNumData(num);

  // Add to local history for display
  if (!localHistory[currentMode]) localHistory[currentMode] = [];
  localHistory[currentMode].unshift({ ...rdData, period: pid, time: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) });
  if (localHistory[currentMode].length > 200) localHistory[currentMode] = localHistory[currentMode].slice(0, 200);

  refreshBalance();
  renderHistory();

  // Result popup
  setText('rmNumber', num);
  const rnEl = $('rmNumber'); if (rnEl) rnEl.style.color = rdData.hex;
  const rbEl = $('rmBadge');
  if (rbEl) { rbEl.textContent = rdData.color; rbEl.style.background = rdData.hex; }

  if (result.had_bet && result.total_win > 0) {
    Sounds.win();
    setText('rmEmoji', '🎉'); setText('rmTitle', 'You Won!');
    const rt = $('rmTitle'); if (rt) rt.style.color = '#06b96f';
    setText('rmSub', 'Congratulations! 🔥');
    setText('rmWin', '+₹' + parseFloat(result.total_win).toFixed(2));
    const rw = $('rmWin'); if (rw) rw.style.display = 'block';
    const streakEl = $('rmStreak');
    if (streakEl && (S.me.win_streak || 0) > 1) {
      streakEl.textContent = `🔥 ${S.me.win_streak} Win Streak!`;
      streakEl.style.display = 'block';
    } else if (streakEl) { streakEl.style.display = 'none'; }
    showConfetti();
  } else if (result.had_bet) {
    Sounds.lose();
    setText('rmEmoji', '😔'); setText('rmTitle', 'Better Luck!');
    const rt = $('rmTitle'); if (rt) rt.style.color = 'var(--red)';
    setText('rmSub', 'Try again next round');
    const rw = $('rmWin'); if (rw) rw.style.display = 'none';
    const streakEl = $('rmStreak'); if (streakEl) streakEl.style.display = 'none';
  } else {
    setText('rmEmoji', '🎯'); setText('rmTitle', 'Round Result');
    const rt = $('rmTitle'); if (rt) rt.style.color = '#1e293b';
    setText('rmSub', 'Place bets in the next round!');
    const rw = $('rmWin'); if (rw) rw.style.display = 'none';
    const streakEl = $('rmStreak'); if (streakEl) streakEl.style.display = 'none';
  }

  const rov = $('resultOverlay'); if (rov) rov.classList.add('open');
  updateVipBadge();
  loadBetsList();
}

function nextRound() {
  const rov = $('resultOverlay'); if (rov) rov.classList.remove('open');
  periodSeq++; timerSec = totalSec; betLocked = false;
  const ls = $('lockStrip'); if (ls) ls.classList.remove('show');
  document.querySelectorAll('.cbtn,.nbtn').forEach(b => { b.style.opacity = ''; b.style.pointerEvents = ''; });
  setPeriodId(); startGameTimer();
  renderWinFeed();
}

// ─── BETTING ──────────────────────────────────────────────────
function openBet(choice, label, color, odds) {
  if (betLocked) { showToast('🔒 Betting is locked!'); return; }
  Sounds.click();
  activeBet = { choice, label, color, odds };
  betAmount = 0;
  const bd = $('bshDot'); if (bd) bd.style.background = color;
  setText('bshTitle', label);
  setText('bshOdds', odds + 'x');
  setText('bshBal', parseFloat(S.me.balance).toFixed(2));
  setText('betAmtShow', '0');
  setText('betWinShow', '0');
  const bi = $('betAmtInp'); if (bi) bi.value = '';
  document.querySelectorAll('.chip').forEach(c => c.classList.remove('on'));
  const ov = $('betOverlay'); if (ov) ov.classList.add('open');
}

function closeBet() { const ov = $('betOverlay'); if (ov) ov.classList.remove('open'); }

function pickChip(el, amt) {
  document.querySelectorAll('.chip').forEach(c => c.classList.remove('on'));
  el.classList.add('on'); betAmount = amt;
  setText('betAmtShow', amt);
  setText('betWinShow', (amt * parseFloat(activeBet.odds || 1.95)).toFixed(2));
  const bi = $('betAmtInp'); if (bi) bi.value = '';
  Sounds.click();
}

function betCustom() {
  const v = parseInt($('betAmtInp').value) || 0;
  betAmount = v;
  setText('betAmtShow', v);
  setText('betWinShow', (v * parseFloat(activeBet.odds || 1.95)).toFixed(2));
  document.querySelectorAll('.chip').forEach(c => c.classList.remove('on'));
}

function betDouble() {
  betAmount = betAmount * 2 || 20;
  setText('betAmtShow', betAmount);
  setText('betWinShow', (betAmount * parseFloat(activeBet.odds || 1.95)).toFixed(2));
  const bi = $('betAmtInp'); if (bi) bi.value = betAmount;
  Sounds.click();
}

function betHalf() {
  betAmount = Math.max(10, Math.floor(betAmount / 2));
  setText('betAmtShow', betAmount);
  setText('betWinShow', (betAmount * parseFloat(activeBet.odds || 1.95)).toFixed(2));
  const bi = $('betAmtInp'); if (bi) bi.value = betAmount;
  Sounds.click();
}

function betAllIn() {
  betAmount = parseFloat(S.me.balance);
  setText('betAmtShow', betAmount.toFixed(2));
  setText('betWinShow', (betAmount * parseFloat(activeBet.odds || 1.95)).toFixed(2));
  const bi = $('betAmtInp'); if (bi) bi.value = betAmount.toFixed(2);
  document.querySelectorAll('.chip').forEach(c => c.classList.remove('on'));
  Sounds.click();
}

async function confirmBet() {
  const amt = betAmount || parseFloat($('betAmtInp').value) || 0;
  if (amt < 10)                          { showToast('❌ Minimum bet is ₹10'); return; }
  if (amt > parseFloat(S.me.balance))    { showToast('❌ Insufficient balance!'); return; }
  const pid = $('periodId') ? $('periodId').textContent : '';
  try {
    Sounds.bet();
    const res = await api('/api/bet', {
      choice: activeBet.choice, label: activeBet.label,
      color: activeBet.color, odds: activeBet.odds,
      amount: amt, period: pid, mode: currentMode,
    });
    S.me.balance = res.balance;
    refreshBalance();
    closeBet();
    showToast(`✅ Bet placed — ₹${amt} on ${activeBet.label} @ ${activeBet.odds}x`);
  } catch(e) {
    showToast('❌ ' + e.message);
  }
}

// ─── RENDER FUNCTIONS ─────────────────────────────────────────
async function loadAndRenderHistory() {
  try {
    const res = await api(`/api/history?mode=${currentMode}`);
    localHistory[currentMode] = res.history.map(h => ({
      num: h.number, color: h.color, hex: getNumData(h.number).hex,
      bigSmall: h.big_small, period: h.period,
      time: new Date(h.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
    }));
    renderHistory();
  } catch(e) { renderHistory(); }
}

function renderHistory() {
  const hist = (localHistory[currentMode] || []);
  const dotsEl = $('histDots'), rowsEl = $('histRows');
  if (dotsEl) {
    dotsEl.innerHTML = hist.slice(0, 20).map(h => {
      const cls = h.color.includes('Violet') ? 'hcd-v' : h.color.includes('Red') ? 'hcd-r' : 'hcd-g';
      return `<div class="hcdot ${cls}">${h.num}</div>`;
    }).join('') || '<div class="empty-state">No results yet</div>';
  }
  if (rowsEl) {
    rowsEl.innerHTML = hist.slice(0, 15).map(h => `
      <div class="hist-row">
        <span class="hr-period">${h.period}</span>
        <div style="display:flex;justify-content:center"><div class="hr-num-badge" style="background:${h.hex}">${h.num}</div></div>
        <span class="hr-color" style="color:${h.hex}">${h.color}</span>
        <span class="hr-bigsmall">${h.bigSmall || ''}</span>
      </div>`).join('') || '<div class="empty-state">No history yet</div>';
  }
}

async function loadBetsList() {
  try {
    const res = await api('/api/bets');
    renderBetsData(res.bets);
  } catch(e) {}
}

function renderBetsData(bets) {
  const el = $('betsListWrap'); if (!el) return;
  if (!bets.length) { el.innerHTML = '<div class="empty-state">No bets yet<br>Place your first bet!</div>'; return; }
  el.innerHTML = bets.slice(0, 30).map(b => `
    <div class="bet-row">
      <div class="br-dot" style="background:${b.color}">${b.choice.toUpperCase().slice(0, 2)}</div>
      <div class="br-info">
        <div class="br-pick">${b.label} <span style="font-size:11px;color:#94a3b8;font-weight:400">@ ${b.odds}x</span>
          <span style="font-size:10px;background:#e2e8f0;padding:1px 6px;border-radius:6px;margin-left:4px">${b.mode || 1}m</span>
        </div>
        <div class="br-meta">${b.period} • ${new Date(b.created_at).toLocaleTimeString('en-IN', {hour:'2-digit',minute:'2-digit'})}</div>
      </div>
      <div class="br-right">
        <div class="br-amt">₹${b.amount}</div>
        <div class="br-stat ${b.status === 'win' ? 'bs-w' : b.status === 'lose' ? 'bs-l' : b.status === 'refunded' ? 'bs-r' : 'bs-p'}">
          ${b.status === 'win' ? '🏆 +₹' + b.win_amt : b.status === 'lose' ? '❌ Lose' : b.status === 'refunded' ? '↩️ Refund' : '⏳ Pending'}
        </div>
      </div>
    </div>`).join('');
}

function renderBetsList() { loadBetsList(); }

// ─── WIN FEED ─────────────────────────────────────────────────
const NAMES  = ['Raj***','Pri***','Vik***','Sun***','Anu***','Moh***','Dep***','Ami***','San***','Kal***','Har***','Mee***','Bhu***','Ram***','Git***','Ras***','Kri***','Sha***','Poo***','Man***','Ajay***','Neha***','Sonu***','Deep***','Arjun***'];
const COLORS  = ['#f0483e','#06b96f','#7c3aed','#f59e0b','#3b82f6','#ec4899','#ff5722'];
const ACTIONS = [
  { type: 'win',  label: '🎉 Won on Colour Prediction', amtFn: () => Math.floor(Math.random() * 80 + 5) * Math.floor(Math.random() * 9 + 2) },
  { type: 'win',  label: '🏆 Won on Number Prediction', amtFn: () => Math.floor(Math.random() * 50 + 10) * 9 },
  { type: 'with', label: '💸 Withdrawal Successful',    amtFn: () => Math.floor(Math.random() * 30 + 2) * 100 },
  { type: 'dep',  label: '💳 Recharge Successful',      amtFn: () => Math.floor(Math.random() * 20 + 1) * 100 },
  { type: 'win',  label: '🔥 3x Win Streak!',           amtFn: () => Math.floor(Math.random() * 200 + 100) },
  { type: 'win',  label: '💰 Big Win on Green',         amtFn: () => Math.floor(Math.random() * 500 + 200) },
];

function renderWinFeed() {
  const el = $('winFeedList'); if (!el) return;
  const items = Array.from({ length: 20 }, () => {
    const act  = ACTIONS[Math.floor(Math.random() * ACTIONS.length)];
    const name = NAMES[Math.floor(Math.random() * NAMES.length)];
    const col  = COLORS[Math.floor(Math.random() * COLORS.length)];
    const amt  = act.amtFn();
    return { name, col, act, amt };
  });
  const all = [...items, ...items];
  el.innerHTML = all.map(({ name, col, act, amt }) => `
    <div class="wf-row">
      <div class="wfr-left">
        <div class="wfr-av" style="background:${col}">${name[0]}</div>
        <div><div class="wfr-name">${name}</div><div class="wfr-action">${act.label}</div></div>
      </div>
      <div class="${act.type === 'win' ? 'wfr-amt-win' : act.type === 'with' ? 'wfr-amt-with' : 'wfr-amt-dep'}">
        ${act.type === 'win' ? '+' : '−'}₹${amt.toLocaleString('en-IN')}
      </div>
    </div>`).join('');
}

function openSpin(){} function closeSpin(){} function doSpin(){}

// ─── RECHARGE ─────────────────────────────────────────────────
function pickAmt(el, amt) {
  document.querySelectorAll('.ag').forEach(a => a.classList.remove('on'));
  el.classList.add('on');
  const ri = $('rechAmt'); if (ri) ri.value = amt;
}

function copyUpi() {
  const upi = S.settings.upi || 'bigwin@upi';
  navigator.clipboard.writeText(upi).catch(() => {});
  showToast('📋 UPI ID copied: ' + upi);
}

async function submitRecharge() {
  const amt = parseInt($('rechAmt').value) || 0;
  const utr = ($('utrInput').value || '').trim();
  try {
    await api('/api/recharge', { amount: amt, utr });
    $('rechAmt').value = ''; $('utrInput').value = '';
    document.querySelectorAll('.ag').forEach(a => a.classList.remove('on'));
    showToast('✅ Request submitted! Admin will approve in 5-10 mins');
    loadRechHist();
  } catch(e) {
    showToast('❌ ' + e.message);
  }
}

async function loadRechHist() {
  const el = $('rechHistList'); if (!el) return;
  try {
    const res = await api('/api/recharges');
    if (!res.recharges.length) { el.innerHTML = '<div class="empty-state">No recharge records</div>'; return; }
    el.innerHTML = res.recharges.map(r => `
      <div class="txn-row">
        <div><div class="txr-main" style="color:#06b96f">+₹${r.amount}</div><div class="txr-sub">UTR: ${r.utr}</div><div class="txr-time">${new Date(r.created_at).toLocaleString('en-IN')}</div></div>
        <span class="stat-badge ${r.status === 'Success' ? 'sb-s' : r.status === 'Failed' ? 'sb-f' : 'sb-p'}">${r.status}</span>
      </div>`).join('');
  } catch(e) { el.innerHTML = '<div class="empty-state">Error loading</div>'; }
}

function renderRechHist() { loadRechHist(); }

// ─── WITHDRAW ─────────────────────────────────────────────────
async function submitWithdraw() {
  const amt = parseInt($('withAmtInp').value) || 0;
  const upi = ($('withUpiInp').value || '').trim();
  try {
    const res = await api('/api/withdraw', { amount: amt, upi });
    S.me.balance = res.balance;
    refreshBalance();
    $('withAmtInp').value = ''; $('withUpiInp').value = '';
    showToast('✅ Withdrawal request submitted! Processing in 24 hours');
    loadWithHist();
  } catch(e) {
    showToast('❌ ' + e.message);
  }
}

async function loadWithHist() {
  const el = $('withHistList'); if (!el) return;
  try {
    const res = await api('/api/withdrawals');
    if (!res.withdrawals.length) { el.innerHTML = '<div class="empty-state">No withdrawal records</div>'; return; }
    el.innerHTML = res.withdrawals.map(w => `
      <div class="txn-row">
        <div><div class="txr-main" style="color:var(--red)">−₹${w.amount}</div><div class="txr-sub">${w.upi}</div><div class="txr-time">${new Date(w.created_at).toLocaleString('en-IN')}</div></div>
        <span class="stat-badge ${w.status === 'Success' ? 'sb-s' : w.status === 'Failed' ? 'sb-f' : 'sb-p'}">${w.status}</span>
      </div>`).join('');
  } catch(e) { el.innerHTML = '<div class="empty-state">Error loading</div>'; }
}

function renderWithHist() { loadWithHist(); }

// ─── TRANSACTIONS ─────────────────────────────────────────────
async function loadTxns() {
  const rEl = $('txnRechList'), wEl = $('txnWithList');
  try {
    const [rechRes, withRes] = await Promise.all([api('/api/recharges'), api('/api/withdrawals')]);
    if (rEl) rEl.innerHTML = rechRes.recharges.length ? rechRes.recharges.map(r => `
      <div class="txn-row">
        <div><div class="txr-main" style="color:#06b96f">+₹${r.amount}</div><div class="txr-sub">UTR: ${r.utr}</div></div>
        <div style="text-align:right"><div class="txr-time">${new Date(r.created_at).toLocaleString('en-IN')}</div>
        <span class="stat-badge ${r.status === 'Success' ? 'sb-s' : r.status === 'Failed' ? 'sb-f' : 'sb-p'}">${r.status}</span></div>
      </div>`).join('') : '<div class="empty-state">No records</div>';
    if (wEl) wEl.innerHTML = withRes.withdrawals.length ? withRes.withdrawals.map(w => `
      <div class="txn-row">
        <div><div class="txr-main" style="color:var(--red)">−₹${w.amount}</div><div class="txr-sub">${w.upi}</div></div>
        <div style="text-align:right"><div class="txr-time">${new Date(w.created_at).toLocaleString('en-IN')}</div>
        <span class="stat-badge ${w.status === 'Success' ? 'sb-s' : w.status === 'Failed' ? 'sb-f' : 'sb-p'}">${w.status}</span></div>
      </div>`).join('') : '<div class="empty-state">No records</div>';
  } catch(e) {}
}

function renderTxns() { loadTxns(); }

// ─── TEAM ─────────────────────────────────────────────────────
function renderTeam() {
  const u = S.me; if (!u) return;
  setText('teamEarnings', '₹' + (u.referral_earnings || 0));
  const el = $('teamList'); if (!el) return;
  el.innerHTML = '<div class="empty-state">Team data loads on server</div>';
}

// ─── CONFETTI ─────────────────────────────────────────────────
function showConfetti() {
  const c = $('confettiWrap'); if (!c) return;
  c.innerHTML = '';
  const colors = ['#f0483e','#f59e0b','#06b96f','#7c3aed','#3b82f6','#fff','#fbbf24','#ec4899'];
  for (let i = 0; i < 100; i++) {
    const el = document.createElement('div'); el.className = 'cf';
    const col = colors[Math.floor(Math.random() * colors.length)];
    el.style.cssText = `left:${Math.random()*100}%;background:${col};animation-duration:${Math.random()*2+1}s;animation-delay:${Math.random()*0.8}s;width:${Math.random()*10+4}px;height:${Math.random()*10+4}px;border-radius:${Math.random()>0.5?'50%':'2px'};`;
    c.appendChild(el);
  }
  setTimeout(() => c.innerHTML = '', 5000);
}

// ─── UTILS ────────────────────────────────────────────────────
function gameTab(t) {
  ['game', 'history', 'mybets'].forEach(x => {
    const el = $('gt-' + x); if (el) el.style.display = x === t ? 'block' : 'none';
  });
  document.querySelectorAll('.gtab').forEach((el, i) =>
    el.classList.toggle('on', ['game', 'history', 'mybets'][i] === t));
  if (t === 'mybets')  loadBetsList();
  if (t === 'history') loadAndRenderHistory();
  Sounds.click();
}

function copyRef() {
  const code = S.me.usercode;
  navigator.clipboard.writeText(code).catch(() => {});
  showToast('📋 Referral code copied: ' + code);
}

function showToast(msg) {
  const t = $('toastEl'); if (!t) return;
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._tid); t._tid = setTimeout(() => t.classList.remove('show'), 2600);
}

document.addEventListener('click', e => { if (e.target === $('betOverlay')) closeBet(); });

// ─── INIT ─────────────────────────────────────────────────────
(async function init() {
  await loadSettings();
  try {
    const res = await api('/api/me');
    S.me = res.user;
    launch();
  } catch(e) {
    // Not logged in — show auth screen
  }
})();

// ─── AVIATOR GAME ENGINE ──────────────────────────────────────
(function() {
  var av = {
    state: 'waiting', mul: 1.00, crashAt: 1.00,
    betAmt: 0, bet2Amt: 0, betPlaced: false, bet2Placed: false,
    cashedOut: false, cashedOut2: false, cashedMul: 0, cashedMul2: 0,
    animId: null, history: [], fakePlayers: [],
    planeX: 0, planeY: 0, trailPts: [], startTime: 0,
    waitTimer: null, flyTimer: null, particles: [], crashFlash: 0
  };

  var canvas, ctx, CW, CH;
  function setupCanvas() {
    canvas = document.getElementById('avCanvas'); if (!canvas) return false;
    var wrap = canvas.parentElement;
    CW = canvas.width  = wrap.offsetWidth  || 390;
    CH = canvas.height = wrap.offsetHeight || 300;
    ctx = canvas.getContext('2d'); return true;
  }

  var stars = [];
  function initStars() {
    stars = [];
    for (var i = 0; i < 80; i++) stars.push({ x: Math.random()*1200, y: Math.random()*CH, r: Math.random()*1.4+0.2, a: Math.random(), da: (Math.random()*0.008+0.002)*(Math.random()<0.5?1:-1), speed: Math.random()*0.3+0.05 });
  }
  function drawStars() {
    stars.forEach(function(s) {
      s.a += s.da;
      if (s.a > 1) s.da = -Math.abs(s.da);
      if (s.a < 0.1) s.da = Math.abs(s.da);
      if (av.state === 'flying') s.x -= s.speed;
      if (s.x < 0) s.x = CW + Math.random()*200;
      ctx.fillStyle = 'rgba(255,255,255,'+s.a.toFixed(2)+')';
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI*2); ctx.fill();
    });
  }

  function drawBg() {
    ctx.fillStyle = '#1a1a2e'; ctx.fillRect(0,0,CW,CH);
    ctx.save(); ctx.strokeStyle = 'rgba(100,140,255,0.07)'; ctx.lineWidth = 1;
    var scrollOff = av.state === 'flying' ? ((Date.now()/30)%50) : 0;
    for (var gx = -scrollOff; gx < CW+50; gx+=50) { ctx.beginPath(); ctx.moveTo(gx,0); ctx.lineTo(gx,CH); ctx.stroke(); }
    for (var gy = 0; gy < CH; gy+=50) { ctx.beginPath(); ctx.moveTo(0,gy); ctx.lineTo(CW,gy); ctx.stroke(); }
    ctx.restore();
    var groundGrd = ctx.createLinearGradient(0,CH-30,0,CH);
    groundGrd.addColorStop(0,'rgba(60,60,120,0)'); groundGrd.addColorStop(1,'rgba(20,20,50,0.8)');
    ctx.fillStyle = groundGrd; ctx.fillRect(0,CH-30,CW,30);
  }

  function drawPlane(x,y,angle,crashed) {
    ctx.save(); ctx.translate(x,y); ctx.rotate(angle);
    var s = crashed?1.8:1.6;
    var flameLen = crashed?6:(14+Math.sin(Date.now()/60)*4);
    var flameTip = crashed?3:(6+Math.sin(Date.now()/80)*2);
    ctx.save();
    var flame = ctx.createRadialGradient(-30*s,0,0,-30*s,0,flameLen*s);
    flame.addColorStop(0,'rgba(255,240,100,1)'); flame.addColorStop(0.3,'rgba(255,140,20,0.9)');
    flame.addColorStop(0.7,'rgba(255,60,0,0.5)'); flame.addColorStop(1,'rgba(255,0,0,0)');
    ctx.fillStyle = flame; ctx.beginPath(); ctx.ellipse(-30*s,0,flameLen*s,flameTip*s,0,0,Math.PI*2); ctx.fill(); ctx.restore();
    ctx.fillStyle='#d32f2f'; ctx.beginPath();
    ctx.moveTo(34*s,0); ctx.bezierCurveTo(28*s,-4*s,12*s,-7*s,-4*s,-7*s);
    ctx.lineTo(-22*s,-5*s); ctx.lineTo(-28*s,-3*s); ctx.lineTo(-28*s,3*s); ctx.lineTo(-22*s,5*s);
    ctx.bezierCurveTo(-4*s,7*s,12*s,7*s,28*s,4*s); ctx.closePath(); ctx.fill();
    ctx.fillStyle='#3a6bc4'; ctx.beginPath(); ctx.ellipse(16*s,-3*s,9*s,5.5*s,-0.12,0,Math.PI*2); ctx.fill();
    ctx.fillStyle='rgba(180,220,255,0.6)'; ctx.beginPath(); ctx.ellipse(18*s,-5*s,4*s,2*s,-0.3,0,Math.PI*2); ctx.fill();
    ctx.fillStyle='#b71c1c'; ctx.beginPath();
    ctx.moveTo(8*s,-5*s); ctx.lineTo(-4*s,-30*s); ctx.lineTo(-16*s,-27*s); ctx.lineTo(-10*s,-5*s); ctx.closePath(); ctx.fill();
    ctx.fillStyle='#b71c1c'; ctx.beginPath();
    ctx.moveTo(-14*s,-4*s); ctx.lineTo(-20*s,-18*s); ctx.lineTo(-26*s,-14*s); ctx.lineTo(-22*s,-4*s); ctx.closePath(); ctx.fill();
    ctx.fillStyle='#c62828'; ctx.beginPath();
    ctx.moveTo(-17*s,4*s); ctx.lineTo(-23*s,13*s); ctx.lineTo(-27*s,11*s); ctx.lineTo(-23*s,4*s); ctx.closePath(); ctx.fill();
    ctx.fillStyle='#8b0000'; ctx.beginPath(); ctx.ellipse(-18*s,0,13*s,4.5*s,0,0,Math.PI*2); ctx.fill();
    ctx.restore();
    var glow = ctx.createRadialGradient(x,y,6,x,y,50);
    glow.addColorStop(0,'rgba(232,49,42,0.28)'); glow.addColorStop(0.5,'rgba(232,49,42,0.08)'); glow.addColorStop(1,'rgba(232,49,42,0)');
    ctx.fillStyle=glow; ctx.beginPath(); ctx.arc(x,y,50,0,Math.PI*2); ctx.fill();
  }

  function drawTrail() {
    if (av.trailPts.length < 2) return;
    var pts = av.trailPts, last = pts[pts.length-1], first = pts[0];
    ctx.save(); ctx.beginPath(); ctx.moveTo(first.x,first.y);
    for (var i=1;i<pts.length;i++) {
      if (i<pts.length-1) { var mx=(pts[i].x+pts[i+1].x)/2,my=(pts[i].y+pts[i+1].y)/2; ctx.quadraticCurveTo(pts[i].x,pts[i].y,mx,my); }
      else ctx.lineTo(pts[i].x,pts[i].y);
    }
    ctx.lineTo(last.x,CH); ctx.lineTo(first.x,CH); ctx.closePath();
    var fillGrd = ctx.createLinearGradient(0,0,0,CH);
    fillGrd.addColorStop(0,'rgba(220,38,38,0.5)'); fillGrd.addColorStop(0.4,'rgba(220,38,38,0.25)'); fillGrd.addColorStop(1,'rgba(220,38,38,0.03)');
    ctx.fillStyle=fillGrd; ctx.fill(); ctx.restore();
    ctx.save(); ctx.lineWidth=2.5; ctx.strokeStyle='#ff4040'; ctx.shadowBlur=10; ctx.shadowColor='rgba(255,64,64,0.9)';
    ctx.lineJoin='round'; ctx.lineCap='round'; ctx.beginPath(); ctx.moveTo(first.x,first.y);
    for (var k=1;k<pts.length;k++) ctx.lineTo(pts[k].x,pts[k].y); ctx.stroke(); ctx.restore();
    ctx.save(); ctx.fillStyle='#fff'; ctx.shadowBlur=6; ctx.shadowColor='#ff4040';
    ctx.beginPath(); ctx.arc(last.x,last.y,3,0,Math.PI*2); ctx.fill(); ctx.restore();
  }

  function spawnParticles(x,y) {
    av.particles=[];
    for (var i=0;i<40;i++) { var angle=Math.random()*Math.PI*2,speed=Math.random()*5+1; av.particles.push({x:x,y:y,vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed-2,r:Math.random()*4+2,a:1,color:['#ff4040','#ff8800','#ffcc00','#ffffff'][Math.floor(Math.random()*4)]}); }
  }
  function drawParticles() {
    av.particles=av.particles.filter(function(p){return p.a>0.05;});
    av.particles.forEach(function(p){p.x+=p.vx;p.y+=p.vy;p.vy+=0.15;p.a-=0.03;ctx.save();ctx.globalAlpha=p.a;ctx.fillStyle=p.color;ctx.shadowBlur=6;ctx.shadowColor=p.color;ctx.beginPath();ctx.arc(p.x,p.y,p.r,0,Math.PI*2);ctx.fill();ctx.restore();});
  }

  function mulToPos(mul) {
    var maxMul=Math.max(av.crashAt,2),progress=Math.min((mul-1)/Math.max(maxMul-1,0.1),1),curve=1-Math.pow(1-progress,1.8);
    var marginX=50,marginY=44;
    return {x:marginX+curve*(CW-marginX-30),y:(CH-marginY)-curve*(CH-marginY*2.2)};
  }
  function getAngle() {
    if(av.trailPts.length<4)return -0.45;
    var p1=av.trailPts[av.trailPts.length-4],p2=av.trailPts[av.trailPts.length-1];
    return Math.atan2(p2.y-p1.y,p2.x-p1.x);
  }

  function setMulDisplay(txt,lbl,crashed) {
    var big=document.getElementById('avMulBig'),lbEl=document.getElementById('avMulLbl');
    if(big){big.textContent=txt;big.className='av-mul-big'+(crashed?' crashed':'');
      if(!crashed){if(av.mul<2)big.style.color='#ffffff';else if(av.mul<5)big.style.color='#a78bfa';else if(av.mul<10)big.style.color='#fbbf24';else big.style.color='#f472b6';}
      else big.style.color='#ff4040';}
    if(lbEl)lbEl.textContent=lbl;
  }

  function setBtnState(id,mode,extra){
    var btn=document.getElementById(id);if(!btn)return;
    btn.className='av-main-btn '+mode;
    if(mode==='betting'){btn.innerHTML='BET';}
    else if(mode==='cashout'){var mulVal=parseFloat(extra)||av.mul,slot=(id==='avBtn2')?2:1,betAmt=slot===2?av.bet2Amt:av.betAmt,winNow=(betAmt*mulVal).toFixed(2);btn.innerHTML='CASH OUT<br><span class="av-main-btn-sub">₹'+winNow+'</span>';}
    else{btn.innerHTML='CANCEL<br><span class="av-main-btn-sub">Waiting...</span>';}
  }

  function randCrash(){
    var totalBet=av.betAmt+av.bet2Amt,seed=Math.random();
    if(seed<0.04)return 1.00;
    var raw=0.99/(1-(seed*0.96+0.02)),bias=1.0;
    if(totalBet>=500)bias=0.82;if(totalBet>=1000)bias=0.70;if(totalBet>=2000)bias=0.58;if(totalBet>=5000)bias=0.48;
    return Math.max(1.00,+(raw*bias).toFixed(2));
  }

  var AV_NAMES=['Ram***','Aak***','Pri***','Vik***','San***','Raj***','Man***','Kav***','Sur***','Nee***','Ank***','Dep***','Har***','Ash***','Poo***'];
  var AV_COLORS=['#7c3aed','#0891b2','#dc2626','#d97706','#16a34a','#db2777','#0d9488','#ea580c','#6d28d9','#065f46'];
  function genPlayers(){
    var out=[],n=12+Math.floor(Math.random()*8);
    for(var i=0;i<n;i++){var autoCash=Math.random()<0.55?+(1.2+Math.random()*5).toFixed(1):null;out.push({name:AV_NAMES[i%AV_NAMES.length],bet:[10,20,50,100,200,500,1000][Math.floor(Math.random()*7)],color:AV_COLORS[Math.floor(Math.random()*AV_COLORS.length)],autoCash:autoCash,state:'flying',cashedAt:null});}
    return out;
  }

  function chipClass(m){if(m<2)return'hc-low';if(m<5)return'hc-mid';if(m<10)return'hc-high';return'hc-mega';}
  function renderChipsBar(){var el=document.getElementById('avChipsBar');if(!el)return;var html='';av.history.slice(0,18).forEach(function(m){html+='<span class="av-hchip '+chipClass(m)+'">'+m.toFixed(2)+'x</span>';});el.innerHTML=html;el.scrollLeft=0;}

  function renderPtTable(){
    var el=document.getElementById('avPtBody');if(!el)return;var html='';
    av.fakePlayers.forEach(function(p){
      var mulCell,winCell;
      if(p.state==='cashed'){mulCell='<div class="av-pt-mul cashed">'+p.cashedAt.toFixed(2)+'x</div>';winCell='<div class="av-pt-win">₹'+(p.bet*p.cashedAt).toFixed(0)+'</div>';}
      else if(av.state==='crashed'){mulCell='<div class="av-pt-mul" style="color:#ff4040">LOSS</div>';winCell='<div class="av-pt-win empty">—</div>';}
      else{mulCell='<div class="av-pt-mul flying">'+av.mul.toFixed(2)+'x</div>';winCell='<div class="av-pt-win empty">—</div>';}
      html+='<div class="av-pt-row"><div class="av-pt-player"><div class="av-pt-av" style="background:'+p.color+'">'+p.name[0]+'</div><div class="av-pt-name">'+p.name+'</div></div><div class="av-pt-bet">₹'+p.bet+'</div>'+mulCell+winCell+'</div>';
    });
    el.innerHTML=html;
    var badge=document.getElementById('avPlyrBadge');if(badge)badge.textContent=av.fakePlayers.length+Math.floor(Math.random()*3+270);
  }

  function drawFrame(){if(!ctx)return;drawBg();drawStars();if(av.crashFlash>0){ctx.fillStyle='rgba(255,60,60,'+(av.crashFlash*0.35)+')';ctx.fillRect(0,0,CW,CH);av.crashFlash-=0.06;}if(av.state==='flying'){drawTrail();drawPlane(av.planeX,av.planeY,getAngle(),false);}else if(av.state==='crashed'){drawTrail();drawParticles();if(av.particles.length>0)drawPlane(av.planeX+(Math.random()-0.5)*4,av.planeY+(Math.random()-0.5)*4,0.8,true);}}
  function gameLoop(){drawFrame();av.animId=requestAnimationFrame(gameLoop);}

  function waitPhase(){
    av.state='waiting';av.mul=1.00;av.trailPts=[];av.particles=[];av.crashFlash=0;
    av.betPlaced=false;av.bet2Placed=false;av.cashedOut=false;av.cashedOut2=false;av.betAmt=0;av.bet2Amt=0;
    av.fakePlayers=genPlayers();
    var overlay=document.getElementById('avWaitOverlay'),countEl=document.getElementById('avWaitCount');
    if(overlay)overlay.style.display='flex';
    setMulDisplay('1.00x','');setBtnState('avBtn1','betting');setBtnState('avBtn2','betting');renderPtTable();
    var w=5;if(countEl)countEl.textContent=w;clearInterval(av.waitTimer);
    av.waitTimer=setInterval(function(){w--;if(countEl)countEl.textContent=w;if(w<=0){clearInterval(av.waitTimer);if(overlay)overlay.style.display='none';flyPhase();}},1000);
  }

  function flyPhase(){
    av.state='flying';av.mul=1.00;av.crashAt=randCrash();av.startTime=Date.now();
    var startPos=mulToPos(1.00);av.planeX=startPos.x;av.planeY=startPos.y;av.trailPts=[{x:startPos.x,y:startPos.y}];
    if(av.betPlaced)setBtnState('avBtn1','cashout',av.mul);if(av.bet2Placed)setBtnState('avBtn2','cashout',av.mul);
    clearInterval(av.flyTimer);
    av.flyTimer=setInterval(function(){
      if(av.state!=='flying'){clearInterval(av.flyTimer);return;}
      var elapsed=(Date.now()-av.startTime)/1000,baseSpeed=0.006,accel=Math.pow(elapsed*0.12+1,1.4)*0.004,speed=baseSpeed+accel+(av.mul-1)*0.002;
      av.mul=Math.min(+(av.mul+speed).toFixed(2),av.crashAt);
      var pos=mulToPos(av.mul);av.planeX=pos.x;av.planeY=pos.y;av.trailPts.push({x:pos.x,y:pos.y});
      if(av.trailPts.length>300)av.trailPts.shift();
      setMulDisplay(av.mul.toFixed(2)+'x','Flying...');
      if(av.betPlaced&&!av.cashedOut)setBtnState('avBtn1','cashout',av.mul);
      if(av.bet2Placed&&!av.cashedOut2)setBtnState('avBtn2','cashout',av.mul);
      av.fakePlayers.forEach(function(p){if(p.state==='flying'&&p.autoCash&&av.mul>=p.autoCash){p.state='cashed';p.cashedAt=+av.mul.toFixed(2);}});
      renderPtTable();
      if(S.me){var bd=document.getElementById('avBalDisp');if(bd)bd.textContent=parseFloat(S.me.balance).toFixed(2);}
      if(av.mul>=av.crashAt){clearInterval(av.flyTimer);crashPhase();}
    },50);
  }

  function crashPhase(){
    av.state='crashed';av.crashFlash=1.0;spawnParticles(av.planeX,av.planeY);
    setMulDisplay(av.crashAt.toFixed(2)+'x','FLEW AWAY! ✈',true);
    if(av.betPlaced&&!av.cashedOut)showAvToast('💥 Flew away at '+av.crashAt.toFixed(2)+'x! Lost ₹'+av.betAmt);
    if(av.bet2Placed&&!av.cashedOut2)showAvToast('💥 Bet 2 lost ₹'+av.bet2Amt);
    av.fakePlayers.forEach(function(p){if(p.state==='flying'){p.state='cashed';p.cashedAt=av.crashAt;}});
    av.history.unshift(parseFloat(av.crashAt));if(av.history.length>20)av.history.pop();
    renderChipsBar();renderPtTable();setBtnState('avBtn1','betting');setBtnState('avBtn2','betting');
    setTimeout(waitPhase,5000);
  }

  window.avAction = async function(slot){
    var btnId=slot===2?'avBtn2':'avBtn1',valId=slot===2?'avBetVal2':'avBetVal1';
    var isPlaced=slot===2?av.bet2Placed:av.betPlaced,isCashed=slot===2?av.cashedOut2:av.cashedOut;
    if(av.state==='flying'&&isPlaced&&!isCashed){
      var cashedMul=av.mul,betAmt=slot===2?av.bet2Amt:av.betAmt,win=+(betAmt*cashedMul).toFixed(2);
      if(slot===2){av.cashedOut2=true;av.cashedMul2=cashedMul;}else{av.cashedOut=true;av.cashedMul=cashedMul;}
      try {
        const res = await api('/api/aviator/cashout', { win_amt: win });
        if(S.me) { S.me.balance = res.balance; var bd=document.getElementById('avBalDisp');if(bd)bd.textContent=parseFloat(S.me.balance).toFixed(2); }
      } catch(e) {}
      showAvToast('🎉 Cashed out '+cashedMul.toFixed(2)+'x! +₹'+win);setBtnState(btnId,'betting');return;
    }
    if(av.state==='waiting'&&isPlaced){
      if(slot===2)av.bet2Placed=false;else av.betPlaced=false;
      var refund=slot===2?av.bet2Amt:av.betAmt;
      try { const res = await api('/api/aviator/bet', { amount: -refund }); } catch(e) {}
      if(S.me){S.me.balance=parseFloat(S.me.balance)+refund;}
      setBtnState(btnId,'betting');showAvToast('Bet cancelled. ₹'+refund+' refunded.');return;
    }
    var valEl=document.getElementById(valId),amt=valEl?parseFloat(valEl.textContent):1;
    if(!S.me){showAvToast('Please login first');return;}
    if(isNaN(amt)||amt<1){showAvToast('Minimum bet ₹1');return;}
    if(parseFloat(S.me.balance)<amt){showAvToast('💸 Insufficient balance!');return;}
    try {
      const res = await api('/api/aviator/bet', { amount: amt });
      S.me.balance = res.balance;
      var bd2=document.getElementById('avBalDisp');if(bd2)bd2.textContent=parseFloat(S.me.balance).toFixed(2);
      if(slot===2){av.bet2Placed=true;av.bet2Amt=amt;}else{av.betPlaced=true;av.betAmt=amt;}
      if(av.state==='flying')setBtnState(btnId,'cashout',av.mul);else setBtnState(btnId,'waiting');
      showAvToast('✅ Bet ₹'+amt+' placed!');
    } catch(e) { showAvToast('❌ '+e.message); }
  };

  window.avAdjBet=function(elId,delta){var el=document.getElementById(elId);if(!el)return;var v=parseFloat(el.textContent)||1;v=Math.max(1,Math.round((v+delta)*100)/100);el.textContent=v.toFixed(2);};
  window.avSetVal=function(elId,v){var el=document.getElementById(elId);if(el)el.textContent=parseFloat(v).toFixed(2);};

  function showAvToast(msg){var t=document.getElementById('toast');if(!t)return;t.textContent=msg;t.classList.add('show');clearTimeout(t._tid);t._tid=setTimeout(function(){t.classList.remove('show');},2800);}

  var started=false;
  window.initAviatorGame=function(){
    if(!setupCanvas())return;if(stars.length===0)initStars();
    if(!started){started=true;[1.24,3.47,1.02,8.91,1.85,2.31,14.5,1.00,4.22,1.67,22.4,1.13,5.80,1.41,2.09,1.00,11.3,1.77].forEach(function(v){av.history.push(v);});renderChipsBar();gameLoop();waitPhase();}
    if(S.me){var bd=document.getElementById('avBalDisp');if(bd)bd.textContent=parseFloat(S.me.balance).toFixed(2);}
  };
})();
