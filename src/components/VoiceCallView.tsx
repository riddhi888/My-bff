import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  MessageCircle,
  Mic,
  MicOff,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  VOICE_LANGUAGE_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type ChatMessage,
  type UserSettings,
  type VoiceLanguage,
  type VoicePreferences,
} from '../types';
import { useSpeechRecognitionInput, type useVoicePlayback } from '../voice';
import { CharacterAvatar } from './CharacterAvatar';

interface VoiceCallViewProps {
  activeCharacterId: CharacterId;
  characters: Record<CharacterId, CharacterProfile>;
  messages: ChatMessage[];
  settings: UserSettings;
  voicePrefs: VoicePreferences;
  isThinking: boolean;
  chatError?: string | null;
  playback: ReturnType<typeof useVoicePlayback>;
  onSelectCharacter: (id: CharacterId) => void;
  onSendMessage: (text: string) => Promise<ChatMessage | null | void>;
  onRetryMessage?: (messageId: string) => Promise<ChatMessage | null | void>;
  onVoiceLanguageChange: (lang: VoiceLanguage) => void;
  onUpdateVoicePrefs: (next: VoicePreferences) => void;
  onOpenTextChat: () => void;
  onNotify: (msg: string) => void;
}

const SPEED_STEPS = [0.9, 1.0, 1.15] as const;

