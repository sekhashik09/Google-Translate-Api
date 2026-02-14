import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
// import rateLimit from 'express-rate-limit';
import cors from 'cors';
import Redis from 'ioredis';
import fetch from 'node-fetch';
import { translate } from '@vitalets/google-translate-api';

const app = express();
app.set('trust proxy', 1);

app.use(express.json());
app.use(cors());

const port = process.env.PORT || 3000;

/* ---------------- REDIS ---------------- */

let redis = null;

try {
  redis = new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: Number(process.env.REDIS_PORT || 6379),
    maxRetriesPerRequest: 1,
    lazyConnect: true,
  });

  await redis.connect();
  console.log('Redis connected');
} catch (err) {
  console.warn('Redis unavailable, running without cache');
  redis = null;
}

if (redis) {
  redis.on('error', (err) => {
    console.error('Redis error:', err.message);
  });
}

/* -------------- RATE LIMIT -------------- */

// app.use(
//   rateLimit({
//     windowMs: 60 * 1000,
//     max: 20,
//     standardHeaders: true,
//     legacyHeaders: false,
//   })
// );

/* ---------------- UTILS ---------------- */

const cacheKey = (text, target) =>
  `translate:${target}:${Buffer.from(text).toString('base64')}`;

async function getCache(key) {
  if (!redis) return null;
  try {
    return await redis.get(key);
  } catch {
    return null;
  }
}

async function setCache(key, value, ttl) {
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), 'EX', ttl);
  } catch {}
}

async function fallbackTranslate(text, target) {
  const response = await fetch('https://translate.argosopentech.com/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: text, source: 'auto', target, format: 'text' }),
  });

  if (!response.ok) {
    throw new Error('LibreTranslate failed');
  }

  const data = await response.json();
  return data.translatedText;
}

/* ---------------- ROUTES ---------------- */

app.post('/translate', async (req, res) => {
  const { text, targetLanguage } = req.body;

  if (!text || !targetLanguage) {
    return res.status(400).json({ error: 'Invalid input' });
  }

  if (text.length > 1500) {
    return res.status(413).json({ error: 'Text too long' });
  }

  const key = cacheKey(text, targetLanguage);

  const cached = await getCache(key);
  if (cached) {
    return res.json(JSON.parse(cached));
  }

  try {
    const result = await translate(text, { to: targetLanguage });

    const response = {
      translated: result.text,
      provider: 'google',
    };

    await setCache(key, response, 60 * 60 * 24);
    res.json(response);
  } catch {
    console.warn('Google failed, falling back to LibreTranslate');

    try {
      const translated = await fallbackTranslate(text, targetLanguage);
      const response = { translated, provider: 'libretranslate' };

      await setCache(key, response, 60 * 60 * 6);
      res.json(response);
    } catch {
      res.status(502).json({ error: 'Translation failed' });
    }
  }
});

/* ---------------- START ---------------- */

app.listen(port, () => {
  console.log(`API running on port ${port}`);
});
