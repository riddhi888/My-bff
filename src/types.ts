export type CharacterId = 'male' | 'female';

export type PreferredLanguage = 'auto' | 'english' | 'bengali' | 'banglish' | 'hindi';

export type VoiceLanguage = 'en-US' | 'bn-BD' | 'bn-IN' | 'hi-IN';

export type MemoryCategory =
  | 'Personal'
  | 'Interests'
  | 'Favorites'
  | 'Preferences'
  | 'Events'
  | 'Emotional'
  | 'Conversations'
  | 'Inside Jokes'
  | 'Goals'
  | 'Moments';

export type NavTab = 'home' | 'chats' | 'voice' | 'memories' | 'settings';

export interface CharacterProfile {
  id: CharacterId;
  name: string;
  gender: 'male' | 'female';
  statusText: string;
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: PreferredLanguage;
  photoDataUrl: string | null;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  characterId: CharacterId;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  status?: 'sending' | 'sent' | 'failed';
  errorMessage?: string;
}

export interface MemoryItem {
  id: string;
  characterId: CharacterId;
  content: string;
  category: MemoryCategory;
  pinned: boolean;
  source: 'auto' | 'manual';
  createdAt: number;
  updatedAt: number;
}

export interface UserSettings {
  userName: string;
  preferredLanguage: PreferredLanguage;
  voiceLanguage: VoiceLanguage;
}

export interface VoicePreferences {
  autoSpeakInChat: boolean;
  autoSpeakInVoiceMode: boolean;
  handsFreeTurnTaking: boolean;
  speechRate: number;
  voiceUriByChar: Record<CharacterId, string | null>;
}

export type ThemeSurfacePreset = 'obsidian' | 'void' | 'velvet';
export type ThemeAccentPreset = 'neon-purple' | 'electric-violet' | 'royal-orchid' | 'amethyst';
export type ThemeGlowLevel = 'subtle' | 'balanced' | 'vivid';

export interface DarkThemePreferences {
  surface: ThemeSurfacePreset;
  accent: ThemeAccentPreset;
  glow: ThemeGlowLevel;
  ambientAura: boolean;
}

export const THEME_SURFACE_OPTIONS: Array<{
  value: ThemeSurfacePreset;
  label: string;
  bgHex: string;
  deepHex: string;
}> = [
  { value: 'obsidian', label: 'Pure Black', bgHex: '#050505', deepHex: '#18052B' },
  { value: 'void', label: 'Midnight Void', bgHex: '#020106', deepHex: '#140424' },
  { value: 'velvet', label: 'Dark Plum', bgHex: '#090311', deepHex: '#21073A' },
];

export const THEME_ACCENT_OPTIONS: Array<{
  value: ThemeAccentPreset;
  label: string;
  accentHex: string;
  brightHex: string;
  rgb: string;
}> = [
  { value: 'neon-purple', label: 'Neon Purple', accentHex: '#A855F7', brightHex: '#C084FC', rgb: '168, 85, 247' },
  { value: 'electric-violet', label: 'Electric Violet', accentHex: '#8B5CF6', brightHex: '#A78BFA', rgb: '139, 92, 246' },
  { value: 'royal-orchid', label: 'Royal Orchid', accentHex: '#C084FC', brightHex: '#E9D5FF', rgb: '192, 132, 252' },
  { value: 'amethyst', label: 'Deep Amethyst', accentHex: '#9333EA', brightHex: '#C084FC', rgb: '147, 51, 234' },
];

export type NotificationFrequency = 'low' | 'balanced' | 'frequent';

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
  notificationFrequency: NotificationFrequency;
  characters: Record<CharacterId, CharacterScheduleConfig>;
}

export const FREQUENCY_OPTIONS: {
  value: NotificationFrequency;
  label: string;
  description: string;
}[] = [
  {
    value: 'low',
    label: 'Gentle (1–2 / day)',
    description: 'Occasional calm check-ins with longer gaps',
  },
  {
    value: 'balanced',
    label: 'Balanced (3–4 / day)',
    description: 'Morning, afternoon, evening, or night check-ins',
  },
  {
    value: 'frequent',
    label: 'Active (6–8 / day)',
    description: 'Frequent spontaneous texts throughout active hours',
  },
];

// Validation limits synchronized with firebase-blueprint.json
export const FIELD_LIMITS = {
  USER_NAME_MAX: 60,
  CHARACTER_NAME_MAX: 40,
  STATUS_TEXT_MAX: 60,
  PERSONALITY_MAX: 400,
  TONE_MAX: 120,
  BIO_MAX: 500,
  MESSAGE_CONTENT_MAX: 8000,
  MEMORY_CONTENT_MAX: 600,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
} as const;

export const MEMORY_CATEGORIES: MemoryCategory[] = [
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
];

export const LANGUAGE_OPTIONS: { value: PreferredLanguage; label: string; hint: string }[] = [
  { value: 'auto', label: 'Auto Multilingual', hint: 'Matches Bengali, Banglish, Hindi & English' },
  { value: 'banglish', label: 'Banglish', hint: 'Bengali in English script' },
  { value: 'bengali', label: 'Bengali (বাংলা)', hint: 'Natural Bengali script' },
  { value: 'hindi', label: 'Hindi / Hinglish', hint: 'Natural Hindi & Hinglish' },
  { value: 'english', label: 'English', hint: 'Conversational English' },
];

export const VOICE_LANGUAGE_OPTIONS: { value: VoiceLanguage; label: string }[] = [
  { value: 'en-US', label: 'English / Banglish (en-US)' },
  { value: 'bn-BD', label: 'Bengali - Bangladesh (bn-BD)' },
  { value: 'bn-IN', label: 'Bengali - India (bn-IN)' },
  { value: 'hi-IN', label: 'Hindi (hi-IN)' },
];
