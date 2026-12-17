import fs from 'fs';
import path from 'path';
import * as webpush from 'web-push';
import { GoogleGenAI } from '@google/genai';

export type CharacterSlot = 'male' | 'female';
export type FrequencyMode = 'low' | 'balanced' | 'frequent';
export type TimeSlot = 'morning' | 'afternoon' | 'evening' | 'night' | 'spontaneous';

export interface CharacterScheduleConfig {
  enabled: boolean;
  morningEnabled: boolean;
  afternoonEnabled: boolean;
  eveningEnabled: boolean;
  nightEnabled: boolean;
  spontaneousEnabled: boolean;
  minIntervalMinutes: number;
  maxIntervalMinutes: number;
  nextScheduledAt: number | null;
  lastSentAt: number | null;
}

export interface ScheduleSettings {
  autoMessagesEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timezone: string;
  notificationFrequency: FrequencyMode;
  characters: Record<CharacterSlot, CharacterScheduleConfig>;
}

export interface CharacterSnapshot {
  id: CharacterSlot;
  name: string;
  gender: CharacterSlot;
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: string;
}

export interface HistorySnapshot {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

export interface MemorySnapshot {
  content: string;
  category: string;
}

export interface DeliveredProactiveMessage {
  id: string;
  characterId: CharacterSlot;
  content: string;
  timestamp: number;
  slot: TimeSlot;
}

interface ClientSchedulerRecord {
  clientId: string;
  userName: string;
  preferredLanguage: string;
  schedule: ScheduleSettings;
  characters: Record<CharacterSlot, CharacterSnapshot>;
  recentHistory: Record<CharacterSlot, HistorySnapshot[]>;
  memories: Record<CharacterSlot, MemorySnapshot[]>;
  recentProactive: Record<CharacterSlot, string[]>;
  pendingDelivery: Record<CharacterSlot, DeliveredProactiveMessage[]>;
  dailyCountDate: string;
  dailyCounts: Record<CharacterSlot, number>;
  pushSubscriptions: webpush.PushSubscription[];
  updatedAt: number;
}

interface SchedulerStoreFile {
  vapidKeys: {
    publicKey: string;
    privateKey: string;
  };
  clients: Record<string, ClientSchedulerRecord>;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'scheduler-store.json');

let storeCache: SchedulerStoreFile | null = null;
let tickRunning = false;

const RESERVED_CLIENT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
]);

const MAX_STORED_CLIENTS = 500;
const MAX_SUBSCRIPTIONS_PER_CLIENT = 5;
const MAX_PENDING_DELIVERY_PER_CHAR = 20;

const ALLOWED_PUSH_DOMAINS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
  'push.samsungosp.com',
  'push.services.opera.com',
];

export function isValidClientId(clientId: unknown): clientId is string {
  return (
    typeof clientId === 'string' &&
    /^[a-zA-Z0-9_-]{3,80}$/.test(clientId) &&
    !RESERVED_CLIENT_KEYS.has(clientId)
  );
}

export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 12 || endpoint.length > 2048) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.includes(':') ||
    host.startsWith('[') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  ) {
    return false;
  }

  return ALLOWED_PUSH_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

function getClientRecord(
  store: SchedulerStoreFile,
  clientId: string
): ClientSchedulerRecord | undefined {
  if (!isValidClientId(clientId)) return undefined;
  return Object.prototype.hasOwnProperty.call(store.clients, clientId)
    ? store.clients[clientId]
    : undefined;
}

