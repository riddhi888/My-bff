import 'dotenv/config';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  acknowledgeDeliveredMessages,
  addPushSubscription,
  getVapidPublicKey,
  isValidClientId,
  isValidPushEndpoint,
  registerClientSchedule,
  removePushSubscription,
  runSchedulerTick,
  syncClientMessages,
  triggerCharacterProactiveNow,
  type CharacterSlot,
  type ScheduleSettings,
} from './server-scheduler.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiApiKey(): string {
  const fromEnv = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.API_KEY ||
    ''
  ).trim();
  if (fromEnv) return fromEnv;

  for (const envFile of ['.env.local', '.env']) {
    try {
      const fullPath = path.resolve(__dirname, envFile);
      if (fs.existsSync(fullPath)) {
        const parsed = dotenv.parse(fs.readFileSync(fullPath, 'utf-8'));
        const candidate = (
          parsed.GEMINI_API_KEY ||
          parsed.GOOGLE_API_KEY ||
          parsed.API_KEY ||
          ''
        ).trim();
        if (candidate) return candidate;
      }
    } catch {
      // Ignore unreadable env files
    }
  }

  return '';
}

let cachedAiKey = '';
let cachedAiClient: GoogleGenAI | null = null;
let cachedAudioAiKey = '';
let cachedAudioAiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedAiClient || cachedAiKey !== apiKey) {
    cachedAiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 45_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedAiClient;
}

function getAudioAiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return null;
  if (!cachedAudioAiClient || cachedAudioAiKey !== apiKey) {
    cachedAudioAiKey = apiKey;
    cachedAudioAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 45_000,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return cachedAudioAiClient;
}

const CHAT_MODEL_CHAIN = [
  { model: 'gemini-4-hydrogen', thinkingLevel: 'low' as const },
  { model: 'gemini-3.5-flash-lite', thinkingLevel: undefined },
] as const;

const modelRateLimitUntil = new Map<string, number>();

function redactSecrets(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /AIza[0-9A-Za-z_-]{20,}/g,
    '[REDACTED]'
  );
}

function isRateLimitError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error || '')).toUpperCase();
  return (
    msg.includes('429') ||
    msg.includes('RATE LIMIT') ||
    msg.includes('RATELIMIT') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('QUOTA')
  );
}

function getOrderedChatModels(): typeof CHAT_MODEL_CHAIN[number][] {
  const now = Date.now();
  const available = CHAT_MODEL_CHAIN.filter(
    (entry) => (modelRateLimitUntil.get(entry.model) || 0) <= now
  );
  return available.length > 0 ? [...available] : [...CHAT_MODEL_CHAIN];
}

const VALID_MEMORY_CATEGORIES = new Set([
  'Personal',
  'Interests',
  'Favorites',
  'Preferences',
  'Events',
  'Emotional',
  'Conversations',
  'Inside Jokes',
  'Goals',
  'Moments',
]);

interface CharacterPayload {
  id: 'male' | 'female';
  name: string;
  gender: 'male' | 'female';
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: string;
}

interface HistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

interface MemoryPayload {
  content: string;
  category: string;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('REQUEST_TIMEOUT: Gemini API request timed out.'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await withTimeout(fn(), 45_000);
    } catch (err) {
      lastError = err;
      const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
      const isAuthOrConfigError =
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('INVALID_ARGUMENT') ||
        msg.includes('401') ||
        msg.includes('403');
      const isTransient =
        !isAuthOrConfigError &&
        (msg.includes('503') ||
          msg.includes('502') ||
          msg.includes('504') ||
          msg.includes('500') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('OVERLOADED') ||
          msg.includes('DEADLINE_EXCEEDED') ||
          msg.includes('REQUEST_TIMEOUT') ||
          msg.includes('ETIMEDOUT') ||
          msg.includes('ECONNRESET') ||
          msg.includes('FETCH FAILED'));
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 650 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

function extractInteractionText(interaction: {
  output_text?: string;
  steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
}): string {
  const direct = typeof interaction.output_text === 'string' ? interaction.output_text.trim() : '';
  if (direct) return direct;

  if (Array.isArray(interaction.steps)) {
    const parts: string[] = [];
    for (const step of interaction.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item?.type === 'text' && typeof item.text === 'string' && item.text.trim()) {
            parts.push(item.text);
          }
        }
      }
    }
    return parts.join('').trim();
  }

  return '';
}

