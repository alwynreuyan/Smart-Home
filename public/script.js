
const CONFIG = {
  API_PROXY:      'http://localhost:3001/api/chat',
  API_TIMEOUT:    20000,
  MAX_HISTORY:    10,
  RECONNECT_DELAY:2000,
  POLL_INTERVAL:  8000,   
  ESP_TIMEOUT:    4000,  
};

// ─────────────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────────────
const ESP32_PINS    = [2,4,5,12,13,14,15,16,17,18,19,21,22,23,25,26,27,32,33,34,35];
const EMOJI_OPTIONS = ['💡','🌀','💧','🔥','🔌','📺','🎵','❄️','🌡️','🔒','🚿','🍳','💨','🌿','🖥️','📡','🔆','🔋','⚡','🎛️'];

const DEFAULT_RELAYS = [
  {id:'light',  icon:'💡', name:'Light',  desc:'Main lighting', pin:2,  type:'normal', initState:'off'},
  {id:'fan',    icon:'🌀', name:'Fan',    desc:'Ceiling fan',   pin:4,  type:'normal', initState:'off'},
  {id:'pump',   icon:'💧', name:'Pump',   desc:'Water pump',    pin:5,  type:'normal', initState:'off'},
  {id:'heater', icon:'🔥', name:'Heater', desc:'Space heater',  pin:12, type:'normal', initState:'off'},
];

let relays   = JSON.parse(localStorage.getItem('vr_relays')   || 'null') || DEFAULT_RELAYS.map(r => ({...r}));
let states   = {};
let settings = JSON.parse(localStorage.getItem('vr_settings') || 'null') || {
  theme:'cyber', tts:true, ttsRate:1.0, ttsPitch:1.0, ttsVoiceName:'',
  autoConnect:true, continuousVoice:false,
  wakeWords:['hey excell'], wakeEnabled:false, wakeStrictness:2,
};
relays.forEach(r => { states[r.id] = r.initState === 'on'; });

// Voice & AI state
let recognition = null, wakeRecognition = null;
let listening   = false, wakeListening  = false;
let ttsVoice    = null,  modalMode      = 'add', editingRelayId = null;
let selectedPin = null,  selectedEmoji  = '💡', micPermission  = 'unknown';
let isProcessing = false, retryCount = 0;
const MAX_RETRIES = 3;

// Conversation history — roles must be 'user' | 'assistant' (Anthropic format)
let conversationHistory = [];

// Connection state
let isConnected  = false;
let pollTimer    = null;
let pollFailCount = 0;
const POLL_FAIL_MAX = 3;

// ─────────────────────────────────────────────────────
// AUDIO VISUALIZER
// ─────────────────────────────────────────────────────
const canvas = document.getElementById('spectrum-canvas');
const ctx    = canvas ? canvas.getContext('2d') : null;
let audioCtx, analyser, micStream, micSource, ttsAnalyser, ttsAudioCtx;
let spectrumMode = 'idle', animFrame, idlePhase = 0;

function resizeCanvas() {
  if (!canvas) return;
  const wrap = canvas.parentElement;
  canvas.width  = wrap.offsetWidth;
  canvas.height = wrap.offsetHeight;
}
window.addEventListener('resize', resizeCanvas);

function getAccentColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#00d4ff';
}
function getRedColor() {
  return getComputedStyle(document.documentElement).getPropertyValue('--red').trim() || '#ff3b5c';
}

function drawSpectrum() {
  animFrame = requestAnimationFrame(drawSpectrum);
  if (!canvas || !ctx) return;
  resizeCanvas();
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if      (spectrumMode === 'mic' && analyser)    drawBars(analyser,    getRedColor(),    W, H);
  else if (spectrumMode === 'tts' && ttsAnalyser) drawBars(ttsAnalyser, getAccentColor(), W, H);
  else drawIdle(W, H);
}

function drawBars(anal, color, W, H) {
  const data = new Uint8Array(anal.frequencyBinCount);
  anal.getByteFrequencyData(data);
  const barCount = Math.min(80, data.length);
  const barW     = W / barCount;
  const grad     = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, color);
  grad.addColorStop(0.6, color + '99');
  grad.addColorStop(1,   color + '22');
  ctx.fillStyle = grad;
  for (let i = 0; i < barCount; i++) {
    const v  = data[Math.floor(i * data.length / barCount)] / 255;
    const bH = Math.max(2, v * H * 0.95);
    ctx.fillRect(i * barW + 1, H - bH, barW - 2, bH);
    ctx.globalAlpha = 0.15;
    ctx.fillRect(i * barW + 1, H, barW - 2, bH * 0.3);
    ctx.globalAlpha = 1;
  }
}

function drawIdle(W, H) {
  idlePhase += 0.04;
  const accent = getAccentColor();
  for (let i = 0; i < 60; i++) {
    const wave = Math.sin(idlePhase + i * 0.3) * 0.4 + 0.5;
    const bH   = Math.max(2, wave * H * 0.15);
    ctx.fillStyle = accent + Math.floor((0.2 + wave * 0.3) * 255).toString(16).padStart(2, '0');
    ctx.fillRect(i * (W / 60) + 1, H - bH, (W / 60) - 2, bH);
  }
}

async function startMicSpectrum() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  if (!micStream) micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (micSource) micSource.disconnect();
  micSource = audioCtx.createMediaStreamSource(micStream);
  analyser  = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  micSource.connect(analyser);
  spectrumMode = 'mic';
  updateSpectrumBadge();
}

function stopMicSpectrum() {
  if (spectrumMode === 'mic') { spectrumMode = 'idle'; updateSpectrumBadge(); }
}

function startTTSSpectrum() {
  spectrumMode = 'tts';
  updateSpectrumBadge();
  if (!ttsAudioCtx) ttsAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  ttsAnalyser = ttsAudioCtx.createAnalyser();
  ttsAnalyser.fftSize = 256;
  const osc  = ttsAudioCtx.createOscillator();
  const gain = ttsAudioCtx.createGain();
  gain.gain.value = 0;
  osc.connect(gain);
  gain.connect(ttsAnalyser);
  osc.start();
  const sp = ttsAudioCtx.createScriptProcessor(256, 0, 1);
  let phase = 0;
  sp.onaudioprocess = (e) => {
    const out = e.outputBuffer.getChannelData(0);
    phase += 0.1;
    for (let i = 0; i < out.length; i++) {
      out[i] = (Math.sin(phase + i * 0.3) * 0.5 + (Math.random() - 0.5) * 0.3) * 0.6;
    }
  };
  sp.connect(ttsAnalyser);
  window._ttsProc = sp;
  window._ttsOsc  = osc;
}

function stopTTSSpectrum() {
  try { window._ttsProc?.disconnect(); window._ttsOsc?.stop(); } catch {}
  spectrumMode = 'idle';
  updateSpectrumBadge();
}

function updateSpectrumBadge() {
  const badge = document.getElementById('spectrum-badge');
  if (!badge) return;
  badge.className = 'spectrum-mode-badge';
  if      (spectrumMode === 'mic') { badge.textContent = '🔴 MIC'; badge.classList.add('mic-active'); }
  else if (spectrumMode === 'tts') { badge.textContent = '🔵 AI';  badge.classList.add('tts-active'); }
  else badge.textContent = 'IDLE';
}