function ensureStore(): SchedulerStoreFile {
  if (storeCache) return storeCache;

  fs.mkdirSync(DATA_DIR, { recursive: true });

  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf-8')) as Partial<SchedulerStoreFile>;
      if (parsed.vapidKeys?.publicKey && parsed.vapidKeys?.privateKey) {
        const safeClients = Object.create(null) as Record<string, ClientSchedulerRecord>;
        if (parsed.clients && typeof parsed.clients === 'object') {
          for (const [k, v] of Object.entries(parsed.clients)) {
            if (isValidClientId(k) && v && typeof v === 'object') {
              safeClients[k] = v;
            }
          }
        }
        storeCache = {
          vapidKeys: parsed.vapidKeys,
          clients: safeClients,
        };
        configureWebPush(storeCache.vapidKeys);
        return storeCache;
      }
    } catch {
      // recreate below if corrupted
    }
  }

  const envPub = process.env.VAPID_PUBLIC_KEY;
  const envPriv = process.env.VAPID_PRIVATE_KEY;
  const vapidKeys =
    envPub && envPriv
      ? { publicKey: envPub, privateKey: envPriv }
      : webpush.generateVAPIDKeys();

  storeCache = {
    vapidKeys,
    clients: Object.create(null) as Record<string, ClientSchedulerRecord>,
  };
  configureWebPush(vapidKeys);
  persistStore();
  return storeCache;
}

function configureWebPush(keys: { publicKey: string; privateKey: string }) {
  const contact = process.env.VAPID_SUBJECT || 'mailto:support@mybestfriend.local';
  webpush.setVapidDetails(contact, keys.publicKey, keys.privateKey);
}

function persistStore() {
  if (!storeCache) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(storeCache, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to persist scheduler store:', err);
  }
}

export function getVapidPublicKey(): string {
  return ensureStore().vapidKeys.publicKey;
}

function getLocalClock(now: Date, timeZone: string): {
  hour: number;
  minute: number;
  dateKey: string;
} {
  let tz = timeZone || 'UTC';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(now);
  } catch {
    tz = 'UTC';
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const dateKey = `${get('year')}-${get('month')}-${get('day')}`;
  return { hour, minute, dateKey };
}

function parseHhMm(hhmm: string, fallbackMinutes: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!match) return fallbackMinutes;
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return h * 60 + m;
}

export function isInQuietHours(
  now: Date,
  schedule: ScheduleSettings
): { inQuietHours: boolean; minutesUntilEnd: number } {
  if (!schedule.quietHoursEnabled) {
    return { inQuietHours: false, minutesUntilEnd: 0 };
  }

  const { hour, minute } = getLocalClock(now, schedule.timezone);
  const nowMins = hour * 60 + minute;
  const startMins = parseHhMm(schedule.quietStart, 23 * 60);
  const endMins = parseHhMm(schedule.quietEnd, 7 * 60 + 30);

  if (startMins === endMins) {
    return { inQuietHours: false, minutesUntilEnd: 0 };
  }

  if (startMins > endMins) {
    // Overnight window e.g. 23:00 -> 07:30
    const active = nowMins >= startMins || nowMins < endMins;
    if (!active) return { inQuietHours: false, minutesUntilEnd: 0 };
    const minutesUntilEnd =
      nowMins >= startMins ? 24 * 60 - nowMins + endMins : endMins - nowMins;
    return { inQuietHours: true, minutesUntilEnd };
  }

  // Same-day window e.g. 13:00 -> 15:00
  const active = nowMins >= startMins && nowMins < endMins;
  if (!active) return { inQuietHours: false, minutesUntilEnd: 0 };
  return { inQuietHours: true, minutesUntilEnd: endMins - nowMins };
}

function getFrequencyMultiplier(freq: FrequencyMode): {
  intervalScale: number;
  dailyCap: number;
} {
  if (freq === 'low') return { intervalScale: 1.5, dailyCap: 2 };
  if (freq === 'frequent') return { intervalScale: 0.6, dailyCap: 8 };
  return { intervalScale: 1.0, dailyCap: 4 };
}

export function computeNextScheduledAt(
  nowMs: number,
  charSched: CharacterScheduleConfig,
  schedule: ScheduleSettings
): number {
  const { intervalScale } = getFrequencyMultiplier(schedule.notificationFrequency);
  const minM = Math.max(10, Math.round(charSched.minIntervalMinutes * intervalScale));
  const maxM = Math.max(minM + 10, Math.round(charSched.maxIntervalMinutes * intervalScale));
  const randomMinutes = minM + Math.random() * (maxM - minM);
  const candidateMs = nowMs + Math.round(randomMinutes * 60 * 1000);

  const candidateDate = new Date(candidateMs);
  const quiet = isInQuietHours(candidateDate, schedule);
  if (quiet.inQuietHours) {
    const jitterMins = 5 + Math.floor(Math.random() * 25);
    return candidateMs + (quiet.minutesUntilEnd + jitterMins) * 60 * 1000;
  }

  return candidateMs;
}

