import express from 'express';
import rateLimit from 'express-rate-limit';
import cors from 'cors';
import Redis from 'ioredis';
import fetch from 'node-fetch';
import dotenv from 'dotenv';
import { translate } from '@vitalets/google-translate-api';

const app = express();
const port = 3000;
const redis = new Redis({ host: process.env.REDIS_HOST, port: process.env.REDIS_PORT });

app.use(express.json());
app.use(cors());
dotenv.config();

app.use(
  rateLimit({
    windowMs: 60 * 1000,
    max: 20,
  })
);

const cacheKey = (text, target) =>
  `translate:${target}:${Buffer.from(text).toString('base64')}`;

async function fallbackTranslate(text, target) {
  const response = await fetch('https://translate.argosopentech.com/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: text, source: 'auto', target, format: 'text' }),
  });
  const data = await response.json();
  return data.translatedText;
}

app.post('/translate', async (req, res) => {
  const { text, targetLanguage } = req.body;

  if (!text || !targetLanguage) {
    return res.status(400).json({ error: 'Invalid input' });
  }

  if (text.length > 1500) {
    return res.status(413).json({ error: 'Text too long' });
  }

  const key = cacheKey(text, targetLanguage);

  const cached = await redis.get(key);
  if (cached) {
    return res.json(JSON.parse(cached));
  }

  try {
    const result = await translate(text, { to: targetLanguage });

    const response = {
      translated: result.text,
      provider: 'google',
    };

    await redis.set(key, JSON.stringify(response), 'EX', 60 * 60 * 24);
    res.json(response);
  } catch (err) {
    console.warn('Google failed, fallback to LibreTranslate');

    const translated = await fallbackTranslate(text, targetLanguage);
    const response = { translated, provider: 'libretranslate' };

    await redis.set(key, JSON.stringify(response), 'EX', 60 * 60 * 6);
    res.json(response);
  }
});

app.listen(port, () => {
  console.log(`API running on port ${port}`);
});