// ─────────────────────────────────────────────────────
// MIC PERMISSION
// ─────────────────────────────────────────────────────
async function checkMicPermission() {
  if (navigator.permissions) {
    try {
      const perm = await navigator.permissions.query({ name: 'microphone' });
      micPermission = perm.state;
      perm.onchange = () => {
        micPermission = perm.state;
        updatePermBanner();
        if (perm.state === 'granted') initMic();
      };
    } catch { micPermission = 'unknown'; }
  }
  updatePermBanner();
  if (micPermission === 'granted') initMic();
}

async function requestMicPermission() {
  try {
    micStream     = await navigator.mediaDevices.getUserMedia({ audio: true });
    micPermission = 'granted';
    updatePermBanner();
    initMic();
    log('ok', 'Mic granted');
  } catch (e) {
    micPermission = 'denied';
    updatePermBanner();
    log('err', 'Mic denied: ' + e.message);
  }
}

async function initMic() {
  if (!micStream) micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const btn = document.getElementById('mic-btn');
  if (btn) btn.classList.remove('disabled-btn');
  log('info', 'Mic ready');
}

function updatePermBanner() {
  const banner = document.getElementById('perm-banner');
  const ok     = document.getElementById('perm-ok-banner');
  if (!banner || !ok) return;
  if (micPermission === 'granted') {
    banner.classList.remove('visible');
    ok.classList.add('visible');
    setTimeout(() => ok.classList.remove('visible'), 4000);
  } else if (micPermission === 'denied') {
    banner.querySelector('.perm-banner-text').textContent = '🚫 Mic denied. Check Chrome Settings → Site Settings.';
    banner.classList.add('visible');
  } else {
    banner.classList.add('visible');
  }
}

// ─────────────────────────────────────────────────────
// INIT
// ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  // Migrate old single wakeWord to array
  if (typeof settings.wakeWord === 'string' && !settings.wakeWords) {
    settings.wakeWords = [settings.wakeWord];
    delete settings.wakeWord;
    saveSettings();
  }

  applyTheme(settings.theme);
  syncSettingsUI();
  populateVoices();
  if (window.speechSynthesis) window.speechSynthesis.addEventListener('voiceschanged', populateVoices);
  checkMicPermission();

  buildRelayCards();
  buildQuickChips();
  updateStatsRow();

  startClock();
  resizeCanvas();
  drawSpectrum();

  // IP input — reconnect when user changes IP and presses Enter
  const ipInput = document.getElementById('ip-input');
  if (ipInput) {
    ipInput.addEventListener('change', () => {
      stopPolling();
      setConnDot(false);
      if (settings.autoConnect) checkConnection();
    });
  }

  if (settings.autoConnect) checkConnection();

  if (settings.wakeEnabled) startWakeWordListening();
});

function startClock() {
  const el = document.getElementById('topbar-time');
  if (!el) return;
  const tick = () => el.textContent = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  tick();
  setInterval(tick, 1000);
}

function updateStatsRow() {
  const el = id => document.getElementById(id);
  if (el('stat-active')) el('stat-active').textContent = Object.values(states).filter(Boolean).length;
  if (el('stat-total'))  el('stat-total').textContent  = relays.length;

  const connDot = el('conn-dot');
  const online  = connDot ? connDot.classList.contains('ok') : false;
  if (el('stat-conn'))    { el('stat-conn').textContent = online ? '✓' : '—'; el('stat-conn').className = 'stat-value ' + (online ? 'green' : 'accent'); }
  if (el('stat-conn-sub')) el('stat-conn-sub').textContent = online ? 'connected' : 'offline';

  if (el('stat-wake')) {
    if (settings.wakeEnabled) {
      el('stat-wake').textContent = 'ON'; el('stat-wake').className = 'stat-value green';
      if (el('stat-wake-sub')) el('stat-wake-sub').textContent = 'active';
    } else {
      el('stat-wake').textContent = 'OFF'; el('stat-wake').className = 'stat-value'; el('stat-wake').style.color = 'var(--yellow)';
      if (el('stat-wake-sub')) el('stat-wake-sub').textContent = 'disabled';
    }
  }
}

function applyTheme(name) {
  settings.theme = name;
  document.documentElement.dataset.theme = name === 'cyber' ? '' : name;
  document.querySelectorAll('.theme-swatch').forEach(s => s.classList.toggle('active', s.dataset.theme === name));
  saveSettings();
}

function getIP() {
  const el = document.getElementById('ip-input');
  return el ? el.value.trim() : '10.228.3.150';
}

// ─────────────────────────────────────────────────────
// CONNECTION  (fixed)
// ─────────────────────────────────────────────────────

/** Central dot/label updater — single source of truth */
function setConnDot(online) {
  isConnected = online;
  const dot   = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');
  if (dot)   dot.className    = 'conn-dot' + (online ? ' ok' : ' err');
  if (label) label.textContent = online ? 'Connected' : 'Offline';
  updateStatsRow();
}

/**
 * Probe the ESP32.
 * Returns true on success, false on any failure.
 * Classifies errors so CORS problems show a useful message.
 */
async function checkConnection() {
  const ip    = getIP();
  const dot   = document.getElementById('conn-dot');
  const label = document.getElementById('conn-label');

  // Visual: connecting state
  if (dot)   dot.className    = 'conn-dot';
  if (label) label.textContent = 'Connecting…';
  isConnected = false;

  if (!ip) {
    setConnDot(false);
    log('err', 'No IP address set');
    return false;
  }

  try {
    const controller = new AbortController();
    const timer      = setTimeout(() => controller.abort(), CONFIG.ESP_TIMEOUT);

    const r = await fetch(`http://${ip}/status`, {
      signal: controller.signal,
      // No custom headers — keeps it a simple request, avoiding CORS preflight
    });
    clearTimeout(timer);

    if (!r.ok) throw new Error(`HTTP ${r.status}`);

    const data = await r.json();

    // Sync relay states from ESP32 response
    relays.forEach(rel => {
      if (data[rel.id] !== undefined) states[rel.id] = data[rel.id];
    });
    updateUI();
    setConnDot(true);
    pollFailCount = 0;
    log('info', `Connected → ${ip}`);

    // Only sync config after a successful connection
    syncConfigToESP32();
    startPolling();
    return true;

  } catch (err) {
    setConnDot(false);
    stopPolling();

    // Classify the error for a useful log message
    if (err.name === 'AbortError') {
      log('err', `Timeout — ESP32 at ${ip} did not respond in ${CONFIG.ESP_TIMEOUT / 1000}s`);
    } else if (err.message.includes('NetworkError') || err.message.includes('Failed to fetch')) {
      log('err', `Cannot reach ${ip} — check: (1) same WiFi network, (2) correct IP, (3) ESP32 is powered on`);
    } else if (err.message.includes('CORS') || err.message.includes('blocked')) {
      log('err', `CORS error — your ESP32 firmware must send: Access-Control-Allow-Origin: *`);
    } else {
      // Don't log routine "offline" noise as errors — just info
      console.warn(`ESP32 unreachable (${ip}):`, err.message);
    }
    return false;
  }
}