export const VoiceCallView: React.FC<VoiceCallViewProps> = ({
  activeCharacterId,
  characters,
  messages,
  settings,
  voicePrefs,
  isThinking,
  chatError,
  playback,
  onSelectCharacter,
  onSendMessage,
  onRetryMessage,
  onVoiceLanguageChange,
  onUpdateVoicePrefs,
  onOpenTextChat,
  onNotify,
}) => {
  const character = characters[activeCharacterId];
  const [showVoicePicker, setShowVoicePicker] = useState(false);
  const [showRecentTranscripts, setShowRecentTranscripts] = useState(false);

  const handsFreeRef = useRef(voicePrefs.handsFreeTurnTaking);
  handsFreeRef.current = voicePrefs.handsFreeTurnTaking;

  const autoSpeakRef = useRef(voicePrefs.autoSpeakInVoiceMode);
  autoSpeakRef.current = voicePrefs.autoSpeakInVoiceMode;

  const charRef = useRef(character);
  charRef.current = character;

  const prefsRef = useRef(voicePrefs);
  prefsRef.current = voicePrefs;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const startListeningRef = useRef<() => void>(() => undefined);

  const latestAssistantMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return messages[i];
    }
    return null;
  }, [messages]);

  const latestUserMsg = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i];
    }
    return null;
  }, [messages]);

  const handleSpokenTurn = async (spokenText: string) => {
    const clean = spokenText.trim();
    if (!clean || isThinking) return;

    const reply = await onSendMessage(clean);
    if (reply && autoSpeakRef.current) {
      const activeChar = charRef.current;
      const curPrefs = prefsRef.current;
      const curSettings = settingsRef.current;
      playback.play({
        messageId: reply.id,
        characterId: activeChar.id,
        text: reply.content,
        preferredLanguage: activeChar.preferredLanguage || curSettings.preferredLanguage,
        voiceLanguage: curSettings.voiceLanguage,
        speechRate: curPrefs.speechRate,
        preferredVoiceURI: curPrefs.voiceUriByChar[activeChar.id],
        onUnavailableNotice: onNotify,
        onComplete: () => {
          if (handsFreeRef.current) {
            setTimeout(() => {
              startListeningRef.current();
            }, 450);
          }
        },
      });
    }
  };

  const {
    isRecording,
    isTranscribing,
    interimText,
    startListening,
    stopListening,
    toggleListening,
  } = useSpeechRecognitionInput({
    language: settings.voiceLanguage,
    continuous: false,
    onFinalTranscript: (transcript) => {
      void handleSpokenTurn(transcript);
    },
    onNotify,
  });

  startListeningRef.current = startListening;

  // Stop active listening/playback when switching characters
  useEffect(() => {
    stopListening();
    playback.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCharacterId]);

  const isPlayingCurrentChar =
    playback.activeCharacterId === activeCharacterId && playback.status === 'speaking';
  const isPausedCurrentChar =
    playback.activeCharacterId === activeCharacterId && playback.status === 'paused';

  const handlePlayPauseReply = () => {
    if (isPlayingCurrentChar) {
      playback.pause();
      return;
    }
    if (isPausedCurrentChar) {
      playback.resume();
      return;
    }
    if (!latestAssistantMsg) {
      onNotify(`Tap the microphone to start talking with ${character.name}.`);
      return;
    }
    playback.play({
      messageId: latestAssistantMsg.id,
      characterId: activeCharacterId,
      text: latestAssistantMsg.content,
      preferredLanguage: character.preferredLanguage || settings.preferredLanguage,
      voiceLanguage: settings.voiceLanguage,
      speechRate: voicePrefs.speechRate,
      preferredVoiceURI: voicePrefs.voiceUriByChar[activeCharacterId],
      onUnavailableNotice: onNotify,
    });
  };

  const handleToggleMic = () => {
    // Interrupt AI voice cleanly if user taps mic while friend is speaking
    if (playback.status !== 'idle') {
      playback.stop();
    }
    toggleListening();
  };

  const cycleSpeechRate = () => {
    const idx = SPEED_STEPS.indexOf(voicePrefs.speechRate as (typeof SPEED_STEPS)[number]);
    const nextRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    onUpdateVoicePrefs({ ...voicePrefs, speechRate: nextRate });
  };

  const activeLangOption =
    VOICE_LANGUAGE_OPTIONS.find((o) => o.value === settings.voiceLanguage) ||
    VOICE_LANGUAGE_OPTIONS[0];

  const statusText = isRecording
    ? `Listening (${activeLangOption.value})...`
    : isTranscribing
      ? 'Transcribing your voice...'
      : isThinking
        ? `${character.name} is thinking...`
        : isPlayingCurrentChar
          ? `Speaking (${playback.activeVoiceLabel || 'Browser Voice'})`
          : isPausedCurrentChar
            ? 'Voice paused — tap Play to resume'
            : `Tap microphone to talk with ${character.name}`;

  const matchingVoicesForSettings = useMemo(() => {
    const all = playback.support.voices;
    const filtered = all.filter((v) => {
      const l = v.lang.toLowerCase();
      return l.startsWith('bn') || l.startsWith('hi') || l.startsWith('en');
    });
    return filtered.length > 0 ? filtered : all;
  }, [playback.support.voices]);

  return (
    <div className="mx-auto w-full max-w-3xl flex-1 min-h-0 flex flex-col px-4 pt-4 pb-6 sm:px-6 justify-between gap-4">
      {/* Top Character Switcher & Language Controls */}
      <div className="space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-1.5 rounded-2xl bg-[#11041E] border border-[#A855F7]/25 p-1">
            {(['male', 'female'] as CharacterId[]).map((cid) => {
              const c = characters[cid];
              const selected = activeCharacterId === cid;
              return (
                <button
                  key={cid}
                  type="button"
                  onClick={() => onSelectCharacter(cid)}
                  className={`flex-1 min-w-0 min-h-[44px] px-2.5 sm:px-3 rounded-xl flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-semibold transition-all whitespace-nowrap truncate ${
                    selected
                      ? 'neon-button text-white'
                      : 'text-[#C4B5FD] hover:text-white hover:bg-[#18052B]'
                  }`}
                >
                  <CharacterAvatar character={c} size="sm" />
                  <span className="truncate">
                    {c.name} ({cid === 'male' ? 'Male' : 'Female'})
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onOpenTextChat}
            className="min-h-[48px] min-w-[48px] px-3.5 rounded-2xl border border-[#A855F7]/30 bg-[#120420] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-1.5 shrink-0"
            title="Switch to Text Chat"
            aria-label="Switch to Text Chat"
          >
            <MessageCircle className="w-4 h-4 text-[#C084FC]" />
            <span className="hidden sm:inline">Text Chat</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <select
            value={settings.voiceLanguage}
            onChange={(e) => onVoiceLanguageChange(e.target.value as VoiceLanguage)}
            aria-label="Voice conversation language"
            className="min-h-[42px] flex-1 sm:flex-none rounded-xl border border-[#A855F7]/30 bg-[#0A0312] px-3 text-xs sm:text-sm text-white focus:outline-none focus:border-[#A855F7]"
          >
            {VOICE_LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[#0A0312]">
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowVoicePicker((v) => !v)}
            className="min-h-[42px] px-3.5 rounded-xl border border-[#A855F7]/30 bg-[#0A0312] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] inline-flex items-center gap-1.5"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#C084FC]" />
            <span>Voices</span>
            {showVoicePicker ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Collapsible Browser Voice Availability & Selection */}
        {showVoicePicker && (
          <div className="neon-card rounded-2xl p-4 space-y-3 animate-message-in">
            <div className="text-xs text-[#C4B5FD] flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                English TTS:{' '}
                <strong className={playback.support.englishAvailable ? 'text-[#4ADE80]' : 'text-[#A998C9]'}>
                  {playback.support.englishAvailable ? 'Available' : 'Default'}
                </strong>
              </span>
              <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
              <span>
                Hindi TTS:{' '}
                <strong className={playback.support.hindiAvailable ? 'text-[#4ADE80]' : 'text-[#A998C9]'}>
                  {playback.support.hindiAvailable ? 'Available' : 'Fallback'}
                </strong>
              </span>
              <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
              <span>
                Bengali TTS:{' '}
                <strong className={playback.support.bengaliAvailable ? 'text-[#4ADE80]' : 'text-amber-300'}>
                  {playback.support.bengaliAvailable ? 'Available' : 'Not installed in browser'}
                </strong>
              </span>
            </div>

            <label className="block">
              <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                Free Browser Voice for {character.name}
              </span>
              <select
                value={voicePrefs.voiceUriByChar[activeCharacterId] || ''}
                onChange={(e) =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    voiceUriByChar: {
                      ...voicePrefs.voiceUriByChar,
                      [activeCharacterId]: e.target.value || null,
                    },
                  })
                }
                className="w-full min-h-[42px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3 text-xs text-white focus:outline-none focus:border-[#A855F7]"
              >
                <option value="" className="bg-[#0A0312]">
                  Auto-select best {activeCharacterId === 'male' ? 'male' : 'female'} voice for reply language
                </option>
                {matchingVoicesForSettings.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI} className="bg-[#0A0312]">
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>

      {/* Central Ambient Avatar Stage + Live Captions */}
      <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-5 py-2 overflow-y-auto">
        <div className="relative flex items-center justify-center">
          {/* Smooth compositor-only aura rings */}
          {(isRecording || isPlayingCurrentChar) && (
            <>
              <span
                aria-hidden="true"
                className="absolute h-44 w-44 rounded-full border border-[#A855F7]/45 bg-[#A855F7]/10 animate-ping"
              />
              <span
                aria-hidden="true"
                className="absolute h-36 w-36 rounded-full border border-[#C084FC]/60 shadow-[0_0_40px_rgba(168,85,247,0.65)]"
              />
            </>
          )}
          <div className="relative z-10 rounded-3xl p-1">
            <CharacterAvatar character={character} size="xl" showOnlineIndicator />
          </div>
        </div>

        <div className="text-center space-y-1 max-w-md px-2">
          <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
            {character.name}
          </h2>
          <p className="text-xs sm:text-sm text-[#C084FC] font-medium">{statusText}</p>
        </div>

        {/* Live Transcript & Reply Caption Card */}
        <div className="w-full max-w-xl neon-card rounded-3xl p-4 sm:p-5 space-y-3">
          {interimText ? (
            <div className="text-sm text-white leading-relaxed">
              <span className="text-xs font-semibold text-[#C084FC] block mb-1">
                Listening to you...
              </span>
              {interimText}
            </div>
          ) : (
            <>
              {latestUserMsg && (
                <div className="text-xs sm:text-sm text-[#A998C9] leading-relaxed">
                  <span className="text-[#C4B5FD] font-semibold">You: </span>
                  {latestUserMsg.content}
                </div>
              )}

              {chatError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-950/45 px-3 py-2 text-xs text-rose-100 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span>{chatError}</span>
                  </span>
                  {latestUserMsg?.status === 'failed' && onRetryMessage && (
                    <button
                      type="button"
                      disabled={isThinking}
                      onClick={() => void onRetryMessage(latestUserMsg.id)}
                      className="px-2.5 py-1 rounded-lg bg-rose-500/30 hover:bg-rose-500/45 border border-rose-400/50 text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Retry</span>
                    </button>
                  )}
                </div>
              )}

              {latestAssistantMsg ? (
                <div className="pt-2 border-t border-[#A855F7]/15">
                  <div className="flex items-start justify-between gap-3">
                    <div className="text-sm sm:text-base text-[#F5F3FF] leading-relaxed">
                      <span className="text-[#C084FC] font-semibold">{character.name}: </span>
                      {latestAssistantMsg.content}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-[#A998C9] text-center py-2">
                  No voice messages with {character.name} yet. Tap the microphone and say hello in English, Banglish, Bengali, or Hindi.
                </p>
              )}

              {messages.length > 2 && (
                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowRecentTranscripts((v) => !v)}
                    className="text-xs font-medium text-[#C084FC] hover:text-white transition-colors"
                  >
                    {showRecentTranscripts ? 'Hide recent turns' : `Show recent (${Math.min(messages.length, 6)})`}
                  </button>
                </div>
              )}

              {showRecentTranscripts && (
                <div className="pt-2 border-t border-[#A855F7]/15 max-h-40 overflow-y-auto space-y-2">
                  {messages.slice(-6).map((m) => (
                    <div key={m.id} className="text-xs leading-relaxed text-[#D8CCF5]">
                      <span className="font-semibold text-[#C084FC]">
                        {m.role === 'user' ? 'You' : character.name}:{' '}
                      </span>
                      {m.content}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bottom Voice Controls Dock */}
      <div className="shrink-0 space-y-3">
        {/* Primary Action Row: Play/Pause, Central Mic, Stop */}
        <div className="flex items-center justify-center gap-4 sm:gap-6">
          <button
            type="button"
            onClick={handlePlayPauseReply}
            disabled={!latestAssistantMsg}
            className="min-h-[52px] min-w-[52px] px-4 rounded-2xl border border-[#A855F7]/35 bg-[#140524] hover:bg-[#1E0838] text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-40"
            aria-label={
              isPlayingCurrentChar
                ? 'Pause voice'
                : isPausedCurrentChar
                  ? 'Resume voice'
                  : 'Play latest reply'
            }
          >
            {isPlayingCurrentChar ? (
              <>
                <Pause className="w-5 h-5 text-[#C084FC]" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="w-5 h-5 text-[#C084FC]" />
                <span>{isPausedCurrentChar ? 'Resume' : 'Play'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleMic}
            disabled={isThinking || isTranscribing}
            className={`h-[68px] w-[68px] rounded-full flex items-center justify-center transition-all disabled:opacity-50 ${
              isRecording
                ? 'bg-rose-600 text-white shadow-[0_0_32px_rgba(225,29,72,0.75)] scale-105'
                : 'neon-button text-white'
            }`}
            aria-label={isRecording ? 'Stop speaking and send' : 'Start speaking'}
            title={isRecording ? 'Tap to stop & send' : 'Tap to speak'}
          >
            {isRecording ? <MicOff className="w-7 h-7" /> : <Mic className="w-7 h-7" />}
          </button>

          <button
            type="button"
            onClick={() => playback.stop()}
            disabled={playback.status === 'idle'}
            className="min-h-[52px] min-w-[52px] px-4 rounded-2xl border border-[#A855F7]/35 bg-[#140524] hover:bg-[#1E0838] text-xs font-semibold text-[#E9D5FF] inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-35"
            aria-label="Stop voice playback"
          >
            <Square className="w-4 h-4 text-[#C084FC]" />
            <span>Stop</span>
          </button>
        </div>

        {/* Secondary Voice Toggles */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() =>
              onUpdateVoicePrefs({
                ...voicePrefs,
                autoSpeakInVoiceMode: !voicePrefs.autoSpeakInVoiceMode,
              })
            }
            className={`min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              voicePrefs.autoSpeakInVoiceMode
                ? 'border-[#A855F7] bg-[#18052B] text-white'
                : 'border-[#A855F7]/25 bg-[#0A0312] text-[#9A8AB8]'
            }`}
          >
            {voicePrefs.autoSpeakInVoiceMode ? (
              <Volume2 className="w-3.5 h-3.5 text-[#C084FC]" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
            <span>Auto-Speak: {voicePrefs.autoSpeakInVoiceMode ? 'On' : 'Off'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onUpdateVoicePrefs({
                ...voicePrefs,
                handsFreeTurnTaking: !voicePrefs.handsFreeTurnTaking,
              })
            }
            className={`min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
              voicePrefs.handsFreeTurnTaking
                ? 'border-[#A855F7] bg-[#18052B] text-white'
                : 'border-[#A855F7]/25 bg-[#0A0312] text-[#9A8AB8]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5 text-[#C084FC]" />
            <span>Hands-Free: {voicePrefs.handsFreeTurnTaking ? 'On' : 'Off'}</span>
          </button>

          <button
            type="button"
            onClick={cycleSpeechRate}
            className="min-h-[40px] px-3 rounded-xl border border-[#A855F7]/30 bg-[#0A0312] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] font-mono-num"
            title="Cycle speech playback speed"
          >
            {voicePrefs.speechRate.toFixed(2).replace(/\.00$/, '.0')}x
          </button>
        </div>
      </div>
    </div>
  );
};