function determineTimeSlot(
  now: Date,
  charSched: CharacterScheduleConfig,
  timeZone: string
): TimeSlot | null {
  const { hour } = getLocalClock(now, timeZone);

  let naturalSlot: 'morning' | 'afternoon' | 'evening' | 'night';
  if (hour >= 5 && hour < 12) naturalSlot = 'morning';
  else if (hour >= 12 && hour < 17) naturalSlot = 'afternoon';
  else if (hour >= 17 && hour < 21) naturalSlot = 'evening';
  else naturalSlot = 'night';

  const slotEnabledMap = {
    morning: charSched.morningEnabled,
    afternoon: charSched.afternoonEnabled,
    evening: charSched.eveningEnabled,
    night: charSched.nightEnabled,
  };

  if (slotEnabledMap[naturalSlot]) {
    if (charSched.spontaneousEnabled && Math.random() < 0.32) {
      return 'spontaneous';
    }
    return naturalSlot;
  }

  if (charSched.spontaneousEnabled) {
    return 'spontaneous';
  }

  return null;
}

function buildProactiveSystemInstruction(
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  slot: TimeSlot
): string {
  const char = record.characters[characterId];
  const memories = record.memories[characterId] || [];
  const recentProactive = record.recentProactive[characterId] || [];
  const recentChat = (record.recentHistory[characterId] || []).slice(-8);

  const effectiveLang =
    char.preferredLanguage && char.preferredLanguage !== 'auto'
      ? char.preferredLanguage
      : record.preferredLanguage || 'auto';

  const langHint =
    effectiveLang === 'bengali'
      ? 'Write naturally in Bengali script (বাংলা).'
      : effectiveLang === 'banglish'
        ? 'Write naturally in Banglish (Bengali written in English letters, e.g., "Ghum theke uthechis?", "Ki korchis ekhon?").'
        : effectiveLang === 'hindi'
          ? 'Write naturally in Hindi / Hinglish.'
          : effectiveLang === 'english'
            ? 'Write naturally in warm, casual English.'
            : 'Match the user’s recent language across Bengali (বাংলা), Banglish, Hindi/Hinglish, and English naturally. Feel free to mix warm Banglish or English casually if they use both.';

  const slotGuidance: Record<TimeSlot, string> = {
    morning:
      'It is MORNING for your friend. Send a warm, natural morning check-in (for inspiration in Banglish/English vibe: "Good morning! Ghum theke uthechis?", or a fresh variation asking how they slept or what their morning looks like).',
    afternoon:
      'It is AFTERNOON for your friend. Send a casual midday check-in (for inspiration: "Ki korchis ekhon?", asking how the day is going, lunch, or work/classes).',
    evening:
      'It is EVENING for your friend. Send a relaxing evening check-in (for inspiration: "Ajker din kemon katlo?", asking how today went or winding down).',
    night:
      'It is NIGHT for your friend. Send a calm, cozy late-evening/night message (for inspiration: "Ajke amar sathe golpo korbi?", checking if they want to chat, share music, or unwind before sleep).',
    spontaneous:
      'Send an occasional SPONTANEOUS best-friend message — bring up a random song/movie thought, share a quick lighthearted joke, or naturally follow up on a saved memory or earlier topic.',
  };

  const personaLine =
    characterId === 'male'
      ? `You are ${char.name}, the user's calm, caring, friendly, emotionally supportive, sometimes funny, and lightly playful MALE AI best friend.`
      : `You are ${char.name}, the user's calm, caring, sweet, supportive, and sometimes funny FEMALE AI best friend.`;

  const memoryBlock =
    memories.length > 0
      ? memories
          .slice(0, 20)
          .map((m, idx) => `${idx + 1}. [${m.category}] ${m.content}`)
          .join('\n')
      : 'No saved memories yet.';

  const recentAssistantLines = [
    ...recentProactive.slice(-8),
    ...recentChat.filter((m) => m.role === 'assistant').map((m) => m.content),
  ].slice(-10);

  return [
    personaLine,
    `User name: ${record.userName || 'Friend'}`,
    `Personality: ${char.personality}`,
    `Tone: ${char.tone}`,
    '',
    'GOAL: You are initiating a conversation on your own because you thought of your friend.',
    slotGuidance[slot],
    langHint,
    '',
    'CRITICAL RULES:',
    '- Keep it short, warm, and natural (1–2 sentences max, like a real text message that sparks a reply).',
    '- NEVER sound like customer support or a generic notification bot.',
    '- Never pretend to be a real human (do not invent fake physical actions like "just got back from the gym").',
    '- Use previous conversation context or saved memories naturally if relevant.',
    '- NEVER repeat or closely paraphrase any of the recent messages listed below.',
    '',
    recentAssistantLines.length > 0
      ? `RECENT MESSAGES TO AVOID REPEATING:\n${recentAssistantLines.map((l) => `- "${l}"`).join('\n')}`
      : '',
    '',
    `ISOLATED MEMORIES FOR ${char.name}:`,
    memoryBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

async function generateProactiveMessage(
  ai: GoogleGenAI,
  record: ClientSchedulerRecord,
  characterId: CharacterSlot,
  slot: TimeSlot
): Promise<string> {
  const recentChat = (record.recentHistory[characterId] || []).slice(-12);
  const transcript =
    recentChat.length > 0
      ? recentChat
          .map(
            (m) =>
              `${m.role === 'user' ? record.userName || 'Friend' : record.characters[characterId].name}: ${m.content}`
          )
          .join('\n')
      : '(No recent messages yet)';

  const systemInstruction = buildProactiveSystemInstruction(record, characterId, slot);

  const promptText = [
    'Recent conversation context:',
    transcript,
    '',
    `Write one fresh, natural ${slot} opener message from ${record.characters[characterId].name} to ${record.userName || 'Friend'}. Return ONLY the message text.`,
  ].join('\n');

  let interaction: Awaited<ReturnType<typeof ai.interactions.create>>;
  try {
    interaction = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input: promptText,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: 'low',
      },
      store: false,
    });
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
    if (msg.includes('429') || msg.includes('RATE LIMIT') || msg.includes('RESOURCE_EXHAUSTED')) {
      interaction = await ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: promptText,
        system_instruction: systemInstruction,
        store: false,
      });
    } else {
      throw err;
    }
  }

  let text = (interaction.output_text || '').trim();
  if (!text && Array.isArray(interaction.steps)) {
    text = interaction.steps
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content || [])
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('')
      .trim();
  }
  text = text
    .replace(/<\/?[^>]+>/g, '')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!text) {
    throw new Error('Gemini returned an empty proactive message.');
  }
  return text;
}

