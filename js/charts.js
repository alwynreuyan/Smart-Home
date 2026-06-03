// ── MINI WAVE CANVASES ──
const miniConfigs = [
  { id:'mini-temp', color:'#fbbf24', data:[], phase:0 },
  { id:'mini-hum',  color:'#4f8ef7', data:[], phase:1.2 },
  { id:'mini-mois', color:'#34d399', data:[], phase:2.4 },
  { id:'mini-heat', color:'#a78bfa', data:[], phase:0.8 },
];

function drawMiniWave(cfg, t) {
  const el = document.getElementById(cfg.id);
  if (!el) return;
  const W = el.offsetWidth || 200, H = 36;
  el.width = W; el.height = H;
  const ctx = el.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  const hasData = cfg.data.length > 1;
  ctx.beginPath();
  ctx.moveTo(0, H);

  if (hasData) {
    const pts = cfg.data.slice(-40);
    const mn = Math.min(...pts), mx = Math.max(...pts);
    const range = mx - mn || 1;
    for (let i = 0; i < pts.length; i++) {
      const x = (i / (pts.length - 1)) * W;
      const y = H - 4 - ((pts[i] - mn) / range) * (H - 8);
      const wave = Math.sin(t * 0.05 * waveSpeed + i * 0.4 + cfg.phase) * 2;
      i === 0 ? ctx.moveTo(x, y + wave) : ctx.lineTo(x, y + wave);
    }
  } else {
    for (let x = 0; x <= W; x += 2) {
      const y = H / 2 + Math.sin(t * 0.04 * waveSpeed + x * 0.04 + cfg.phase) * 6;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
  }

  ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, cfg.color + '55');
  grad.addColorStop(1, cfg.color + '08');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  if (hasData) {
    const pts = cfg.data.slice(-40);
    const mn = Math.min(...pts), mx = Math.max(...pts);
    const range = mx - mn || 1;
    for (let i = 0; i < pts.length; i++) {
      const x = (i / (pts.length - 1)) * W;
      const y = H - 4 - ((pts[i] - mn) / range) * (H - 8);
      const wave = Math.sin(t * 0.05 * waveSpeed + i * 0.4 + cfg.phase) * 2;
      i === 0 ? ctx.moveTo(x, y + wave) : ctx.lineTo(x, y + wave);
    }
  } else {
    for (let x = 0; x <= W; x += 2) {
      const y = H / 2 + Math.sin(t * 0.04 * waveSpeed + x * 0.04 + cfg.phase) * 6;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
  }
  ctx.strokeStyle = cfg.color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

let animT = 0;
function animLoop() {
  animT++;
  miniConfigs.forEach(c => drawMiniWave(c, animT));
  requestAnimationFrame(animLoop);
}
animLoop();

// ── CHART.JS SETUP ──
const commonScaleOpts = {
  x: { ticks: { color: '#64748b', maxTicksLimit: 6, font: { size: 10 } }, grid: { color: 'rgba(255,255,255,0.03)' } },
  y: { ticks: { color: '#64748b', font: { size: 10 } }, grid: { color: 'rgba(255,255,255,0.03)' } }
};

const chartTH = new Chart(document.getElementById('chartTempHum'), {
  type: 'line',
  data: {
    labels,
    datasets: [
      { label: 'Temp °C', data: tempData, borderColor: '#fbbf24', backgroundColor: 'rgba(251,191,36,0.07)', borderWidth: 2, pointRadius: 0, tension: 0.5, fill: true },
      { label: 'Humidity %', data: humData, borderColor: '#4f8ef7', backgroundColor: 'rgba(79,142,247,0.07)', borderWidth: 2, pointRadius: 0, tension: 0.5, fill: true }
    ]
  },
  options: { responsive: true, maintainAspectRatio: false, animation: { duration: 600, easing: 'easeInOutQuart' }, plugins: { legend: { display: false } }, scales: commonScaleOpts }
});

const chartM = new Chart(document.getElementById('chartMoisture'), {
  type: 'line',
  data: {
    labels,
    datasets: [
      { label: 'Moisture %', data: moistData, borderColor: '#34d399', backgroundColor: 'rgba(52,211,153,0.08)', borderWidth: 2.5, pointRadius: 0, tension: 0.5, fill: true }
    ]
  },
  options: {
    responsive: true, maintainAspectRatio: false, animation: { duration: 600, easing: 'easeInOutQuart' }, plugins: { legend: { display: false } },
    scales: { x: commonScaleOpts.x, y: { ...commonScaleOpts.y, min: 0, max: 100 } }
  }
});

const chartA = new Chart(document.getElementById('chartAnalytics'), {
  type: 'bar',
  data: {
    labels: [],
    datasets: [
      { label: 'Temp', data: [], backgroundColor: 'rgba(251,191,36,0.75)', borderRadius: 5 },
      { label: 'Humidity', data: [], backgroundColor: 'rgba(79,142,247,0.75)', borderRadius: 5 },
      { label: 'Moisture', data: [], backgroundColor: 'rgba(52,211,153,0.75)', borderRadius: 5 }
    ]
  },
  options: { responsive: true, maintainAspectRatio: false, animation: { duration: 500 }, plugins: { legend: { display: false } }, scales: commonScaleOpts }
});

const chartCorr = new Chart(document.getElementById('chartCorr'), {
  type: 'scatter',
  data: { datasets: [{ label: 'Temp vs Hum', data: [], backgroundColor: 'rgba(79,142,247,0.55)', pointRadius: 5, pointHoverRadius: 7 }] },
  options: {
    responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
    scales: {
      x: { ...commonScaleOpts.x, title: { display: true, text: 'Temperature °C', color: '#64748b', font: { size: 11 } } },
      y: { ...commonScaleOpts.y, title: { display: true, text: 'Humidity %', color: '#64748b', font: { size: 11 } } }
    }
  }
});
