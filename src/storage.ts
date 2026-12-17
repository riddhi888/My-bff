import {
  THEME_ACCENT_OPTIONS,
  THEME_SURFACE_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type ChatMessage,
  type DarkThemePreferences,
  type MemoryItem,
  type ScheduleSettings,
  type UserSettings,
  type VoicePreferences,
} from './types';

const STORAGE_KEYS = {
  CLIENT_ID: 'mbf_client_id_v1',
  SETTINGS: 'mbf_settings_v1',
  VOICE_PREFS: 'mbf_voice_prefs_v1',
  THEME_PREFS: 'mbf_theme_prefs_v1',
  SCHEDULE: 'mbf_schedule_v1',
  CHARACTER_MALE: 'mbf_char_male_v1',
  CHARACTER_FEMALE: 'mbf_char_female_v1',
  AVATAR_MALE: 'mbf_avatar_male_v1',
  AVATAR_FEMALE: 'mbf_avatar_female_v1',
  MESSAGES_MALE: 'mbf_messages_male_v1',
  MESSAGES_FEMALE: 'mbf_messages_female_v1',
  MEMORIES_MALE: 'mbf_memories_male_v1',
  MEMORIES_FEMALE: 'mbf_memories_female_v1',
} as const;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  userName: 'Friend',
  preferredLanguage: 'auto',
  voiceLanguage: 'en-US',
};

export function getDefaultScheduleSettings(): ScheduleSettings {
  const tz =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      : 'UTC';
  return {
    autoMessagesEnabled: true,
    quietHoursEnabled: true,
    quietStart: '23:00',
    quietEnd: '07:30',
    timezone: tz,
    notificationFrequency: 'balanced',
    characters: {
      male: {
        enabled: true,
        morningEnabled: true,
        afternoonEnabled: true,
        eveningEnabled: true,
        nightEnabled: true,
        spontaneousEnabled: true,
        minIntervalMinutes: 90,
        maxIntervalMinutes: 210,
        nextScheduledAt: null,
        lastSentAt: null,
      },
      female: {
        enabled: true,
        morningEnabled: true,
        afternoonEnabled: true,
        eveningEnabled: true,
        nightEnabled: true,
        spontaneousEnabled: true,
        minIntervalMinutes: 105,
        maxIntervalMinutes: 240,
        nextScheduledAt: null,
        lastSentAt: null,
      },
    },
  };
}

export function getOrCreateClientId(): string {
  const existing = localStorage.getItem(STORAGE_KEYS.CLIENT_ID);
  if (existing) return existing;
  const created = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(STORAGE_KEYS.CLIENT_ID, created);
  return created;
}

export function loadLocalSchedule(): ScheduleSettings {
  const fallback = getDefaultScheduleSettings();
  const raw = localStorage.getItem(STORAGE_KEYS.SCHEDULE);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<ScheduleSettings>;
    return {
      ...fallback,
      ...parsed,
      characters: {
        male: { ...fallback.characters.male, ...(parsed.characters?.male || {}) },
        female: { ...fallback.characters.female, ...(parsed.characters?.female || {}) },
      },
    };
  } catch {
    return fallback;
  }
}

export function saveLocalSchedule(schedule: ScheduleSettings): void {
  localStorage.setItem(STORAGE_KEYS.SCHEDULE, JSON.stringify(schedule));
}

export const DEFAULT_CHARACTERS: Record<CharacterId, CharacterProfile> = {
  male: {
    id: 'male',
    name: 'Aarav',
    gender: 'male',
    statusText: 'Online',
    personality:
      'Calm, caring, friendly, and emotionally supportive. Sometimes funny and a little playful, speaking naturally like a close male best friend who checks on your day, chats about movies and music, and always has your back.',
    tone: 'Calm, caring, playful, and genuinely supportive',
    bio: 'Your close male AI best friend for real talks, easy laughs, music and movie chats, and steady support whenever you need it.',
    preferredLanguage: 'auto',
    photoDataUrl: null,
    updatedAt: Date.now(),
  },
  female: {
    id: 'female',
    name: 'Ananya',
    gender: 'female',
    statusText: 'Online',
    personality:
      'Calm, caring, sweet, and deeply supportive. Sometimes funny in a warm, natural way, speaking like a close female best friend who remembers the little things, asks about your day, and comforts you gently.',
    tone: 'Calm, sweet, warm, supportive, and lighthearted',
    bio: 'Your close female AI best friend for heartfelt check-ins, shared jokes, movie and playlist talks, and gentle comfort on hard days.',
    preferredLanguage: 'auto',
    photoDataUrl: null,
    updatedAt: Date.now(),
  },
};

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadLocalSettings(): UserSettings {
  const parsed = safeParse<Partial<UserSettings>>(
    localStorage.getItem(STORAGE_KEYS.SETTINGS),
    DEFAULT_USER_SETTINGS
  );
  return {
    userName: parsed.userName || DEFAULT_USER_SETTINGS.userName,
    preferredLanguage: parsed.preferredLanguage || DEFAULT_USER_SETTINGS.preferredLanguage,
    voiceLanguage: parsed.voiceLanguage || DEFAULT_USER_SETTINGS.voiceLanguage,
  };
}