async function sendWebPushToClient(
  record: ClientSchedulerRecord,
  character: CharacterSnapshot,
  message: DeliveredProactiveMessage
): Promise<number> {
  if (!record.pushSubscriptions || record.pushSubscriptions.length === 0) return 0;

  const payload = JSON.stringify({
    title: character.name,
    body: message.content,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: `mbf-${character.id}`,
    data: {
      characterId: character.id,
      url: `/?chat=${character.id}`,
    },
  });

  let sentCount = 0;
  const validSubs: webpush.PushSubscription[] = [];

  for (const sub of record.pushSubscriptions) {
    if (!isValidPushEndpoint(sub?.endpoint)) {
      continue;
    }
    try {
      await webpush.sendNotification(sub, payload);
      sentCount += 1;
      validSubs.push(sub);
    } catch (err: unknown) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      if (statusCode === 404 || statusCode === 410) {
        // Subscription expired or unsubscribed
      } else {
        validSubs.push(sub);
        console.error('Web Push delivery error:', err);
      }
    }
  }

  record.pushSubscriptions = validSubs;
  return sentCount;
}

export function registerClientSchedule(payload: {
  clientId: string;
  userName: string;
  preferredLanguage: string;
  schedule: ScheduleSettings;
  characters: Record<CharacterSlot, CharacterSnapshot>;
  histories?: Partial<Record<CharacterSlot, HistorySnapshot[]>>;
  memories?: Partial<Record<CharacterSlot, MemorySnapshot[]>>;
}): ScheduleSettings {
  if (!isValidClientId(payload.clientId)) {
    throw new Error('Invalid clientId.');
  }
  const store = ensureStore();
  const existing = getClientRecord(store, payload.clientId);
  const nowMs = Date.now();
  const { dateKey } = getLocalClock(new Date(nowMs), payload.schedule.timezone);

  const timingOrQuietChanged =
    !existing ||
    existing.schedule.notificationFrequency !== payload.schedule.notificationFrequency ||
    existing.schedule.quietHoursEnabled !== payload.schedule.quietHoursEnabled ||
    existing.schedule.quietStart !== payload.schedule.quietStart ||
    existing.schedule.quietEnd !== payload.schedule.quietEnd ||
    existing.schedule.timezone !== payload.schedule.timezone;

  const sanitizeCharacter = (cid: CharacterSlot): CharacterSnapshot => {
    const raw = payload.characters[cid];
    return {
      id: cid,
      name: String(raw?.name || (cid === 'male' ? 'Aarav' : 'Ananya')).trim().slice(0, 40) || (cid === 'male' ? 'Aarav' : 'Ananya'),
      gender: cid,
      personality: String(raw?.personality || 'Calm, caring best friend').slice(0, 400),
      tone: String(raw?.tone || 'Warm and natural').slice(0, 120),
      bio: String(raw?.bio || '').slice(0, 500),
      preferredLanguage: String(raw?.preferredLanguage || 'auto').slice(0, 24),
    };
  };

  const sanitizeHistory = (items?: HistorySnapshot[]): HistorySnapshot[] | undefined => {
    if (!Array.isArray(items)) return undefined;
    return items
      .filter(
        (h): h is HistorySnapshot =>
          Boolean(h) &&
          (h.role === 'user' || h.role === 'assistant') &&
          typeof h.content === 'string' &&
          h.content.trim().length > 0
      )
      .slice(-24)
      .map((h) => ({
        role: h.role,
        content: h.content.slice(0, 4000),
        timestamp: Number(h.timestamp) || nowMs,
      }));
  };

  const sanitizeMemories = (items?: MemorySnapshot[]): MemorySnapshot[] | undefined => {
    if (!Array.isArray(items)) return undefined;
    return items
      .filter(
        (m): m is MemorySnapshot =>
          Boolean(m) && typeof m.content === 'string' && m.content.trim().length > 0
      )
      .slice(0, 50)
      .map((m) => ({
        content: m.content.slice(0, 600),
        category: String(m.category || 'Personal').slice(0, 40),
      }));
  };

  const buildCharSched = (cid: CharacterSlot): CharacterScheduleConfig => {
    const incomingRaw = payload.schedule.characters[cid];
    const incoming: CharacterScheduleConfig = {
      enabled: Boolean(incomingRaw?.enabled),
      morningEnabled: Boolean(incomingRaw?.morningEnabled),
      afternoonEnabled: Boolean(incomingRaw?.afternoonEnabled),
      eveningEnabled: Boolean(incomingRaw?.eveningEnabled),
      nightEnabled: Boolean(incomingRaw?.nightEnabled),
      spontaneousEnabled: Boolean(incomingRaw?.spontaneousEnabled),
      minIntervalMinutes: Math.min(1440, Math.max(10, Number(incomingRaw?.minIntervalMinutes) || 120)),
      maxIntervalMinutes: Math.min(2880, Math.max(20, Number(incomingRaw?.maxIntervalMinutes) || 300)),
      nextScheduledAt:
        typeof incomingRaw?.nextScheduledAt === 'number' && Number.isFinite(incomingRaw.nextScheduledAt)
          ? incomingRaw.nextScheduledAt
          : null,
      lastSentAt:
        typeof incomingRaw?.lastSentAt === 'number' && Number.isFinite(incomingRaw.lastSentAt)
          ? incomingRaw.lastSentAt
          : null,
    };
    const prev = existing?.schedule.characters[cid];
    let nextAt = prev?.nextScheduledAt ?? incoming.nextScheduledAt ?? null;

    const charTimingChanged =
      !prev ||
      prev.enabled !== incoming.enabled ||
      prev.minIntervalMinutes !== incoming.minIntervalMinutes ||
      prev.maxIntervalMinutes !== incoming.maxIntervalMinutes ||
      prev.morningEnabled !== incoming.morningEnabled ||
      prev.afternoonEnabled !== incoming.afternoonEnabled ||
      prev.eveningEnabled !== incoming.eveningEnabled ||
      prev.nightEnabled !== incoming.nightEnabled ||
      prev.spontaneousEnabled !== incoming.spontaneousEnabled;

    if (payload.schedule.autoMessagesEnabled && incoming.enabled) {
      const fallsInQuiet =
        nextAt !== null && isInQuietHours(new Date(nextAt), payload.schedule).inQuietHours;
      if (
        !nextAt ||
        nextAt < nowMs - 60_000 ||
        timingOrQuietChanged ||
        charTimingChanged ||
        fallsInQuiet
      ) {
        nextAt = computeNextScheduledAt(nowMs, incoming, payload.schedule);
      }
    } else {
      nextAt = null;
    }

    return {
      ...incoming,
      lastSentAt: prev?.lastSentAt ?? incoming.lastSentAt ?? null,
      nextScheduledAt: nextAt,
    };
  };

  const safeFreq: FrequencyMode =
    payload.schedule.notificationFrequency === 'low' ||
    payload.schedule.notificationFrequency === 'frequent'
      ? payload.schedule.notificationFrequency
      : 'balanced';

  const mergedSchedule: ScheduleSettings = {
    autoMessagesEnabled: Boolean(payload.schedule.autoMessagesEnabled),
    quietHoursEnabled: Boolean(payload.schedule.quietHoursEnabled),
    quietStart: String(payload.schedule.quietStart || '23:00').slice(0, 8),
    quietEnd: String(payload.schedule.quietEnd || '07:30').slice(0, 8),
    timezone: String(payload.schedule.timezone || 'UTC').slice(0, 64),
    notificationFrequency: safeFreq,
    characters: {
      male: buildCharSched('male'),
      female: buildCharSched('female'),
    },
  };

  const updatedRecord: ClientSchedulerRecord = {
    clientId: payload.clientId,
    userName: (payload.userName || 'Friend').slice(0, 60),
    preferredLanguage: (payload.preferredLanguage || 'auto').slice(0, 24),
    schedule: mergedSchedule,
    characters: {
      male: sanitizeCharacter('male'),
      female: sanitizeCharacter('female'),
    },
    recentHistory: {
      male: sanitizeHistory(payload.histories?.male) ?? existing?.recentHistory.male ?? [],
      female: sanitizeHistory(payload.histories?.female) ?? existing?.recentHistory.female ?? [],
    },
    memories: {
      male: sanitizeMemories(payload.memories?.male) ?? existing?.memories.male ?? [],
      female: sanitizeMemories(payload.memories?.female) ?? existing?.memories.female ?? [],
    },
    recentProactive: existing?.recentProactive || { male: [], female: [] },
    pendingDelivery: existing?.pendingDelivery || { male: [], female: [] },
    dailyCountDate: existing?.dailyCountDate === dateKey ? dateKey : dateKey,
    dailyCounts:
      existing?.dailyCountDate === dateKey
        ? existing.dailyCounts
        : { male: 0, female: 0 },
    pushSubscriptions: existing?.pushSubscriptions || [],
    updatedAt: nowMs,
  };

  store.clients[payload.clientId] = updatedRecord;

  const clientIds = Object.keys(store.clients);
  if (clientIds.length > MAX_STORED_CLIENTS) {
    clientIds
      .sort((a, b) => (store.clients[a]?.updatedAt || 0) - (store.clients[b]?.updatedAt || 0))
      .slice(0, clientIds.length - MAX_STORED_CLIENTS)
      .forEach((oldestId) => {
        delete store.clients[oldestId];
      });
  }

  persistStore();
  return mergedSchedule;
}