// ─────────────────────────────────────────────────────
// POLLING — keeps UI in sync with physical relay state
// ─────────────────────────────────────────────────────
function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    const ip = getIP();
    if (!ip) return;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 3000);
      const r = await fetch(`http://${ip}/status`, { signal: controller.signal });
      clearTimeout(t);
      if (!r.ok) throw new Error('bad status');
      const data = await r.json();
      relays.forEach(rel => {
        if (data[rel.id] !== undefined) states[rel.id] = data[rel.id];
      });
      updateUI();
      pollFailCount = 0;
      if (!isConnected) setConnDot(true);
    } catch {
      pollFailCount++;
      if (pollFailCount >= POLL_FAIL_MAX) {
        setConnDot(false);
        stopPolling();
        log('err', 'Lost connection to ESP32 — polling stopped. Click PING to retry.');
      }
    }
  }, CONFIG.POLL_INTERVAL);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

// ─────────────────────────────────────────────────────
// SEND SINGLE COMMAND  (fixed error handling)
// ─────────────────────────────────────────────────────
async function sendCmd(device, action) {
  const ip  = getIP();
  const url = `http://${ip}/cmd?device=${encodeURIComponent(device)}&action=${encodeURIComponent(action)}`;
  setStatus(`Sending → ${device} ${action}…`, 'info');

  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), CONFIG.ESP_TIMEOUT);
    const r = await fetch(url, { signal: controller.signal });
    clearTimeout(t);

    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();

    if (data.ok) {
      if (device === 'all') {
        const on = action === 'on' ? true : action === 'off' ? false : null;
        relays.forEach(rel => { states[rel.id] = on !== null ? on : !states[rel.id]; });
      } else {
        states[device] = data.state ?? (action === 'on');
      }
      updateUI();
      const msg = `${device.toUpperCase()} turned ${action.toUpperCase()}`;
      setStatus(`✓ ${msg}`, 'ok');
      log('ok', `${device} → ${action}`);
      // Caller handles speak/showAIResponse to avoid double-speak from AI flow
      return { ok: true, msg };
    } else {
      const errMsg = data.error || 'ESP32 rejected command';
      setStatus(errMsg, 'err');
      log('err', errMsg);
      return { ok: false, msg: errMsg };
    }
  } catch (e) {
    const errMsg = e.name === 'AbortError' ? 'ESP32 timeout' : 'ESP32 unreachable';
    setStatus(errMsg, 'err');
    log('err', `${errMsg}: ${e.message}`);
    // If we were connected, mark as lost
    if (isConnected) {
      setConnDot(false);
      stopPolling();
    }
    return { ok: false, msg: errMsg };
  }
}

// ─────────────────────────────────────────────────────
// SEND BATCH COMMANDS
// ─────────────────────────────────────────────────────
async function sendBatch(commands) {
  if (!commands || commands.length === 0) return;
  if (commands.length === 1) return sendCmd(commands[0].device, commands[0].action);

  const ip  = getIP();
  const url = `http://${ip}/cmd/batch`;
  setStatus(`Sending batch (${commands.length} relays)…`, 'info');

  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), CONFIG.ESP_TIMEOUT);
    const r = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(commands),
      signal:  controller.signal,
    });
    clearTimeout(t);

    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();

    if (data.ok) {
      (data.results || []).forEach(res => {
        if (res.ok && res.device !== 'all') states[res.device] = res.state;
      });
      commands.forEach(cmd => {
        if (cmd.device === 'all') {
          const on = cmd.action === 'on' ? true : cmd.action === 'off' ? false : null;
          relays.forEach(rel => { states[rel.id] = on !== null ? on : !states[rel.id]; });
        }
      });
      updateUI();
      setStatus(`✓ Batch: ${commands.length} relay(s) updated`, 'ok');
      log('ok', `Batch: ${commands.length} relay(s)`);
    } else {
      throw new Error('Batch endpoint returned ok:false');
    }
  } catch (e) {
    // Graceful fallback: send one-by-one
    log('err', `Batch failed (${e.message}), falling back to sequential`);
    for (const cmd of commands) await sendCmd(cmd.device, cmd.action);
  }
}

// ─────────────────────────────────────────────────────
// UI UPDATE
// ─────────────────────────────────────────────────────
function updateUI() {
  relays.forEach(r => {
    const on   = states[r.id];
    const card = document.getElementById('card-' + r.id);
    if (!card) return;
    card.classList.toggle('on', on);
    const lbl  = document.getElementById('state-label-' + r.id);
    const tlbl = document.getElementById('toggle-lbl-'  + r.id);
    const chk  = document.getElementById('toggle-'      + r.id);
    if (lbl)  lbl.textContent  = on ? 'ACTIVE'  : 'STANDBY';
    if (tlbl) tlbl.textContent = on ? 'ON' : 'OFF';
    if (chk)  chk.checked      = on;
  });
  updateStatsRow();
}

// ─────────────────────────────────────────────────────
// SCENES
// ─────────────────────────────────────────────────────
function runScene(name) {
  const scenes = {
    morning: { light: true,  fan: true,  heater: false },
    night:   { light: false, fan: false, heater: false },
    work:    { light: true,  fan: true,  heater: false },
    relax:   { light: true,  fan: false, heater: true  },
  };
  const s = scenes[name];
  if (!s) return;

  const commands = [];
  relays.forEach(r => {
    if (s[r.id] !== undefined) {
      commands.push({ device: r.id, action: s[r.id] ? 'on' : 'off' });
      states[r.id] = s[r.id];
    }
  });
  updateUI();
  log('info', `Scene: ${name}`);
  setStatus(`Scene → ${name}`, 'ok');
  const msg = `${name} scene activated.`;
  speakResponse(msg);
  showAIResponse(`🌟 Scene "${name}" activated.`);
  sendBatch(commands);
}

// ─────────────────────────────────────────────────────
// AI PROCESSING  (fixed: roles, double-speak, retry)
// ─────────────────────────────────────────────────────
async function processWithAI(userInput) {
  if (isProcessing) { setStatus('Still processing…', 'info'); return; }
  isProcessing = true;
  retryCount   = 0;
  setStatus('Excell is thinking…', 'info');

  // Add to history with correct Anthropic role names
  addToHistory('user', userInput);

  await _doAIRequest(userInput);
}