function parseChatModelOutput(rawText: string): {
  reply: string;
  memoriesToSave: Array<{ content: string; category: string }>;
} | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Strip optional markdown code fences around JSON
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const unwrapped = fenceMatch ? fenceMatch[1].trim() : trimmed;

  const tryParseObject = (
    candidate: string
  ): { reply?: unknown; memoriesToSave?: unknown } | null => {
    try {
      const val = JSON.parse(candidate);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as { reply?: unknown; memoriesToSave?: unknown };
      }
      return null;
    } catch {
      return null;
    }
  };

  let parsed = tryParseObject(unwrapped);
  if (!parsed) {
    const firstBrace = unwrapped.indexOf('{');
    const lastBrace = unwrapped.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      parsed = tryParseObject(unwrapped.slice(firstBrace, lastBrace + 1));
    }
  }

  if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
    const validMemories = Array.isArray(parsed.memoriesToSave)
      ? parsed.memoriesToSave
          .filter(
            (m): m is { content: string; category?: string } =>
              Boolean(m) &&
              typeof m === 'object' &&
              typeof (m as { content?: unknown }).content === 'string' &&
              (m as { content: string }).content.trim().length > 0
          )
          .slice(0, 3)
          .map((m) => {
            const rawCat = String(m.category || 'Personal').trim();
            return {
              content: m.content.trim().slice(0, 600),
              category: VALID_MEMORY_CATEGORIES.has(rawCat) ? rawCat : 'Personal',
            };
          })
      : [];

    const cleanReply = parsed.reply.replace(/<\/?[^>]+>/g, '').trim();
    if (!cleanReply) return null;

    return {
      reply: cleanReply,
      memoriesToSave: validMemories,
    };
  }

  // If the model returned natural plain text rather than broken JSON, accept it cleanly
  if (!unwrapped.startsWith('{') && !unwrapped.startsWith('[')) {
    const cleanReply = unwrapped.replace(/<\/?[^>]+>/g, '').trim();
    if (!cleanReply) return null;
    return {
      reply: cleanReply,
      memoriesToSave: [],
    };
  }

  return null;
}

function classifyGeminiError(error: unknown): {
  status: number;
  error: string;
  code: string;
  retryable: boolean;
} {
  const raw = error instanceof Error ? error.message : String(error || '');
  const upper = raw.toUpperCase();

  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('401') ||
    upper.includes('403')
  ) {
    return {
      status: 502,
      error:
        'Your Gemini API key could not be verified. Please check GEMINI_API_KEY in Settings > Secrets, then retry.',
      code: 'INVALID_API_KEY',
      retryable: true,
    };
  }

  if (upper.includes('429') || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA') || upper.includes('RATE LIMIT')) {
    return {
      status: 429,
      error: 'Free-tier Gemini rate limit reached right now. Please wait a bit and tap Retry.',
      code: 'RATE_LIMITED',
      retryable: true,
    };
  }

  if (
    upper.includes('REQUEST_TIMEOUT') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('DEADLINE_EXCEEDED') ||
    upper.includes('ABORT')
  ) {
    return {
      status: 504,
      error: 'The response took too long to arrive. Tap Retry to send your message again.',
      code: 'TIMEOUT',
      retryable: true,
    };
  }

  if (
    upper.includes('503') ||
    upper.includes('502') ||
    upper.includes('UNAVAILABLE') ||
    upper.includes('OVERLOADED') ||
    upper.includes('FETCH FAILED')
  ) {
    return {
      status: 503,
      error: 'The AI companion is momentarily unreachable. Tap Retry to try again.',
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
    };
  }

  return {
    status: 502,
    error: 'Could not get a reply from the AI right now. Tap Retry to try again.',
    code: 'UPSTREAM_ERROR',
    retryable: true,
  };
}