export function addPushSubscription(
  clientId: string,
  subscription: webpush.PushSubscription
): number {
  if (!isValidPushEndpoint(subscription?.endpoint)) {
    return 0;
  }
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return 0;

  const filtered = record.pushSubscriptions.filter(
    (s) => s.endpoint !== subscription.endpoint
  );
  filtered.push(subscription);
  record.pushSubscriptions = filtered.slice(-MAX_SUBSCRIPTIONS_PER_CLIENT);
  persistStore();
  return record.pushSubscriptions.length;
}

export function removePushSubscription(clientId: string, endpoint: string): number {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return 0;

  record.pushSubscriptions = record.pushSubscriptions.filter((s) => s.endpoint !== endpoint);
  persistStore();
  return record.pushSubscriptions.length;
}

export function syncClientMessages(clientId: string): {
  schedule: ScheduleSettings | null;
  pendingMessages: Record<CharacterSlot, DeliveredProactiveMessage[]>;
  pushSubscriptionsCount: number;
} {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) {
    return {
      schedule: null,
      pendingMessages: { male: [], female: [] },
      pushSubscriptionsCount: 0,
    };
  }

  return {
    schedule: record.schedule,
    pendingMessages: {
      male: [...(record.pendingDelivery.male || [])],
      female: [...(record.pendingDelivery.female || [])],
    },
    pushSubscriptionsCount: record.pushSubscriptions.length,
  };
}

