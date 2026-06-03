require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');

// For Node < 18 support
let fetchFn = global.fetch;
if (!fetchFn) {
  fetchFn = (...args) =>
    import('node-fetch').then(({ default: fetch }) => fetch(...args));
}

const app = express();
const PORT = process.env.PORT || 3001;

// ─────────────────────────────────────────────────────
// GROQ CONFIG
// ─────────────────────────────────────────────────────
const API_KEY = process.env.GROQ_API_KEY;
const AUTH_TOKEN = process.env.AUTH_TOKEN;
const MODEL = 'llama-3.1-8b-instant';

if (!API_KEY) {
  console.error('❌ CRITICAL: GROQ_API_KEY missing in .env');
  process.exit(1);
}

// ─────────────────────────────────────────────────────
// GLOBAL ERROR HANDLERS
// ─────────────────────────────────────────────────────
process.on('unhandledRejection', err => {
  console.error('❌ Unhandled Rejection:', err);
});

process.on('uncaughtException', err => {
  console.error('❌ Uncaught Exception:', err);
});

// ─────────────────────────────────────────────────────
// SECURITY
// ─────────────────────────────────────────────────────
app.use(
  helmet({
    hsts: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
 upgradeInsecureRequests: null, 
        scriptSrc: [
          "'self'",
          "'unsafe-inline'",
          "'unsafe-eval'"
        ],

        styleSrc: [
          "'self'",
          "'unsafe-inline'",
          'https://fonts.googleapis.com'
        ],

        fontSrc: [
          "'self'",
          'https://fonts.gstatic.com',
          'data:'
        ],

        connectSrc: [
          "'self'",
          'https://api.groq.com',
          'http://localhost:*',
          'ws://localhost:*',
          'http://192.\.0.102',
          'http://192.168.0.102:80',
          'http://10.228.3.150',   
          'http://10.228.3.150:80',
          'http://*.local'
          
        ],

        imgSrc: [
          "'self'",
          'data:',
          'https:'
        ],
      },
    },
  })
);

// ─────────────────────────────────────────────────────
// CORS
// ─────────────────────────────────────────────────────
app.use(
  cors({
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

// ─────────────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many requests, please slow down.',
  },
});

app.use('/api/', apiLimiter);

// ─────────────────────────────────────────────────────
// AUTH
// ─────────────────────────────────────────────────────
const authenticate = (req, res, next) => {
  if (!AUTH_TOKEN) return next();

  const authHeader = req.headers.authorization;

  if (authHeader === `Bearer ${AUTH_TOKEN}`) {
    return next();
  }

  return res.status(401).json({
    error: 'Unauthorized',
  });
};

// ─────────────────────────────────────────────────────
// STATIC FILES
// ─────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ─────────────────────────────────────────────────────
// HEALTH CHECK
// ─────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    model: MODEL,
    timestamp: new Date().toISOString(),
  });
});

