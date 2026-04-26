// ── STATE ──
let CHANNEL_ID = '', READ_API_KEY = '', INTERVAL = 30000, MAX_POINTS = 20, tempUnit = 'C';
let fetchTimer = null, history = [], swStates = [false, false, false, false], logs = [];
let waveSpeed = 2;

const labels = [], tempData = [], humData = [], moistData = [];

// ── CLOCK ──
setInterval(() => {
  document.getElementById('footer-clock').textContent = new Date().toLocaleTimeString();
}, 1000);

// ── PUSH & SHIFT helper ──
function pushAndShift(arr, val) {
  arr.push(val);
  if (arr.length > MAX_POINTS) arr.shift();
}

// ── GAUGES ──
function setGauge(arcId, txtId, val, max) {
  const pct = Math.min(100, Math.max(0, (val / max) * 100));
  document.getElementById(arcId).style.strokeDashoffset = 141 - (pct / 100) * 141;
  document.getElementById(txtId).textContent = val;
}

// ── DISPLAY UPDATE ──
function updateDisplays(temp, hum, mois) {
  const t = parseFloat(temp), h = parseFloat(hum), m = parseInt(mois);
  const hi = (-8.785 + 1.611 * t + 2.339 * h - 0.146 * t * h - 0.0123 * t * t - 0.0164 * h * h + 0.00221 * t * t * h + 0.000725 * t * h * h - 0.00000358 * t * t * h * h).toFixed(1);

  document.getElementById('m-temp').innerHTML = t.toFixed(1) + '<span class="metric-unit"> °C</span>';
  document.getElementById('m-hum').innerHTML = h.toFixed(1) + '<span class="metric-unit"> %</span>';
  document.getElementById('m-mois').innerHTML = m + '<span class="metric-unit"> %</span>';
  document.getElementById('m-heat').innerHTML = hi + '<span class="metric-unit"> °C</span>';

  document.getElementById('m-temp-sub').textContent = t > 35 ? 'High — above threshold' : t > 28 ? 'Warm — normal' : 'Normal range';
  document.getElementById('m-hum-sub').textContent  = h > 80 ? 'High humidity' : h < 30 ? 'Too dry' : 'Normal range';
  document.getElementById('m-mois-sub').textContent = m < 30 ? 'Dry — pump needed' : m > 80 ? 'Saturated' : 'Optimal range';

  setGauge('g-temp-arc', 'g-temp-txt', t.toFixed(1), 60);
  setGauge('g-hum-arc', 'g-hum-txt', Math.round(h), 100);
  setGauge('g-mois-arc', 'g-mois-txt', m, 100);

  miniConfigs[0].data.push(t);
  miniConfigs[1].data.push(h);
  miniConfigs[2].data.push(m);
  miniConfigs[3].data.push(parseFloat(hi));
  miniConfigs.forEach(c => { if (c.data.length > 60) c.data.shift(); });

  const threshT = parseInt(document.getElementById('thresh-temp-val').textContent);
  const ab = document.getElementById('alertBanner');
  if (t > threshT) {
    ab.classList.remove('hidden');
    document.getElementById('alertMsg').textContent = `Temperature ${t.toFixed(1)}°C exceeds threshold of ${threshT}°C`;
  } else {
    ab.classList.add('hidden');
  }

  checkAutoRules(t, h, m);
}

// ── CHARTS DATA ──
function pushData(temp, hum, mois) {
  const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  pushAndShift(labels, now);
  pushAndShift(tempData, parseFloat(temp.toFixed(1)));
  pushAndShift(humData, parseFloat(hum.toFixed(1)));
  pushAndShift(moistData, mois);
  chartTH.update('active');
  chartM.update('active');
}

// ── AUTO RULES ──
function checkAutoRules(t, h, m) {
  const autoFan  = document.getElementById('auto-fan').classList.contains('on');
  const autoPump = document.getElementById('auto-pump').classList.contains('on');
  const threshT  = parseInt(document.getElementById('thresh-temp-val').textContent);
  const threshM  = parseInt(document.getElementById('thresh-mois-val').textContent);
  if (autoFan  && t > threshT && !swStates[1]) { swStates[1] = true; renderSwitches(); addLog('Auto: Exhaust Fan ON (temp exceeded threshold)', 'warn'); }
  if (autoPump && m < threshM && !swStates[2]) { swStates[2] = true; renderSwitches(); addLog('Auto: Water Pump ON (soil too dry)', 'warn'); }
}