export function acknowledgeDeliveredMessages(
  clientId: string,
  idsByChar: Partial<Record<CharacterSlot, string[]>>
): void {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) return;

  for (const cid of ['male', 'female'] as CharacterSlot[]) {
    const ackIds = new Set(idsByChar[cid] || []);
    if (ackIds.size > 0) {
      record.pendingDelivery[cid] = record.pendingDelivery[cid].filter(
        (m) => !ackIds.has(m.id)
      );
    }
  }
  persistStore();
}

export async function triggerCharacterProactiveNow(
  ai: GoogleGenAI,
  clientId: string,
  characterId: CharacterSlot,
  ignoreQuietHours = false
): Promise<{
  delivered?: DeliveredProactiveMessage;
  pushSent: number;
  skippedReason?: string;
  schedule?: ScheduleSettings;
}> {
  const store = ensureStore();
  const record = getClientRecord(store, clientId);
  if (!record) {
    return { pushSent: 0, skippedReason: 'Client schedule not registered yet.' };
  }

  const now = new Date();
  const quiet = isInQuietHours(now, record.schedule);
  if (quiet.inQuietHours && !ignoreQuietHours) {
    return {
      pushSent: 0,
      skippedReason: 'Quiet hours are currently active — no message sent.',
      schedule: record.schedule,
    };
  }

  const charSched = record.schedule.characters[characterId];
  const slot =
    determineTimeSlot(now, charSched, record.schedule.timezone) || 'spontaneous';
  const content = await generateProactiveMessage(ai, record, characterId, slot);

  const msg: DeliveredProactiveMessage = {
    id: `auto_${characterId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    characterId,
    content,
    timestamp: Date.now(),
    slot,
  };

  record.pendingDelivery[characterId] = [
    ...(record.pendingDelivery[characterId] || []),
    msg,
  ].slice(-MAX_PENDING_DELIVERY_PER_CHAR);
  record.recentProactive[characterId] = [
    ...(record.recentProactive[characterId] || []),
    content,
  ].slice(-12);
  record.recentHistory[characterId] = [
    ...(record.recentHistory[characterId] || []),
    { role: 'assistant' as const, content, timestamp: msg.timestamp },
  ].slice(-24);

  const nowMs = Date.now();
  charSched.lastSentAt = nowMs;
  charSched.nextScheduledAt =
    record.schedule.autoMessagesEnabled && charSched.enabled
      ? computeNextScheduledAt(nowMs, charSched, record.schedule)
      : null;

  const pushSent = await sendWebPushToClient(
    record,
    record.characters[characterId],
    msg
  );
  persistStore();

  return {
    delivered: msg,
    pushSent,
    schedule: record.schedule,
  };
}

export async function runSchedulerTick(ai: GoogleGenAI): Promise<{
  checked: number;
  sent: number;
}> {
  if (tickRunning) {
    return { checked: 0, sent: 0 };
  }

  tickRunning = true;
  let checked = 0;
  let sent = 0;

  try {
    const store = ensureStore();
    const now = new Date();
    const nowMs = now.getTime();

    for (const record of Object.values(store.clients)) {
      if (!record.schedule.autoMessagesEnabled) continue;

      const { dateKey } = getLocalClock(now, record.schedule.timezone);
      if (record.dailyCountDate !== dateKey) {
        record.dailyCountDate = dateKey;
        record.dailyCounts = { male: 0, female: 0 };
      }

      const quiet = isInQuietHours(now, record.schedule);
      const { dailyCap } = getFrequencyMultiplier(
        record.schedule.notificationFrequency
      );

      for (const cid of ['male', 'female'] as CharacterSlot[]) {
        const charSched = record.schedule.characters[cid];
        if (!charSched.enabled) continue;
        checked += 1;

        if (!charSched.nextScheduledAt) {
          charSched.nextScheduledAt = computeNextScheduledAt(
            nowMs,
            charSched,
            record.schedule
          );
          continue;
        }

        if (nowMs < charSched.nextScheduledAt) continue;

        // Strictly never send during quiet hours
        if (quiet.inQuietHours) {
          const jitterMins = 5 + Math.floor(Math.random() * 25);
          charSched.nextScheduledAt =
            nowMs + (quiet.minutesUntilEnd + jitterMins) * 60 * 1000;
          continue;
        }

        if ((record.dailyCounts[cid] || 0) >= dailyCap) {
          charSched.nextScheduledAt = nowMs + 6 * 60 * 60 * 1000;
          continue;
        }

        const slot = determineTimeSlot(now, charSched, record.schedule.timezone);
        if (!slot) {
          charSched.nextScheduledAt = computeNextScheduledAt(
            nowMs,
            charSched,
            record.schedule
          );
          continue;
        }

        try {
          const content = await generateProactiveMessage(ai, record, cid, slot);
          const msg: DeliveredProactiveMessage = {
            id: `auto_${cid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            characterId: cid,
            content,
            timestamp: Date.now(),
            slot,
          };

          record.pendingDelivery[cid] = [
            ...(record.pendingDelivery[cid] || []),
            msg,
          ].slice(-MAX_PENDING_DELIVERY_PER_CHAR);
          record.recentProactive[cid] = [
            ...(record.recentProactive[cid] || []),
            content,
          ].slice(-12);
          record.recentHistory[cid] = [
            ...(record.recentHistory[cid] || []),
            { role: 'assistant' as const, content, timestamp: msg.timestamp },
          ].slice(-24);
          record.dailyCounts[cid] = (record.dailyCounts[cid] || 0) + 1;
          charSched.lastSentAt = Date.now();
          charSched.nextScheduledAt = computeNextScheduledAt(
            Date.now(),
            charSched,
            record.schedule
          );

          await sendWebPushToClient(record, record.characters[cid], msg);
          sent += 1;
        } catch (err) {
          console.error(`Scheduler generation failed for ${record.clientId}/${cid}:`, err);
          charSched.nextScheduledAt = nowMs + 15 * 60 * 1000;
        }
      }
    }

    persistStore();
  } finally {
    tickRunning = false;
  }

  return { checked, sent };
}