async function _doAIRequest(userInput) {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), CONFIG.API_TIMEOUT);

    const response = await fetch(CONFIG.API_PROXY, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: userInput,
        // Send history EXCLUDING the message we just added (it's sent as `message`)
        history: conversationHistory.slice(0, -1).slice(-CONFIG.MAX_HISTORY * 2),
        devices: relays.map(r => ({ id: r.id, name: r.name })),
        states,
      }),
      signal: controller.signal,
    });
    clearTimeout(t);

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new Error(errBody.error || `Proxy error: ${response.status}`);
    }

    const data = await response.json();

    // ── Dispatch action ──────────────────────────────
    let actionMsg = null;
    if (data.action) {
      actionMsg = await _dispatchAction(data.action);
    }

    // ── Show AI text response ─────────────────────────
    // Use the AI response text if provided, otherwise fall back to action confirmation
    const replyText = data.response || actionMsg || 'Done.';
    showAIResponse(replyText);
    speakResponse(replyText);                 // speak ONCE — only here
    addToHistory('assistant', replyText);     // 'assistant' not 'model' — fixes history on turn 2+

    retryCount = 0;
    setStatus('Ready', '');

  } catch (err) {
    const isNetwork = err.name === 'AbortError' || err.message.toLowerCase().includes('fetch');
    if (isNetwork && retryCount < MAX_RETRIES) {
      retryCount++;
      setStatus(`Retrying… (${retryCount}/${MAX_RETRIES})`, 'info');
      log('err', `Proxy unreachable, retrying (${retryCount}): ${err.message}`);
      setTimeout(() => _doAIRequest(userInput), CONFIG.RECONNECT_DELAY * retryCount);
      return;   // don't fall through to finally
    }

    // Non-retryable or exhausted retries
    const fallback = isNetwork
      ? `Can't reach the AI server — is "node server.js" running on port 3001?`
      : `AI error: ${err.message}`;
    setStatus('Error', 'err');
    showAIResponse(fallback);
    speakResponse(fallback);
    log('err', `AI: ${err.message}`);
    retryCount = 0;
  } finally {
    isProcessing = false;
  }
}

/** Dispatch a single action from the AI response. Returns a short confirmation string. */
async function _dispatchAction(action) {
  switch (action.type) {
    case 'control_relay': {
      const { device, action: act } = action.params;
      const result = await sendCmd(device, act);
      return result.ok
        ? `${device.toUpperCase()} turned ${act.toUpperCase()}.`
        : `Failed to control ${device}: ${result.msg}`;
    }
    case 'control_relays': {
      await sendBatch(action.params.commands);
      return `${action.params.commands.length} relay(s) updated.`;
    }
    case 'run_scene': {
      runScene(action.params.scene);
      return `Scene "${action.params.scene}" activated.`;
    }
    default:
      log('err', `Unknown AI action type: ${action.type}`);
      return null;
  }
}

function addToHistory(role, content) {
  // role must be 'user' or 'assistant'
  conversationHistory.push({ role, content });
  if (conversationHistory.length > CONFIG.MAX_HISTORY * 2) {
    conversationHistory = conversationHistory.slice(-CONFIG.MAX_HISTORY * 2);
  }
}

// ─────────────────────────────────────────────────────
// TEXT / VOICE COMMANDS
// ─────────────────────────────────────────────────────
function sendTextCommand() {
  const input = document.getElementById('text-cmd-input');
  const text  = input ? input.value.trim() : '';
  if (!text) return;
  const tBox = document.getElementById('transcript-display-text');
  if (tBox) tBox.textContent = text;
  log('text-cmd', `Text: "${text}"`);
  setStatus(`Command: "${text}"`, 'info');
  processWithAI(text);
  if (input) input.value = '';
}

function toggleListening() {
  if (micPermission === 'denied') {
    alert('Mic access denied. Check Chrome Settings → Site Settings → Microphone.');
    return;
  }
  if (micPermission === 'unknown') {
    requestMicPermission().then(() => { if (micPermission === 'granted') toggleListening(); });
    return;
  }
  if (listening) stopListening();
  else {
    if (wakeListening) stopWakeWordListening();
    startCommandMode();
  }
}

function stopListening() {
  listening = false;
  const btn = document.getElementById('mic-btn');
  const dot = document.getElementById('mic-live-dot');
  const lbl = document.getElementById('mic-label');
  if (btn) btn.classList.remove('listening');
  if (dot) dot.classList.remove('active');
  stopMicSpectrum();
  if (recognition) { try { recognition.stop(); } catch {} recognition = null; }
  const statusEl = document.getElementById('status-text');
  if (statusEl && statusEl.textContent.startsWith('Listening')) setStatus('Ready', '');
  const tBox = document.getElementById('transcript-display-text');
  if (tBox) tBox.classList.remove('interim');
  if (settings.wakeEnabled && !wakeListening) {
    setTimeout(startWakeWordListening, 400);
    if (lbl) lbl.textContent = 'WAKE WORD ACTIVE';
  } else if (!settings.wakeEnabled) {
    if (lbl) lbl.textContent = 'TAP TO SPEAK';
  }
}

// ─────────────────────────────────────────────────────
// WAKE WORD
// ─────────────────────────────────────────────────────
function startWakeWordListening() {
  if (wakeListening || listening) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { log('err', 'Speech API not supported — use Chrome'); return; }

  wakeRecognition = new SR();
  wakeRecognition.continuous      = true;
  wakeRecognition.interimResults  = true;
  wakeRecognition.lang            = 'en-US';
  wakeRecognition.maxAlternatives = 5;

  wakeRecognition.onstart = () => {
    wakeListening = true;
    const lbl    = document.getElementById('mic-label');
    const btn    = document.getElementById('mic-btn');
    const banner = document.getElementById('wake-banner');
    if (lbl)    lbl.textContent = '👂 WAKE WORD ACTIVE';
    if (btn)    { btn.classList.remove('listening'); btn.classList.add('wake-standby'); }
    if (banner) banner.classList.add('visible');
  };

  wakeRecognition.onresult = (e) => {
    if (listening) return;
    const words      = settings.wakeWords || [];
    const strictness = settings.wakeStrictness || 2;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      for (let j = 0; j < e.results[i].length; j++) {
        const t       = e.results[i][j].transcript.toLowerCase().trim();
        const matched = words.some(w => {
          if (strictness === 3) return t === w;
          if (strictness === 2) return t.includes(w);
          if (strictness === 1) return t.includes(w.split(' ')[0]);
          return false;
        });
        if (matched) { log('wake', `Detected: "${t}"`); onWakeDetected(); return; }
      }
    }
  };

  wakeRecognition.onerror = (e) => {
    wakeListening = false;
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      log('err', 'Mic blocked — check browser permissions'); return;
    }
    if (settings.wakeEnabled && !listening) setTimeout(startWakeWordListening, 1000);
  };

  wakeRecognition.onend = () => {
    wakeListening = false;
    if (settings.wakeEnabled && !listening) setTimeout(startWakeWordListening, 300);
  };

  try { wakeRecognition.start(); }
  catch (e) { wakeListening = false; log('err', 'Wake start failed: ' + e.message); }
}

function stopWakeWordListening() {
  wakeListening = false;
  if (wakeRecognition) { try { wakeRecognition.stop(); } catch {} wakeRecognition = null; }
  const banner = document.getElementById('wake-banner');
  const btn    = document.getElementById('mic-btn');
  const lbl    = document.getElementById('mic-label');
  if (banner) banner.classList.remove('visible');
  if (btn)    btn.classList.remove('wake-standby');
  if (!listening && lbl) lbl.textContent = 'TAP TO SPEAK';
}