// ── SWITCHES ──
function renderSwitches() {
  [0, 1, 2, 3].forEach(i => {
    const sw = document.getElementById('sw' + i);
    const cs = document.getElementById('cs' + i);
    const cc = document.getElementById('cc' + i);
    if (swStates[i]) {
      sw.classList.add('on'); cs.textContent = 'ON'; cs.className = 'control-status on'; cc.classList.add('active-device');
    } else {
      sw.classList.remove('on'); cs.textContent = 'OFF'; cs.className = 'control-status'; cc.classList.remove('active-device');
    }
  });
}

function toggleCtrl(i) {
  swStates[i] = !swStates[i];
  renderSwitches();
  addLog(['Grow Light', 'Exhaust Fan', 'Water Pump', 'Heater'][i] + ' turned ' + (swStates[i] ? 'ON' : 'OFF'), swStates[i] ? 'success' : 'info');
}

// ── FETCH ──
async function fetchData() {
  if (!CHANNEL_ID || !READ_API_KEY) { setOffline(); return; }
  document.getElementById('refreshRing').classList.add('active');
  try {
    const res = await fetch(`https://api.thingspeak.com/channels/${CHANNEL_ID}/feeds/last.json?api_key=${READ_API_KEY}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const temp = parseFloat(data.field1), hum = parseFloat(data.field2), mois = parseInt(data.field3);
    if (isNaN(temp) || isNaN(hum) || isNaN(mois)) throw new Error('Invalid data');

    updateDisplays(temp, hum, mois);
    pushData(temp, hum, mois);
    addHistory(temp.toFixed(1), hum.toFixed(1), mois);
    updateCorr(); updateAnalytics();
    setOnline();
    const now = new Date().toLocaleTimeString();
    document.getElementById('footer-last').textContent = 'Last fetch: ' + now;
    addLog(`Data received — Temp:${temp.toFixed(1)}°C Hum:${hum.toFixed(1)}% Moist:${mois}%`, 'success');
  } catch (e) {
    setOffline();
    addLog('Fetch failed: ' + e.message, 'error');
  }
  document.getElementById('refreshRing').classList.remove('active');
}

function setOnline() {
  const d = document.getElementById('liveDot'), t = document.getElementById('liveText'), p = document.getElementById('livePill');
  d.className = 'live-dot'; t.className = 'live-text'; t.textContent = 'Live';
  p.style.background = 'rgba(52,211,153,0.12)'; p.style.borderColor = 'rgba(52,211,153,0.25)';
}

function setOffline() {
  const d = document.getElementById('liveDot'), t = document.getElementById('liveText'), p = document.getElementById('livePill');
  d.className = 'live-dot red'; t.className = 'live-text red'; t.textContent = 'Offline';
  p.style.background = 'rgba(248,113,113,0.12)'; p.style.borderColor = 'rgba(248,113,113,0.25)';
}

// ── HISTORY TABLE ──
function addHistory(t, h, m) {
  const time = new Date().toLocaleTimeString();
  history.unshift({ time, t, h, m });
  if (history.length > 100) history.pop();
  document.getElementById('log-count').textContent = history.length + ' entries';
  document.getElementById('footer-count').textContent = history.length + ' readings';
  document.getElementById('historyTable').innerHTML = history.slice(0, 20).map(r =>
    `<tr style="border-bottom:1px solid var(--border)">
      <td style="padding:7px 6px;color:var(--muted)">${r.time}</td>
      <td style="padding:7px 6px;text-align:right;color:#fbbf24">${r.t}°C</td>
      <td style="padding:7px 6px;text-align:right;color:#4f8ef7">${r.h}%</td>
      <td style="padding:7px 6px;text-align:right;color:#34d399">${r.m}%</td>
    </tr>`).join('');
}

// ── LOGS ──
function addLog(msg, type = 'info') {
  const colors = { info: '#4f8ef7', success: '#34d399', warn: '#fbbf24', error: '#f87171' };
  logs.unshift({ time: new Date().toLocaleTimeString(), msg, color: colors[type] });
  if (logs.length > 60) logs.pop();
  renderLogs();
}

function renderLogs() {
  document.getElementById('logList').innerHTML = logs.map(l =>
    `<div class="log-item"><span class="log-dot" style="background:${l.color}"></span><span class="log-time">${l.time}</span><span class="log-msg">${l.msg}</span></div>`
  ).join('');
}

function clearLogs() { logs = []; renderLogs(); }

// ── ANALYTICS ──
function updateCorr() {
  chartCorr.data.datasets[0].data = history.slice(0, MAX_POINTS).map(r => ({ x: parseFloat(r.t), y: parseFloat(r.h) }));
  chartCorr.update();
}

function updateAnalytics() {
  if (!history.length) return;
  const slice = history.slice(0, Math.min(history.length, 12)).reverse();
  chartA.data.labels = slice.map(r => r.time.slice(0, 5));
  chartA.data.datasets[0].data = slice.map(r => parseFloat(r.t));
  chartA.data.datasets[1].data = slice.map(r => parseFloat(r.h));
  chartA.data.datasets[2].data = slice.map(r => r.m);
  chartA.update();

  const temps = history.map(r => parseFloat(r.t));
  const hums  = history.map(r => parseFloat(r.h));
  const moiss = history.map(r => parseInt(r.m));
  const avg   = arr => (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1);

  document.getElementById('avg-temp').textContent = avg(temps) + '°C';
  document.getElementById('avg-hum').textContent  = avg(hums)  + '%';
  document.getElementById('avg-mois').textContent = avg(moiss) + '%';
  document.getElementById('avg-temp-range').textContent = Math.min(...temps).toFixed(1) + ' / ' + Math.max(...temps).toFixed(1) + '°C';
  document.getElementById('avg-hum-range').textContent  = Math.min(...hums).toFixed(1)  + ' / ' + Math.max(...hums).toFixed(1)  + '%';
  document.getElementById('avg-mois-range').textContent = Math.min(...moiss) + ' / ' + Math.max(...moiss) + '%';
}

// ── SETTINGS ──
function saveSettings() {
  CHANNEL_ID   = document.getElementById('s-channel').value.trim();
  READ_API_KEY = document.getElementById('s-rkey').value.trim();
  INTERVAL     = parseInt(document.getElementById('s-interval').value);
  MAX_POINTS   = parseInt(document.getElementById('s-points').value);
  tempUnit     = document.getElementById('s-unit').value;
  if (fetchTimer) clearInterval(fetchTimer);
  if (CHANNEL_ID && READ_API_KEY) {
    fetchData();
    fetchTimer = setInterval(fetchData, INTERVAL);
    addLog('Settings saved. Connected to Channel ' + CHANNEL_ID, 'success');
    document.getElementById('footer-last').textContent = 'Channel: ' + CHANNEL_ID;
  } else {
    addLog('Enter Channel ID and API Key to connect', 'warn');
  }
}

function testConnection() {
  if (!CHANNEL_ID || !READ_API_KEY) { addLog('Enter credentials first', 'warn'); return; }
  addLog('Testing connection...', 'info');
  fetchData();
}

function exportCSV() {
  if (!history.length) { addLog('No data to export', 'warn'); return; }
  const csv = 'Time,Temperature (°C),Humidity (%),Moisture (%)\n' + history.map(r => `${r.time},${r.t},${r.h},${r.m}`).join('\n');
  const a = document.createElement('a');
  a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  a.download = 'esp32_data_' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  addLog('Data exported as CSV', 'success');
}

function clearData() {
  history = []; labels.length = 0; tempData.length = 0; humData.length = 0; moistData.length = 0;
  miniConfigs.forEach(c => c.data = []);
  chartTH.update(); chartM.update();
  chartCorr.data.datasets[0].data = []; chartCorr.update();
  document.getElementById('historyTable').innerHTML = '';
  document.getElementById('log-count').textContent = '0 entries';
  addLog('All local data cleared', 'warn');
}

// ── NAVIGATION ──
function showPage(id, el) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.getElementById('page-' + id).classList.add('active');
  el.classList.add('active');
}

function toggleTheme() { setTheme(document.body.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); }
function setTheme(t) { document.body.setAttribute('data-theme', t); }

// ── INIT ──
addLog('Dashboard ready — enter credentials in Settings to connect', 'info');