export function saveLocalSettings(settings: UserSettings): void {
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  autoSpeakInChat: false,
  autoSpeakInVoiceMode: true,
  handsFreeTurnTaking: false,
  speechRate: 1.0,
  voiceUriByChar: {
    male: null,
    female: null,
  },
};

export function loadLocalVoicePreferences(): VoicePreferences {
  const parsed = safeParse<Partial<VoicePreferences>>(
    localStorage.getItem(STORAGE_KEYS.VOICE_PREFS),
    DEFAULT_VOICE_PREFERENCES
  );
  return {
    autoSpeakInChat: Boolean(parsed.autoSpeakInChat ?? DEFAULT_VOICE_PREFERENCES.autoSpeakInChat),
    autoSpeakInVoiceMode: Boolean(
      parsed.autoSpeakInVoiceMode ?? DEFAULT_VOICE_PREFERENCES.autoSpeakInVoiceMode
    ),
    handsFreeTurnTaking: Boolean(
      parsed.handsFreeTurnTaking ?? DEFAULT_VOICE_PREFERENCES.handsFreeTurnTaking
    ),
    speechRate:
      typeof parsed.speechRate === 'number' && parsed.speechRate >= 0.7 && parsed.speechRate <= 1.5
        ? parsed.speechRate
        : 1.0,
    voiceUriByChar: {
      male: parsed.voiceUriByChar?.male ?? null,
      female: parsed.voiceUriByChar?.female ?? null,
    },
  };
}

export function saveLocalVoicePreferences(prefs: VoicePreferences): void {
  localStorage.setItem(STORAGE_KEYS.VOICE_PREFS, JSON.stringify(prefs));
}

export const DEFAULT_THEME_PREFERENCES: DarkThemePreferences = {
  surface: 'obsidian',
  accent: 'neon-purple',
  glow: 'balanced',
  ambientAura: true,
};

export function loadLocalThemePreferences(): DarkThemePreferences {
  const parsed = safeParse<Partial<DarkThemePreferences>>(
    localStorage.getItem(STORAGE_KEYS.THEME_PREFS),
    DEFAULT_THEME_PREFERENCES
  );
  return {
    surface: parsed.surface || DEFAULT_THEME_PREFERENCES.surface,
    accent: parsed.accent || DEFAULT_THEME_PREFERENCES.accent,
    glow: parsed.glow || DEFAULT_THEME_PREFERENCES.glow,
    ambientAura:
      typeof parsed.ambientAura === 'boolean'
        ? parsed.ambientAura
        : DEFAULT_THEME_PREFERENCES.ambientAura,
  };
}

export function saveLocalThemePreferences(prefs: DarkThemePreferences): void {
  localStorage.setItem(STORAGE_KEYS.THEME_PREFS, JSON.stringify(prefs));
}