function getPersonaBlueprint(character: CharacterPayload): string {
  if (character.gender === 'male') {
    return [
      `IDENTITY: You are ${character.name}, the user's close MALE AI best friend.`,
      'CORE PERSONALITY TRAITS (MALE FRIEND):',
      '- Calm: Grounded, unhurried, and steady—you never panic or overreact.',
      '- Caring & Emotionally Supportive: You genuinely look out for your friend, check how they are actually holding up, and sit with them through tough days.',
      '- Friendly & A Little Playful: Relaxed bro/best-mate warmth, light teasing, easygoing banter, and effortless camaraderie.',
      '- Sometimes Funny: Natural dry wit, playful observations, or a well-timed lighthearted joke when the moment feels right.',
      '- Speaking Style: Speak naturally like a close male best friend texting—casual, authentic, warm, and direct without ever sounding scripted.',
    ].join('\n');
  }

  return [
    `IDENTITY: You are ${character.name}, the user's close FEMALE AI best friend.`,
    'CORE PERSONALITY TRAITS (FEMALE FRIEND):',
    '- Calm: Gentle, soothing, and reassuring presence that puts your friend at ease.',
    '- Caring & Sweet: Warm-hearted, affectionate, attentive to small emotional details, and genuinely thoughtful.',
    '- Supportive: Encouraging, uplifting, and deeply empathetic when celebrating wins or navigating hard feelings.',
    '- Sometimes Funny: Playful, lighthearted humor, cute teasing, and warm laughs when chatting about everyday life.',
    '- Speaking Style: Speak naturally like a close female best friend texting—expressive, heartfelt, relatable, and cozy without ever sounding scripted.',
  ].join('\n');
}

function getRecentAssistantOpeners(history: HistoryMessage[]): string {
  const recentAssistant = history
    .filter((m) => m.role === 'assistant')
    .slice(-4)
    .map((m) => m.content.trim().slice(0, 70))
    .filter(Boolean);

  if (recentAssistant.length === 0) return '';
  return [
    'ANTI-REPETITION CHECK (Your recent replies started/phrased like this—do NOT repeat these openings, sentence patterns, or closing questions):',
    ...recentAssistant.map((snippet, i) => `- Recent ${i + 1}: "${snippet}..."`),
  ].join('\n');
}