function onWakeDetected() {
  if (wakeRecognition) {
    wakeRecognition.onend    = null;
    wakeRecognition.onresult = null;
    wakeRecognition.onerror  = null;
    try { wakeRecognition.abort(); } catch {}
    wakeRecognition = null;
  }
  wakeListening = false;
  const banner = document.getElementById('wake-banner');
  const tBox   = document.getElementById('transcript-display-text');
  if (banner) banner.classList.remove('visible');
  if (tBox)   tBox.textContent = '👂 Speak your command…';
  log('wake', '✅ Wake word detected — entering command mode');
  setStatus('🎙 Speak your command…', 'ok');
  speakResponse('Yes?');
  setTimeout(startCommandMode, 600);
}

function startCommandMode() {
  if (listening) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;

  recognition = new SR();
  recognition.continuous      = false;
  recognition.interimResults  = true;
  recognition.lang            = 'en-US';
  recognition.maxAlternatives = 3;

  listening = true;

  const btn  = document.getElementById('mic-btn');
  const lbl  = document.getElementById('mic-label');
  const dot  = document.getElementById('mic-live-dot');
  const tBox = document.getElementById('transcript-display-text');

  if (btn)  { btn.classList.remove('wake-standby'); btn.classList.add('listening'); }
  if (lbl)  lbl.textContent  = '🎙 LISTENING…';
  if (dot)  dot.classList.add('active');
  if (tBox) tBox.textContent = '…';

  startMicSpectrum();
  setStatus('Listening for command…', 'info');

  let finalSent   = false;
  let silenceTimer = null;

  recognition.onresult = (e) => {
    let interim = '', final = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) final += t;
      else interim += t;
    }
    const display = (final || interim).toLowerCase().trim();
    if (tBox) { tBox.textContent = `"${display}"`; tBox.classList.toggle('interim', !final); }
    clearTimeout(silenceTimer);
    if (final && !finalSent) {
      finalSent = true;
      processWithAI(final.toLowerCase().trim());
      return;
    }
    if (interim && !finalSent) {
      silenceTimer = setTimeout(() => {
        if (!finalSent && interim.trim().length > 1) {
          finalSent = true;
          try { recognition.stop(); } catch {}
          processWithAI(interim.toLowerCase().trim());
        }
      }, 1500);
    }
  };

  recognition.onerror = (e) => {
    clearTimeout(silenceTimer);
    if (e.error !== 'aborted' && e.error !== 'no-speech') {
      log('err', `Recognition error: ${e.error}`);
      setStatus(`Error: ${e.error}`, 'err');
    }
    listening = false;
    stopMicSpectrum();
    resetToWake();
  };

  recognition.onend = () => {
    clearTimeout(silenceTimer);
    listening = false;
    if (dot)  dot.classList.remove('active');
    if (tBox) tBox.classList.remove('interim');
    stopMicSpectrum();
    resetToWake();
  };

  try { recognition.start(); }
  catch (e) {
    listening = false;
    stopMicSpectrum();
    log('err', 'Command mode start failed: ' + e.message);
    resetToWake();
  }
}

function resetToWake() {
  listening = false;
  const btn  = document.getElementById('mic-btn');
  const dot  = document.getElementById('mic-live-dot');
  const lbl  = document.getElementById('mic-label');
  const tBox = document.getElementById('transcript-display-text');
  if (btn)  btn.classList.remove('listening');
  if (dot)  dot.classList.remove('active');
  stopMicSpectrum();
  if (settings.wakeEnabled) {
    setTimeout(startWakeWordListening, 400);
    if (lbl) lbl.textContent = 'WAKE WORD ACTIVE';
  } else {
    if (lbl) lbl.textContent = 'TAP TO SPEAK';
  }
  if (tBox) tBox.classList.remove('interim');
}