// ─────────────────────────────────────────────────────
// CHAT API
// ─────────────────────────────────────────────────────
app.post('/api/chat', authenticate, async (req, res) => {
  try {
    const {
      message,
      history = [],
      devices = [],
      states = {},
    } = req.body;

    if (!message || typeof message !== 'string') {
      return res.status(400).json({ error: 'Invalid message' });
    }
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "upgrade-insecure-requests");
  next();
});
    // ---------- LOCAL FALLBACK for "all" commands ----------
    const msgLower = message.toLowerCase().trim();
    const ESP32_IP = process.env.ESP32_IP || '10.228.3.150';
    if (msgLower.includes('all on') || msgLower.includes('turn on all')) {
      try {
        await fetchFn('http://${ESP32_IP}/cmd?device=all&action=on');
        return res.json({
          action: { type: 'control_relay', params: { device: 'all', action: 'on' } },
          response: 'All relays turned on.',
        });
      } catch {
        return res.json({
          action: null,
          response: 'I understood but could not reach the ESP32.',
        });
      }
    }
    if (msgLower.includes('all off') || msgLower.includes('turn off all')) {
      try {
        await fetchFn('http://192.168.0.102/cmd?device=all&action=off');
        return res.json({
          action: { type: 'control_relay', params: { device: 'all', action: 'off' } },
          response: 'All relays turned off.',
        });
      } catch {
        return res.json({
          action: null,
          response: 'I understood but could not reach the ESP32.',
        });
      }
    }

    // ---------- DEVICE LIST FOR PROMPT ----------
    const deviceList = devices
      .map(
        d =>
          `- ${d.name} (id: "${d.id}", currently: ${
            states[d.id] ? 'ON' : 'OFF'
          })`
      )
      .join('\n');

    const allDevicesList = `${deviceList}\n- All relays (id: "all")`;

    const systemPrompt = `
You are Excell AI, a smart home assistant controlling ESP32 relays.

Available devices:
${allDevicesList || '- No devices configured'}

You MUST respond with VALID JSON ONLY.

Allowed formats:

1. Control ONE relay:
{
  "action": {
    "type": "control_relay",
    "params": {
      "device": "<device_id>",
      "action": "on|off|toggle"
    }
  },
  "response": "Human readable message"
}

2. Control MULTIPLE relays at once (use when user says "and"):
{
  "action": {
    "type": "control_relays",
    "params": {
      "commands": [
        {"device": "light", "action": "on"},
        {"device": "fan", "action": "off"}
      ]
    }
  },
  "response": "Human readable message"
}

3. Run a scene:
{
  "action": {
    "type": "run_scene",
    "params": {
      "scene": "morning|night|work|relax"
    }
  },
  "response": "Human readable message"
}

4. No action (conversation only):
{
  "action": null,
  "response": "Human readable message"
}
`;

    // ---------- BUILD GROQ REQUEST ----------
    const safeHistory = Array.isArray(history)
      ? history
          .map(m => {
            if (!m || typeof m !== 'object' || !m.content) return null;
            let role = String(m.role || '').toLowerCase();
            if (role === 'model' || role === 'bot') role = 'assistant';
            return { role: role, content: String(m.content) };
          })
          .filter(m => m && ['user', 'assistant'].includes(m.role))
      : [];

    const groqBody = {
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        ...safeHistory,
        { role: 'user', content: message },
      ],
      temperature: 0,
      max_tokens: 512,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    const groqRes = await fetchFn(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify(groqBody),
        signal: controller.signal,
      }
    );

    clearTimeout(timeout);

    if (groqRes.status === 401 || groqRes.status === 403) {
      return res.status(401).json({ error: 'Invalid Groq API key.' });
    }

    if (!groqRes.ok) {
      let errData = {};
      try { errData = await groqRes.json(); } catch {}
      console.error('❌ Groq Error:', errData);
      if (groqRes.status === 429) {
        return res.json({
          action: null,
          response: 'Too many requests right now. Please wait.',
        });
      }
      return res.status(502).json({
        error: 'AI model error',
        details: errData,
      });
    }

    const groqData = await groqRes.json();
    const rawText = groqData?.choices?.[0]?.message?.content || '';

    const cleaned = rawText
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/g, '')
      .trim();

    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return res.json({
        action: null,
        response: cleaned || 'I could not understand that.',
      });
    }

    // ---------- FORWARD ACTIONS TO ESP32 ----------
    if (parsed.action) {
      const { type, params } = parsed.action;

      if (type === 'control_relay') {
        const { device, action } = params;
        try {
          const espUrl = `http://192.168.0.102/cmd?device=${device}&action=${action}`;
          console.log(`Sending single cmd to ESP32: ${espUrl}`);
          const espController = new AbortController();
          const espTimeout = setTimeout(() => espController.abort(), 3000);
          const espRes = await fetchFn(espUrl, { signal: espController.signal });
          clearTimeout(espTimeout);
          if (!espRes.ok) {
            console.warn('ESP32 returned an error:', espRes.status);
            parsed.response = `I tried to turn ${action} the device, but the ESP32 responded with an error.`;
          }
        } catch (espError) {
          console.error('Failed to connect to ESP32:', espError);
          parsed.response = `I understood but couldn't reach the ESP32.`;
        }
      } else if (type === 'control_relays') {
        const { commands } = params;
        try {
          const espUrl = `http://192.168.0.102/cmd/batch`;
          console.log(`Sending batch to ESP32:`, commands);
          const espController = new AbortController();
          const espTimeout = setTimeout(() => espController.abort(), 3000);
          const espRes = await fetchFn(espUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(commands),
            signal: espController.signal,
          });
          clearTimeout(espTimeout);
          if (!espRes.ok) {
            console.warn('ESP32 batch returned an error:', espRes.status);
            parsed.response = `I tried to control multiple devices, but the ESP32 responded with an error.`;
          }
        } catch (espError) {
          console.error('Failed to connect to ESP32 for batch:', espError);
          parsed.response = `I understood but couldn't reach the ESP32.`;
        }
      }
    }

    // ---------- SEND FINAL RESPONSE ----------
    return res.json({
      action: parsed.action || null,
      response: parsed.response || 'Done.',
    });

  } catch (error) {
    console.error('❌ Server Error:', error);

    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'AI request timed out.' });
    }

    return res.status(500).json({ error: 'Internal server error' });
  }
});
// ─────────────────────────────────────────────────────
// FALLBACK ROUTE
// ─────────────────────────────────────────────────────
app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({
      error: 'Not found',
    });
  }

  res.sendFile(
    path.join(__dirname, 'public', 'index.html')
  );
});

// ─────────────────────────────────────────────────────
// START SERVER
// ─────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ Excell AI running`);
  console.log(`🌐 http://localhost:${PORT}`);
  console.log(`🤖 Model: ${MODEL}`);
  console.log(
    `🔑 API key: ${API_KEY ? 'loaded' : 'missing'}`
  );
});