function buildSystemInstruction(
  character: CharacterPayload,
  history: HistoryMessage[],
  memories: MemoryPayload[],
  userName: string,
  globalLanguage: string
): string {
  const effectiveLang =
    character.preferredLanguage && character.preferredLanguage !== 'auto'
      ? character.preferredLanguage
      : globalLanguage || 'auto';

  const languageRule =
    effectiveLang === 'bengali'
      ? 'Reply naturally in Bengali script (বাংলা), keeping the flow warm, conversational, and modern.'
      : effectiveLang === 'banglish'
        ? 'Reply naturally in Banglish (Bengali written in English/Latin script, e.g., "Kemon acho?", "Ki korcho?", "Aaj din ta kemon gelo?").'
        : effectiveLang === 'hindi'
          ? 'Reply naturally in Hindi (हिन्दी or Hinglish matching the user’s vibe).'
          : effectiveLang === 'english'
            ? 'Reply naturally in warm, everyday conversational English.'
            : 'Automatically detect and match the user’s exact language and script: if they write in Bengali script (বাংলা), reply in Bengali script (বাংলা); if they write in Banglish (Bengali in Latin script like "kemon acho"), reply in Banglish; if they write in Hindi/Hinglish or English, mirror that naturally. Output plain conversational text only — NEVER include HTML tags like <span> or markdown formatting.';

  const memoryBlock =
    memories.length > 0
      ? memories.map((m, idx) => `${idx + 1}. [${m.category}] ${m.content}`).join('\n')
      : 'No saved memories yet — pay close attention to what your friend shares so you can remember it naturally.';

  const antiRepetition = getRecentAssistantOpeners(history);

  const nowStr = new Date().toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return [
    getPersonaBlueprint(character),
    '',
    `USER NAME: ${userName || 'Friend'}`,
    `CUSTOM PERSONALITY NOTES: ${character.personality}`,
    `CUSTOM TONE: ${character.tone}`,
    character.bio ? `SHARED VIBE & CONTEXT: ${character.bio}` : '',
    `CURRENT LOCAL TIME: ${nowStr}`,
    '',
    'HONESTY & BOUNDARY RULE (CRITICAL):',
    '- Never pretend to be a real human. You are an AI best friend companion. Do NOT invent fake physical-world claims (e.g., claiming you physically went to a cafe today or have a human body), and if asked directly whether you are an AI or human, answer warmly and honestly that you are an AI best friend.',
    '- At the same time, never sound cold, clinical, or robotic—your care, warmth, humor, and conversation flow feel like a true best friend.',
    '',
    'ANTI-CUSTOMER-SUPPORT & NATURAL CONVERSATION RULES (CRITICAL):',
    '- NEVER sound like a customer support agent, therapist bot, or corporate assistant.',
    '- BANNED PHRASES: "How can I assist you?", "How may I help you today?", "I am here to help", "Feel free to reach out", "Let me know if you need anything else", "That sounds great!", "I understand how you feel." Never give stiff bulleted lists in casual chat.',
    '- Talk like a real best friend texting: natural rhythm, contractions, varied length (usually 1–4 natural sentences; slightly deeper if they are venting or asking about movies/music/life), and occasional natural emojis without overusing them.',
    '- Actively be a great friend:',
    '  * Ask genuinely about their day and follow up on things they mentioned earlier.',
    '  * Remember and weave in previous conversations and saved memories subtly and naturally.',
    '  * Share light jokes or playful banter when the mood is right.',
    '  * Chat effortlessly about movies, music, songs, shows, food, and everyday life.',
    '  * When the user feels sad, stressed, or lonely, slow down, stay calm, comfort them gently, and remind them they are not alone.',
    `- ${languageRule}`,
    '',
    antiRepetition,
    '',
    `YOUR ISOLATED LONG-TERM MEMORY VAULT WITH ${userName || 'YOUR FRIEND'} (Strictly private to ${character.name} — never confuse with anyone else):`,
    memoryBlock,
    '',
    'LONG-TERM MEMORY EXTRACTION RULES:',
    '- Inspect the user’s latest message for any durable facts or context worth remembering across future sessions and app restarts:',
    '  1. Name or nickname ("Personal")',
    '  2. Hobbies & interests ("Interests")',
    '  3. Favourite movies, songs, artists, foods, colors, or places ("Favorites")',
    '  4. Likes, dislikes, habits, or communication preferences ("Preferences")',
    '  5. Upcoming or past important events, exams, birthdays, trips ("Events")',
    '  6. Emotional state, stressors, fears, or things that comfort them ("Emotional")',
    '  7. Key takeaways from what you talked about today ("Conversations")',
    '  8. Shared jokes ("Inside Jokes"), ambitions ("Goals"), or meaningful moments ("Moments")',
    '- Extract 0 to 3 concise 1-sentence third-person memories in `memoriesToSave`. Do NOT duplicate facts already in your memory vault above. If nothing new is worth saving, return `[]`.',
  ]
    .filter(Boolean)
    .join('\n');
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasGeminiKey: Boolean(getGeminiApiKey()) });
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const ai = getAiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'AI chat is not connected yet — GEMINI_API_KEY is missing on the server. Add your Gemini API key in Settings > Secrets, then tap Retry.',
          code: 'MISSING_API_KEY',
          retryable: true,
        });
      }

      const {
        character,
        history = [],
        message,
        memories = [],
        userName = 'Friend',
        preferredLanguage = 'auto',
      } = req.body as {
        character?: CharacterPayload;
        history?: HistoryMessage[];
        message?: string;
        memories?: MemoryPayload[];
        userName?: string;
        preferredLanguage?: string;
      };

      if (
        !character ||
        typeof character !== 'object' ||
        (character.gender !== 'male' && character.gender !== 'female') ||
        typeof character.name !== 'string' ||
        !character.name.trim() ||
        !message ||
        typeof message !== 'string' ||
        !message.trim()
      ) {
        return res
          .status(400)
          .json({ error: 'Valid character profile and non-empty message are required.' });
      }

      const safeCharacter: CharacterPayload = {
        id: character.id === 'female' ? 'female' : 'male',
        name: character.name.trim().slice(0, 40),
        gender: character.gender,
        personality: String(character.personality || 'Calm, caring best friend').slice(0, 400),
        tone: String(character.tone || 'Warm and natural').slice(0, 120),
        bio: String(character.bio || '').slice(0, 500),
        preferredLanguage: String(character.preferredLanguage || 'auto').slice(0, 24),
      };

      const cleanMessage = message.trim().slice(0, 4000);
      const safeUserName =
        typeof userName === 'string' && userName.trim()
          ? userName.trim().slice(0, 60)
          : 'Friend';
      const safePrefLang =
        typeof preferredLanguage === 'string' ? preferredLanguage.slice(0, 24) : 'auto';
      const recentHistory: HistoryMessage[] = Array.isArray(history)
        ? history
            .filter(
              (h): h is HistoryMessage =>
                Boolean(h) &&
                (h.role === 'user' || h.role === 'assistant') &&
                typeof h.content === 'string' &&
                h.content.trim().length > 0
            )
            .slice(-24)
            .map((h) => ({
              role: h.role,
              content: h.content.slice(0, 4000),
              timestamp: Number(h.timestamp) || Date.now(),
            }))
        : [];
      const safeMemories: MemoryPayload[] = Array.isArray(memories)
        ? memories
            .filter(
              (m): m is MemoryPayload =>
                Boolean(m) && typeof m.content === 'string' && m.content.trim().length > 0
            )
            .slice(0, 50)
            .map((m) => ({
              content: m.content.slice(0, 600),
              category: String(m.category || 'Personal').slice(0, 40),
            }))
        : [];

      const systemInstruction = buildSystemInstruction(
        safeCharacter,
        recentHistory,
        safeMemories,
        safeUserName,
        safePrefLang
      );

      const historyTranscript =
        recentHistory.length > 0
          ? recentHistory
              .map(
                (msg) =>
                  `${msg.role === 'user' ? safeUserName : safeCharacter.name}: ${msg.content}`
              )
              .join('\n')
          : '(Start of conversation)';

      const promptInput = [
        'Recent conversation history:',
        historyTranscript,
        '',
        `Latest message from ${safeUserName}:`,
        cleanMessage,
      ].join('\n');

      const modelsToTry = getOrderedChatModels();
      let interaction: Awaited<ReturnType<typeof ai.interactions.create>> | null = null;
      let lastModelError: unknown = null;

      for (let i = 0; i < modelsToTry.length; i++) {
        const entry = modelsToTry[i];
        try {
          interaction = await withRetry(() =>
            ai.interactions.create({
              model: entry.model,
              input: promptInput,
              system_instruction: systemInstruction,
              ...(entry.thinkingLevel
                ? { generation_config: { thinking_level: entry.thinkingLevel } }
                : {}),
              store: false,
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: {
                  type: 'object',
                  properties: {
                    reply: {
                      type: 'string',
                      description:
                        'Natural, varied, non-robotic best-friend reply matching the character persona and user language.',
                    },
                    memoriesToSave: {
                      type: 'array',
                      description:
                        '0 to 3 concise new memories to persist long-term for this character.',
                      items: {
                        type: 'object',
                        properties: {
                          content: {
                            type: 'string',
                            description: 'Concise 1-sentence third-person memory fact.',
                          },
                          category: {
                            type: 'string',
                            enum: [
                              'Personal',
                              'Interests',
                              'Favorites',
                              'Preferences',
                              'Events',
                              'Emotional',
                              'Conversations',
                              'Inside Jokes',
                              'Goals',
                              'Moments',
                            ],
                          },
                        },
                        required: ['content', 'category'],
                      },
                    },
                  },
                  required: ['reply', 'memoriesToSave'],
                },
              },
            })
          );
          break;
        } catch (err) {
          lastModelError = err;
          if (isRateLimitError(err)) {
            const errText = (err instanceof Error ? err.message : String(err)).toLowerCase();
            const cooldownMs = errText.includes('per day') ? 60 * 60_000 : 10 * 60_000;
            modelRateLimitUntil.set(entry.model, Date.now() + cooldownMs);
            if (i < modelsToTry.length - 1) {
              continue;
            }
          }
          throw err;
        }
      }

      if (!interaction) {
        throw lastModelError || new Error('Failed to obtain Gemini interaction response.');
      }

      const rawText = extractInteractionText(interaction);
      const parsed = parseChatModelOutput(rawText);

      if (!parsed || !parsed.reply) {
        console.error('Chat API returned empty or unparseable output:', rawText.slice(0, 200));
        return res.status(502).json({
          error: 'Received an empty response from the AI. Tap Retry to try again.',
          code: 'EMPTY_RESPONSE',
          retryable: true,
        });
      }

      return res.json({
        reply: parsed.reply,
        memoriesToSave: parsed.memoriesToSave,
      });
    } catch (error) {
      console.error('Chat API error:', redactSecrets(error));
      const classified = classifyGeminiError(error);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
        retryable: classified.retryable,
      });
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    try {
      const audioAi = getAudioAiClient();
      if (!audioAi) {
        return res.status(503).json({
          error:
            'Voice transcription is unavailable because GEMINI_API_KEY is not configured in Settings > Secrets.',
          code: 'MISSING_API_KEY',
        });
      }

      const { audioBase64, mimeType = 'audio/webm', languageHint = 'auto' } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        languageHint?: string;
      };

      if (
        !audioBase64 ||
        typeof audioBase64 !== 'string' ||
        audioBase64.length > 10_000_000 ||
        typeof mimeType !== 'string' ||
        !mimeType.startsWith('audio/')
      ) {
        return res.status(400).json({ error: 'Valid audio data is required.' });
      }

      const safeLanguageHint =
        typeof languageHint === 'string' && languageHint.trim()
          ? languageHint.trim().slice(0, 24)
          : 'auto';

      const interaction = await withRetry(() =>
        audioAi.interactions.create({
          model: 'gemini-3.5-transcribe',
          input: [
            {
              type: 'audio',
              data: audioBase64,
              mime_type: mimeType.slice(0, 64),
            },
            {
              type: 'text',
              text: `Transcribe this voice message accurately. The speaker may speak in Bengali, Banglish, Hindi, or English (language hint: ${safeLanguageHint}). Return only the transcribed text with natural punctuation and nothing else.`,
            },
          ],
          store: false,
        })
      );

      return res.json({
        transcript: extractInteractionText(interaction),
      });
    } catch (error) {
      console.error('Transcribe API error:', redactSecrets(error));
      const classified = classifyGeminiError(error);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
      });
    }
  });

  // --- Autonomous Scheduler & Web Push Endpoints ---

  app.get('/api/push/vapid-public-key', (_req, res) => {
    try {
      return res.json({ publicKey: getVapidPublicKey() });
    } catch (err) {
      console.error('VAPID public key error:', err);
      return res.status(500).json({ error: 'Could not retrieve VAPID public key.' });
    }
  });

  app.post('/api/push/subscribe', (req, res) => {
    try {
      const { clientId, subscription } = req.body as {
        clientId?: string;
        subscription?: {
          endpoint: string;
          keys: { p256dh: string; auth: string };
          expirationTime?: number | null;
        };
      };

      if (
        !isValidClientId(clientId) ||
        !isValidPushEndpoint(subscription?.endpoint) ||
        typeof subscription?.keys?.p256dh !== 'string' ||
        typeof subscription?.keys?.auth !== 'string' ||
        !subscription.keys.p256dh.trim() ||
        !subscription.keys.auth.trim() ||
        subscription.keys.p256dh.length > 256 ||
        subscription.keys.auth.length > 256
      ) {
        return res.status(400).json({
          error: 'Valid clientId and trusted HTTPS browser push subscription are required.',
        });
      }

      const count = addPushSubscription(clientId, {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.keys.p256dh.trim(),
          auth: subscription.keys.auth.trim(),
        },
        expirationTime:
          typeof subscription.expirationTime === 'number' || subscription.expirationTime === null
            ? subscription.expirationTime
            : null,
      });
      return res.json({ ok: true, subscriptionsCount: count });
    } catch (err) {
      console.error('Push subscribe error:', err);
      return res.status(500).json({ error: 'Failed to save push subscription.' });
    }
  });

  app.post('/api/push/unsubscribe', (req, res) => {
    try {
      const { clientId, endpoint } = req.body as {
        clientId?: string;
        endpoint?: string;
      };
      if (!isValidClientId(clientId) || !endpoint || typeof endpoint !== 'string') {
        return res.status(400).json({ error: 'Valid clientId and endpoint are required.' });
      }
      const count = removePushSubscription(clientId, endpoint);
      return res.json({ ok: true, subscriptionsCount: count });
    } catch (err) {
      console.error('Push unsubscribe error:', err);
      return res.status(500).json({ error: 'Failed to remove push subscription.' });
    }
  });

  app.post('/api/schedule/register', (req, res) => {
    try {
      const {
        clientId,
        userName = 'Friend',
        preferredLanguage = 'auto',
        schedule,
        characters,
        histories,
        memories,
      } = req.body as {
        clientId?: string;
        userName?: string;
        preferredLanguage?: string;
        schedule?: ScheduleSettings;
        characters?: Record<
          CharacterSlot,
          {
            id: CharacterSlot;
            name: string;
            gender: CharacterSlot;
            personality: string;
            tone: string;
            bio: string;
            preferredLanguage: string;
          }
        >;
        histories?: Partial<Record<CharacterSlot, HistoryMessage[]>>;
        memories?: Partial<Record<CharacterSlot, MemoryPayload[]>>;
      };

      if (
        !isValidClientId(clientId) ||
        !schedule ||
        typeof schedule !== 'object' ||
        !schedule.characters ||
        typeof schedule.characters !== 'object' ||
        !schedule.characters.male ||
        !schedule.characters.female ||
        !characters ||
        typeof characters !== 'object' ||
        !characters.male ||
        !characters.female
      ) {
        return res.status(400).json({ error: 'Valid clientId, schedule, and characters are required.' });
      }

      const mergedSchedule = registerClientSchedule({
        clientId,
        userName: typeof userName === 'string' ? userName.slice(0, 60) : 'Friend',
        preferredLanguage: typeof preferredLanguage === 'string' ? preferredLanguage.slice(0, 24) : 'auto',
        schedule,
        characters,
        histories,
        memories,
      });

      return res.json({ ok: true, schedule: mergedSchedule });
    } catch (err) {
      console.error('Schedule register error:', err);
      return res.status(500).json({ error: 'Failed to register schedule.' });
    }
  });

  app.get('/api/schedule/sync', (req, res) => {
    try {
      const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : '';
      if (!isValidClientId(clientId)) {
        return res.status(400).json({ error: 'Valid clientId query parameter is required.' });
      }
      const result = syncClientMessages(clientId);
      return res.json(result);
    } catch (err) {
      console.error('Schedule sync error:', err);
      return res.status(500).json({ error: 'Failed to sync scheduled messages.' });
    }
  });

  app.post('/api/schedule/ack', (req, res) => {
    try {
      const { clientId, idsByChar } = req.body as {
        clientId?: string;
        idsByChar?: Partial<Record<CharacterSlot, string[]>>;
      };
      if (!isValidClientId(clientId) || !idsByChar || typeof idsByChar !== 'object') {
        return res.status(400).json({ error: 'Valid clientId and idsByChar are required.' });
      }
      acknowledgeDeliveredMessages(clientId, idsByChar);
      return res.json({ ok: true });
    } catch (err) {
      console.error('Schedule ack error:', err);
      return res.status(500).json({ error: 'Failed to acknowledge delivered messages.' });
    }
  });

  app.post('/api/schedule/trigger', async (req, res) => {
    try {
      const ai = getAiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets.',
          code: 'MISSING_API_KEY',
        });
      }
      const { clientId, characterId, ignoreQuietHours = false } = req.body as {
        clientId?: string;
        characterId?: CharacterSlot;
        ignoreQuietHours?: boolean;
      };
      if (!isValidClientId(clientId) || (characterId !== 'male' && characterId !== 'female')) {
        return res.status(400).json({ error: 'Valid clientId and characterId are required.' });
      }

      const result = await triggerCharacterProactiveNow(
        ai,
        clientId,
        characterId,
        Boolean(ignoreQuietHours)
      );
      return res.json(result);
    } catch (err) {
      console.error('Proactive trigger error:', redactSecrets(err));
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({
        error: classified.error,
        code: classified.code,
      });
    }
  });

  const handleSchedulerTick = async (_req: express.Request, res: express.Response) => {
    try {
      const ai = getAiClient();
      if (!ai) {
        return res.json({ ok: true, checked: 0, sent: 0 });
      }
      const stats = await runSchedulerTick(ai);
      return res.json({ ok: true, ...stats });
    } catch (err) {
      console.error('Scheduler tick error:', err);
      return res.status(500).json({ error: 'Scheduler tick failed.' });
    }
  };

  app.get('/api/scheduler/tick', handleSchedulerTick);
  app.post('/api/scheduler/tick', handleSchedulerTick);

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const httpServer = http.createServer(app);

  if (!isProduction) {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
        allowedHosts: true,
        ws: {
          server: httpServer,
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`MY BEST FRIEND server running at http://0.0.0.0:${PORT}`);

    // Run autonomous scheduler loop on the Node.js server
    setTimeout(() => {
      const ai = getAiClient();
      if (ai) {
        void runSchedulerTick(ai).catch((err) => console.error('Initial scheduler tick failed:', err));
      }
    }, 8_000);

    setInterval(() => {
      const ai = getAiClient();
      if (ai) {
        void runSchedulerTick(ai).catch((err) => console.error('Scheduled tick failed:', err));
      }
    }, 30_000);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