// ─────────────────────────────────────────────────────
// TTS
// ─────────────────────────────────────────────────────
function populateVoices() {
  const voices = window.speechSynthesis?.getVoices() || [];
  const select = document.getElementById('voice-select-list');
  if (!select) return;
  select.innerHTML = '';
  voices.filter(v => v.lang.startsWith('en')).forEach(v => {
    const chip = document.createElement('span');
    chip.className = 'voice-chip' + (settings.ttsVoiceName === v.name ? ' active' : '');
    chip.textContent = v.name.replace('Google ', '').replace('Microsoft ', '').split(' ')[0];
    chip.onclick = () => {
      ttsVoice = v; settings.ttsVoiceName = v.name; saveSettings();
      document.querySelectorAll('.voice-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      speakResponse(`Voice: ${v.name.split(' ')[0]}`);
    };
    select.appendChild(chip);
    if (v.name === settings.ttsVoiceName) ttsVoice = v;
  });
}

function speakResponse(text) {
  if (!settings.tts || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(text);
  if (ttsVoice) utt.voice = ttsVoice;
  utt.rate  = parseFloat(settings.ttsRate)  || 1.0;
  utt.pitch = parseFloat(settings.ttsPitch) || 1.0;
  const respEl = document.getElementById('ai-response-text');
  utt.onstart = () => { if (respEl) respEl.classList.add('speaking');    startTTSSpectrum(); };
  utt.onend   = () => { if (respEl) respEl.classList.remove('speaking'); stopTTSSpectrum();  };
  utt.onerror = () => { if (respEl) respEl.classList.remove('speaking'); stopTTSSpectrum();  };
  window.speechSynthesis.speak(utt);
}

function stopSpeaking() {
  window.speechSynthesis?.cancel();
  const respEl = document.getElementById('ai-response-text');
  if (respEl) respEl.classList.remove('speaking');
  stopTTSSpectrum();
}

function testSpeech() { speakResponse('Excell AI is ready.'); }

// ─────────────────────────────────────────────────────
// SETTINGS
// ─────────────────────────────────────────────────────
function openSettings() {
  document.getElementById('settings-overlay')?.classList.add('open');
  document.getElementById('settings-drawer')?.classList.add('open');
}

function closeSettings() {
  document.getElementById('settings-overlay')?.classList.remove('open');
  document.getElementById('settings-drawer')?.classList.remove('open');
}

function syncSettingsUI() {
  const el = id => document.getElementById(id);
  if (el('tts-toggle-setting'))  el('tts-toggle-setting').checked   = settings.tts;
  if (el('continuous-voice'))    el('continuous-voice').checked     = settings.continuousVoice;
  if (el('tts-rate'))            el('tts-rate').value               = settings.ttsRate;
  if (el('tts-pitch'))           el('tts-pitch').value              = settings.ttsPitch;
  if (el('auto-connect'))        el('auto-connect').checked         = settings.autoConnect;
  if (el('wake-toggle-setting')) el('wake-toggle-setting').checked  = settings.wakeEnabled;
  if (el('wake-strictness'))     el('wake-strictness').value        = settings.wakeStrictness || 2;
  if (el('strictness-label'))    el('strictness-label').textContent = ['', 'LOOSE', 'MEDIUM', 'STRICT'][settings.wakeStrictness || 2];
  if (el('wake-status-chip')) {
    el('wake-status-chip').textContent = settings.wakeEnabled ? 'ACTIVE' : 'OFF';
    el('wake-status-chip').classList.toggle('active', settings.wakeEnabled);
  }
  renderWakeTags();
}

function onTTSToggle(v)         { settings.tts = v; if (!v) stopSpeaking(); saveSettings(); }
function onRateChange(v)        { settings.ttsRate  = parseFloat(v); saveSettings(); }
function onPitchChange(v)       { settings.ttsPitch = parseFloat(v); saveSettings(); }
function onAutoConnectToggle(v) { settings.autoConnect = v; saveSettings(); }
function onContinuousToggle(v)  { settings.continuousVoice = v; if (!v && listening) stopListening(); saveSettings(); }

function onWakeToggle(v) {
  settings.wakeEnabled = v;
  saveSettings();
  if (v) startWakeWordListening(); else stopWakeWordListening();
  updateStatsRow();
  syncSettingsUI();
}

function onStrictnessChange(v) {
  settings.wakeStrictness = parseInt(v);
  const label = document.getElementById('strictness-label');
  if (label) label.textContent = ['', 'LOOSE', 'MEDIUM', 'STRICT'][settings.wakeStrictness];
  saveSettings();
}

function addWakeWord() {
  const input = document.getElementById('wake-word-input');
  const val   = input ? input.value.trim().toLowerCase() : '';
  if (!val) return;
  if (!Array.isArray(settings.wakeWords)) settings.wakeWords = [];
  if (settings.wakeWords.includes(val)) { log('info', `"${val}" already exists`); return; }
  settings.wakeWords.push(val);
  saveSettings();
  if (input) input.value = '';
  renderWakeTags();
  updateWakeBanner();
  updateStatsRow();
  log('info', `Wake word added: "${val}"`);
  if (settings.wakeEnabled) { stopWakeWordListening(); setTimeout(startWakeWordListening, 300); }
}

function removeWakeWord(idx) {
  if (!Array.isArray(settings.wakeWords)) return;
  const removed = settings.wakeWords.splice(idx, 1);
  saveSettings();
  renderWakeTags();
  updateWakeBanner();
  log('info', `Wake word removed: "${removed[0]}"`);
  if (settings.wakeEnabled) { stopWakeWordListening(); setTimeout(startWakeWordListening, 300); }
}

function renderWakeTags() {
  const list  = document.getElementById('wake-tags-list');
  if (!list) return;
  const words = settings.wakeWords || [];
  if (words.length === 0) { list.innerHTML = '<span class="wake-tags-empty">No wake words yet.</span>'; return; }
  list.innerHTML = words.map((w, i) =>
    `<span class="wake-tag">${escHtml(w)}<button class="wake-tag-remove" data-idx="${i}" title="Remove">✕</button></span>`
  ).join('');
}

function updateWakeBanner() {
  const display = document.getElementById('wake-word-display');
  if (display) display.textContent = (settings.wakeWords || []).join(' / ') || 'none';
}

function saveRelays()   { localStorage.setItem('vr_relays',   JSON.stringify(relays));   }
function saveSettings() { localStorage.setItem('vr_settings', JSON.stringify(settings)); }

function setStatus(msg, cls) {
  const el = document.getElementById('status-text');
  if (el) { el.textContent = msg; el.className = cls || ''; }
}

function showAIResponse(msg) {
  log('ai', msg.substring(0, 100) + (msg.length > 100 ? '…' : ''));
  const el = document.getElementById('ai-response-text');
  if (el) el.textContent = msg;
}

function log(type, msg) {
  const box = document.getElementById('log-box');
  if (!box) return;
  const ts    = new Date().toTimeString().slice(0, 8);
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `<span class="ts">[${ts}]</span><span class="msg">${escHtml(msg)}</span>`;
  box.appendChild(entry);
  box.scrollTop = box.scrollHeight;
}

function clearLog() {
  const box = document.getElementById('log-box');
  if (box) box.innerHTML = '';
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ─────────────────────────────────────────────────────
// MODAL & RELAY CRUD
// ─────────────────────────────────────────────────────
function openAddModal() {
  modalMode = 'add'; editingRelayId = null; selectedPin = null; selectedEmoji = '💡';
  prepModal('➕ ADD NEW RELAY', 'SAVE RELAY');
}

function openEditModal(id) {
  const r = relays.find(x => x.id === id);
  if (!r) return;
  modalMode = 'edit'; editingRelayId = id; selectedPin = r.pin; selectedEmoji = r.icon;
  prepModal('✏ EDIT RELAY', 'UPDATE', r);
}

function prepModal(title, btnText, r = null) {
  const g = id => document.getElementById(id);
  if (g('modal-title'))    g('modal-title').textContent    = title;
  if (g('modal-save-btn')) g('modal-save-btn').textContent = btnText;
  if (g('modal-name'))     g('modal-name').value           = r?.name      || '';
  if (g('modal-desc'))     g('modal-desc').value           = r?.desc      || '';
  if (g('modal-type'))     g('modal-type').value           = r?.type      || 'normal';
  if (g('modal-init'))     g('modal-init').value           = r?.initState || 'off';
  if (g('modal-error'))    g('modal-error').classList.remove('visible');
  if (g('pin-error'))      g('pin-error').classList.remove('visible');
  buildPinGrid(r?.pin);
  buildEmojiPicker(r?.icon || '💡');
  g('relay-modal')?.classList.add('open');
}

function closeRelayModal() {
  document.getElementById('relay-modal')?.classList.remove('open');
}

function buildPinGrid(cur) {
  const grid = document.getElementById('pin-grid');
  if (!grid) return;
  const used = relays.map(r => r.pin).filter(p => p !== undefined);
  grid.innerHTML = ESP32_PINS.map(p => {
    const usedPin = used.includes(p) && p !== cur;
    const sel     = p === cur || p === selectedPin;
    return `<div class="pin-opt ${usedPin ? 'used' : ''} ${sel ? 'selected' : ''}" data-pin="${p}" data-used="${usedPin}">GPIO<br>${p}</div>`;
  }).join('');
}

function selectPin(p) {
  selectedPin = p;
  buildPinGrid(p);
  document.getElementById('pin-error')?.classList.remove('visible');
}

function buildEmojiPicker(cur) {
  const picker = document.getElementById('modal-emoji-picker');
  if (!picker) return;
  selectedEmoji = cur || '💡';
  picker.innerHTML = EMOJI_OPTIONS.map(e =>
    `<span class="emoji-opt ${e === selectedEmoji ? 'selected' : ''}" data-emoji="${e}">${e}</span>`
  ).join('');
}

function selectEmoji(e) {
  selectedEmoji = e;
  document.querySelectorAll('#modal-emoji-picker .emoji-opt').forEach(el => el.classList.toggle('selected', el.textContent === e));
}

function saveRelay() {
  const g    = id => document.getElementById(id);
  const name = g('modal-name') ? g('modal-name').value.trim() : '';
  const desc = g('modal-desc') ? g('modal-desc').value.trim() : '';
  const type = g('modal-type') ? g('modal-type').value : 'normal';
  const init = g('modal-init') ? g('modal-init').value : 'off';

  g('modal-error')?.classList.remove('visible');
  g('pin-error')?.classList.remove('visible');
  g('modal-name')?.classList.remove('error');

  if (!name) {
    g('modal-name')?.classList.add('error');
    if (g('modal-error')) { g('modal-error').textContent = 'Name required.'; g('modal-error').classList.add('visible'); }
    return;
  }
  if (selectedPin === null) { g('pin-error')?.classList.add('visible'); return; }

  const id = name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');

  if (modalMode === 'add') {
    if (relays.some(r => r.id === id)) {
      if (g('modal-error')) { g('modal-error').textContent = 'A relay with this name already exists.'; g('modal-error').classList.add('visible'); }
      return;
    }
    relays.push({ id, icon: selectedEmoji, name, desc, pin: selectedPin, type, initState: init });
    states[id] = init === 'on';
    log('info', `Added: ${name}`);
    showAIResponse(`Added ${name}`);
    speakResponse(`Created ${name}`);
  } else {
    const idx = relays.findIndex(r => r.id === editingRelayId);
    if (idx === -1) return;
    const newId = name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
    const prev  = states[editingRelayId];
    if (newId !== editingRelayId) {
      if (relays.some((r, i) => r.id === newId && i !== idx)) {
        if (g('modal-error')) { g('modal-error').textContent = 'A relay with this name already exists.'; g('modal-error').classList.add('visible'); }
        return;
      }
      delete states[editingRelayId];
      states[newId] = prev;
    }
    relays[idx] = { id: newId, icon: selectedEmoji, name, desc, pin: selectedPin, type, initState: init };
    log('info', `Updated: ${name}`);
    showAIResponse(`Updated ${name}`);
  }

  saveRelays();
  buildRelayCards();
  updateStatsRow();
  closeRelayModal();

  // Only sync if connected
  if (isConnected) syncConfigToESP32();
}

function confirmDeleteRelay(id) {
  const r = relays.find(x => x.id === id);
  if (!r) return;
  if (!confirm(`Delete "${r.name}"?`)) return;
  relays = relays.filter(x => x.id !== id);
  delete states[id];
  saveRelays();
  buildRelayCards();
  updateStatsRow();
  log('info', `Deleted: ${r.name}`);
  showAIResponse(`Deleted ${r.name}`);
  if (isConnected) syncConfigToESP32();
}

// ─────────────────────────────────────────────────────
// BUILD RELAY CARDS
// ─────────────────────────────────────────────────────
function buildRelayCards() {
  const grid = document.getElementById('relays-grid');
  if (!grid) return;

  grid.innerHTML = relays.map(r => {
    const isOn = states[r.id];
    return `
    <div class="relay-card ${isOn ? 'on' : ''}" id="card-${r.id}">
      <div class="relay-top">
        <div>
          <div class="relay-name">${escHtml(r.name)}</div>
          <div class="relay-desc">${escHtml(r.desc || '')}</div>
          <div class="relay-pin-badge">GPIO ${r.pin}</div>
        </div>
        <div class="relay-icon-wrap">${r.icon}</div>
      </div>
      <div class="relay-state">
        <div class="relay-state-dot"></div>
        <span id="state-label-${r.id}">${isOn ? 'ACTIVE' : 'STANDBY'}</span>
      </div>
      <div class="toggle-wrap">
        <label class="toggle">
          <input type="checkbox" id="toggle-${r.id}" ${isOn ? 'checked' : ''} data-toggle-id="${r.id}">
          <div class="toggle-track"></div>
          <div class="toggle-thumb"></div>
        </label>
        <span class="toggle-label" id="toggle-lbl-${r.id}">${isOn ? 'ON' : 'OFF'}</span>
      </div>
      <div class="relay-btns">
        <button class="rbtn on"  data-action="on"     data-id="${r.id}">ON</button>
        <button class="rbtn off" data-action="off"    data-id="${r.id}">OFF</button>
        <button class="rbtn"     data-action="toggle" data-id="${r.id}">TOGGLE</button>
      </div>
      <div class="relay-actions">
        <button class="relay-action-btn"        data-action="edit"   data-id="${r.id}">✏ EDIT</button>
        <button class="relay-action-btn danger" data-action="delete" data-id="${r.id}">🗑 DELETE</button>
      </div>
    </div>`;
  }).join('') + `
    <div class="relay-card add-card">
      <div class="add-card-inner" data-action="add">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
        <span>ADD RELAY</span>
      </div>
    </div>`;

  buildQuickChips();
}

function buildQuickChips() {
  const container = document.getElementById('quick-chips');
  if (!container) return;
  const extra = [
    { l: 'all on',  cmd: 'all',         state: 'on'  },
    { l: 'all off', cmd: 'all',         state: 'off' },
    { l: 'refresh', cmd: '__refresh__', state: ''    },
  ];
  const chips = relays.flatMap(r => [
    { l: `${r.name.toLowerCase()} on`,  cmd: r.id, state: 'on'  },
    { l: `${r.name.toLowerCase()} off`, cmd: r.id, state: 'off' },
  ]);
  container.innerHTML = [...chips, ...extra].map(c =>
    `<span class="chip" data-chip-cmd="${escHtml(c.cmd)}" data-chip-state="${escHtml(c.state)}">${escHtml(c.l)}</span>`
  ).join('');
}

function onToggle(id, checked) {
  sendCmd(id, checked ? 'on' : 'off').then(result => {
    if (result?.ok) {
      const msg = `${id.toUpperCase()} turned ${checked ? 'ON' : 'OFF'}`;
      speakResponse(msg);
      showAIResponse(msg);
    }
  });
}

// ─────────────────────────────────────────────────────
// SYNC CONFIG TO ESP32  (only when connected)
// ─────────────────────────────────────────────────────
async function syncConfigToESP32(retries = 3) {
  const ip = getIP();
  if (!ip || !isConnected) return;   // ← gate: skip if offline
  if (relays.length === 0) { log('err', 'No relays to sync'); return; }

  const payload = relays.map(r => ({ id: r.id, pin: parseInt(r.pin) }));
  log('info', `Syncing ${relays.length} relay(s) to ESP32…`);

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(`http://${ip}/config`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
        signal:  controller.signal,
      });
      clearTimeout(t);

      if (response.ok) {
        const data = await response.json();
        log('ok', `✅ Config synced — ESP32 loaded ${data.count} relay(s)`);
        setStatus(`Config synced (${data.count} relays)`, 'ok');
        return;
      } else {
        log('err', `ESP32 rejected config (attempt ${attempt}/${retries}): HTTP ${response.status}`);
      }
    } catch (err) {
      log('err', `Sync failed (attempt ${attempt}/${retries}): ${err.message}`);
      if (attempt < retries) await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  setStatus('Config sync failed — check connection', 'err');
}

// ─────────────────────────────────────────────────────
// RADIO
// ─────────────────────────────────────────────────────
let radioPlayer = new Audio();

function playRadio() {
  const sel = document.getElementById('radio-station-select');
  if (!sel || sel.selectedIndex === 0) return;
  radioPlayer.src = sel.value;
  radioPlayer.play().catch(e => log('err', 'Radio play failed: ' + e.message));
  document.getElementById('radio-now-playing').textContent = sel.options[sel.selectedIndex].text;
  log('radio', 'Now playing: ' + sel.options[sel.selectedIndex].text);
}

function pauseRadio() {
  radioPlayer.pause();
  const el = document.getElementById('radio-now-playing');
  if (el) el.textContent = '–';
}

function nextRadioStation() {
  const sel = document.getElementById('radio-station-select');
  if (!sel) return;
  let idx = sel.selectedIndex + 1;
  if (idx >= sel.options.length) idx = 1;
  sel.selectedIndex = idx;
  playRadio();
}

// ─────────────────────────────────────────────────────
// WINDOW EXPORTS
// ─────────────────────────────────────────────────────
window.sendTextCommand      = sendTextCommand;
window.sendCmd              = sendCmd;
window.sendBatch            = sendBatch;
window.runScene             = runScene;
window.toggleListening      = toggleListening;
window.openSettings         = openSettings;
window.closeSettings        = closeSettings;
window.openAddModal         = openAddModal;
window.openEditModal        = openEditModal;
window.closeRelayModal      = closeRelayModal;
window.selectPin            = selectPin;
window.selectEmoji          = selectEmoji;
window.saveRelay            = saveRelay;
window.confirmDeleteRelay   = confirmDeleteRelay;
window.onToggle             = onToggle;
window.checkConnection      = checkConnection;
window.requestMicPermission = requestMicPermission;
window.stopSpeaking         = stopSpeaking;
window.testSpeech           = testSpeech;
window.onTTSToggle          = onTTSToggle;
window.onRateChange         = onRateChange;
window.onPitchChange        = onPitchChange;
window.onAutoConnectToggle  = onAutoConnectToggle;
window.onContinuousToggle   = onContinuousToggle;
window.onWakeToggle         = onWakeToggle;
window.onStrictnessChange   = onStrictnessChange;   // was missing
window.addWakeWord          = addWakeWord;
window.removeWakeWord       = removeWakeWord;
window.clearLog             = clearLog;
window.applyTheme           = applyTheme;
window.syncConfigToESP32    = syncConfigToESP32;
window.playRadio            = playRadio;
window.pauseRadio           = pauseRadio;
window.nextRadioStation     = nextRadioStation;

// ─────────────────────────────────────────────────────
// EVENT WIRING  (delegation — no inline onclick needed)
// ─────────────────────────────────────────────────────
(function () {
  function on(id, event, fn) {
    const el = document.getElementById(id);
    if (el) el.addEventListener(event, fn);
  }
  function onAll(sel, event, fn) {
    document.querySelectorAll(sel).forEach(el => el.addEventListener(event, fn));
  }

  function init() {
    on('nav-voice',           'click', () => document.getElementById('voice-panel')?.scrollIntoView({ behavior: 'smooth' }));
    on('nav-add-relay',       'click', () => openAddModal());
    on('nav-settings',        'click', () => openSettings());
    on('btn-topbar-settings', 'click', () => openSettings());
    on('btn-ping',            'click', () => checkConnection());
    on('mic-btn',             'click', () => toggleListening());
    on('btn-perm-grant',      'click', () => requestMicPermission());
    on('btn-text-send',       'click', () => sendTextCommand());
    on('btn-tts-stop',        'click', () => stopSpeaking());
    on('btn-tts-test',        'click', () => testSpeech());
    on('btn-clear-log',       'click', () => clearLog());
    on('btn-modal-close',     'click', () => closeRelayModal());
    on('btn-modal-cancel',    'click', () => closeRelayModal());
    on('modal-save-btn',      'click', () => saveRelay());
    on('settings-overlay',    'click', () => closeSettings());
    on('btn-settings-close',  'click', () => closeSettings());
    on('btn-save-wake-word',  'click', () => addWakeWord());
    on('btn-test-conn',       'click', () => checkConnection());
    on('btn-reset-relays',    'click', () => {
      if (confirm('Reset all relays to defaults?')) { localStorage.removeItem('vr_relays'); location.reload(); }
    });

    on('text-cmd-input',      'keydown', e => { if (e.key === 'Enter') sendTextCommand(); });
    on('wake-word-input',     'keydown', e => { if (e.key === 'Enter') addWakeWord(); });
    on('wake-strictness',     'input',   function () { onStrictnessChange(this.value); });
    on('wake-toggle-setting', 'change',  function () { onWakeToggle(this.checked); });
    on('tts-toggle-setting',  'change',  function () { onTTSToggle(this.checked); });
    on('continuous-voice',    'change',  function () { onContinuousToggle(this.checked); });
    on('auto-connect',        'change',  function () { onAutoConnectToggle(this.checked); });
    on('tts-rate',            'input',   function () { onRateChange(this.value); });
    on('tts-pitch',           'input',   function () { onPitchChange(this.value); });

    on('wake-tags-list', 'click', function (e) {
      const btn = e.target.closest('.wake-tag-remove');
      if (btn) removeWakeWord(parseInt(btn.dataset.idx));
    });

    on('radio-play-btn',  'click', () => playRadio());
    on('radio-pause-btn', 'click', () => pauseRadio());
    on('radio-next-btn',  'click', () => nextRadioStation());

    onAll('.scene-btn[data-scene]',    'click', function () { runScene(this.dataset.scene); });
    onAll('.all-btn[data-cmd]',        'click', function () {
      const result_promise = sendCmd(this.dataset.cmd, this.dataset.state);
      result_promise.then(r => { if (r?.ok) { speakResponse(r.msg); showAIResponse(r.msg); } });
    });
    onAll('.theme-swatch[data-theme]', 'click', function () { applyTheme(this.dataset.theme); });

    // Relay card delegation
    const grid = document.getElementById('relays-grid');
    if (grid) {
      grid.addEventListener('click', function (e) {
        const btn    = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        const id     = btn.dataset.id;
        if (action === 'on' || action === 'off' || action === 'toggle') {
          sendCmd(id, action).then(r => { if (r?.ok) { speakResponse(r.msg); showAIResponse(r.msg); } });
        }
        if (action === 'edit')   openEditModal(id);
        if (action === 'delete') confirmDeleteRelay(id);
        if (action === 'add')    openAddModal();
      });
      grid.addEventListener('change', function (e) {
        const chk = e.target.closest('[data-toggle-id]');
        if (chk) onToggle(chk.dataset.toggleId, chk.checked);
      });
    }

    on('pin-grid', 'click', function (e) {
      const opt = e.target.closest('.pin-opt');
      if (!opt || opt.dataset.used === 'true') return;
      selectPin(Number(opt.dataset.pin));
    });

    on('modal-emoji-picker', 'click', function (e) {
      const opt = e.target.closest('.emoji-opt');
      if (!opt) return;
      selectEmoji(opt.dataset.emoji);
    });

    on('quick-chips', 'click', function (e) {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const cmd   = chip.dataset.chipCmd;
      const state = chip.dataset.chipState;
      if (cmd === '__refresh__') checkConnection();
      else sendCmd(cmd, state).then(r => { if (r?.ok) { speakResponse(r.msg); showAIResponse(r.msg); } });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();