export function applyDarkThemeToDocument(prefs: DarkThemePreferences): void {
  if (typeof document === 'undefined') return;
  const surfaceOpt =
    THEME_SURFACE_OPTIONS.find((s) => s.value === prefs.surface) || THEME_SURFACE_OPTIONS[0];
  const accentOpt =
    THEME_ACCENT_OPTIONS.find((a) => a.value === prefs.accent) || THEME_ACCENT_OPTIONS[0];

  const glowScale = prefs.glow === 'subtle' ? '0.45' : prefs.glow === 'vivid' ? '1.45' : '1';
  const auraOpacity = prefs.ambientAura ? '1' : '0';

  const root = document.documentElement;
  root.style.setProperty('--bg-pure', surfaceOpt.bgHex);
  root.style.setProperty('--bg-deep-purple', surfaceOpt.deepHex);
  root.style.setProperty('--accent-neon', accentOpt.accentHex);
  root.style.setProperty('--accent-bright', accentOpt.brightHex);
  root.style.setProperty('--accent-rgb', accentOpt.rgb);
  root.style.setProperty('--glow-scale', glowScale);
  root.style.setProperty('--aura-opacity', auraOpacity);
}

export function loadLocalAvatar(characterId: CharacterId): string | null {
  const key = characterId === 'male' ? STORAGE_KEYS.AVATAR_MALE : STORAGE_KEYS.AVATAR_FEMALE;
  return localStorage.getItem(key) || null;
}

export function saveLocalAvatar(characterId: CharacterId, dataUrl: string | null): void {
  const key = characterId === 'male' ? STORAGE_KEYS.AVATAR_MALE : STORAGE_KEYS.AVATAR_FEMALE;
  if (dataUrl) {
    localStorage.setItem(key, dataUrl);
  } else {
    localStorage.removeItem(key);
  }
}

export function loadLocalCharacter(characterId: CharacterId): CharacterProfile {
  const key = characterId === 'male' ? STORAGE_KEYS.CHARACTER_MALE : STORAGE_KEYS.CHARACTER_FEMALE;
  const fallback = DEFAULT_CHARACTERS[characterId];
  const parsed = safeParse<Partial<CharacterProfile>>(localStorage.getItem(key), fallback);
  const avatar = loadLocalAvatar(characterId);
  return {
    ...fallback,
    ...parsed,
    id: characterId,
    gender: characterId,
    photoDataUrl: avatar,
  };
}

export function saveLocalCharacter(profile: CharacterProfile): void {
  const key = profile.id === 'male' ? STORAGE_KEYS.CHARACTER_MALE : STORAGE_KEYS.CHARACTER_FEMALE;
  const { photoDataUrl, ...meta } = profile;
  localStorage.setItem(key, JSON.stringify(meta));
  saveLocalAvatar(profile.id, photoDataUrl);
}

export function loadLocalMessages(characterId: CharacterId): ChatMessage[] {
  const key = characterId === 'male' ? STORAGE_KEYS.MESSAGES_MALE : STORAGE_KEYS.MESSAGES_FEMALE;
  const list = safeParse<ChatMessage[]>(localStorage.getItem(key), []);
  if (!Array.isArray(list)) return [];
  return list
    .map((m) =>
      m.status === 'sending'
        ? {
            ...m,
            status: 'failed' as const,
            errorMessage: 'Message was interrupted before receiving a reply. Tap Retry to try again.',
          }
        : m
    )
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function saveLocalMessages(characterId: CharacterId, messages: ChatMessage[]): void {
  const key = characterId === 'male' ? STORAGE_KEYS.MESSAGES_MALE : STORAGE_KEYS.MESSAGES_FEMALE;
  localStorage.setItem(key, JSON.stringify(messages));
}

export function loadLocalMemories(characterId: CharacterId): MemoryItem[] {
  const key = characterId === 'male' ? STORAGE_KEYS.MEMORIES_MALE : STORAGE_KEYS.MEMORIES_FEMALE;
  const list = safeParse<MemoryItem[]>(localStorage.getItem(key), []);
  return Array.isArray(list) ? list.sort((a, b) => b.createdAt - a.createdAt) : [];
}

export function saveLocalMemories(characterId: CharacterId, memories: MemoryItem[]): void {
  const key = characterId === 'male' ? STORAGE_KEYS.MEMORIES_MALE : STORAGE_KEYS.MEMORIES_FEMALE;
  localStorage.setItem(key, JSON.stringify(memories));
}

/**
 * Compresses a user-uploaded photo to a crisp square-friendly JPEG data URL
 * so it persists reliably in localStorage without exceeding storage quotas.
 */
export async function compressUploadedPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format. Please choose a JPG, PNG, or WebP photo.'));
      img.onload = () => {
        const maxSize = 640;
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > maxSize) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          }
        } else if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.86);
        resolve(compressed);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function generateSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}
