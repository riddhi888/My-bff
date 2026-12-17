import { useCallback, useEffect, useRef, useState } from 'react';
import type { CharacterId, PreferredLanguage, VoiceLanguage } from './types';

export type PlaybackStatus = 'idle' | 'speaking' | 'paused';

export interface VoiceSupportSummary {
  ttsSupported: boolean;
  sttNativeSupported: boolean;
  bengaliAvailable: boolean;
  hindiAvailable: boolean;
  englishAvailable: boolean;
  voices: SpeechSynthesisVoice[];
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [altIndex: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const FEMALE_VOICE_HINTS = [
  'female',
  'woman',
  'ananya',
  'lekha',
  'tanisha',
  'kalpana',
  'heera',
  'swara',
  'nisha',
  'aditi',
  'raveena',
  'neerja',
  'samantha',
  'karen',
  'victoria',
  'zira',
  'aria',
  'jenny',
  'sonia',
  'natasha',
  'veena',
  'tessa',
  'moira',
  'fiona',
];

const MALE_VOICE_HINTS = [
  'male',
  'man',
  'rishi',
  'hemant',
  'prabhat',
  'madhur',
  'nabanita',
  'bashkar',
  'pradeep',
  'david',
  'mark',
  'alex',
  'daniel',
  'guy',
  'ryan',
  'thomas',
  'oliver',
  'george',
  'arthur',
  'aaron',
];

export function isTtsSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
}

export function isNativeSttSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

export function summarizeVoiceSupport(voices: SpeechSynthesisVoice[]): VoiceSupportSummary {
  const langs = voices.map((v) => v.lang.toLowerCase());
  return {
    ttsSupported: isTtsSupported(),
    sttNativeSupported: isNativeSttSupported(),
    bengaliAvailable: langs.some((l) => l.startsWith('bn')),
    hindiAvailable: langs.some((l) => l.startsWith('hi')),
    englishAvailable: langs.some((l) => l.startsWith('en')),
    voices,
  };
}

export function useBrowserVoices(): VoiceSupportSummary {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => {
    if (!isTtsSupported()) return [];
    return window.speechSynthesis.getVoices();
  });

  useEffect(() => {
    if (!isTtsSupported()) return;
    const update = () => {
      setVoices(window.speechSynthesis.getVoices());
    };
    update();
    window.speechSynthesis.addEventListener?.('voiceschanged', update);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', update);
    };
  }, []);

  return summarizeVoiceSupport(voices);
}

export function cleanTextForSpeech(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/[*_`~#<>]/g, ' ')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectSpeechLang(
  text: string,
  preferredLanguage: PreferredLanguage,
  voiceLanguage: VoiceLanguage
): string {
  const hasBengaliScript = /[\u0980-\u09FF]/.test(text);
  if (hasBengaliScript) {
    return voiceLanguage === 'bn-IN' ? 'bn-IN' : 'bn-BD';
  }

  const hasHindiScript = /[\u0900-\u097F]/.test(text);
  if (hasHindiScript) {
    return 'hi-IN';
  }

  if (preferredLanguage === 'bengali') return voiceLanguage === 'bn-IN' ? 'bn-IN' : 'bn-BD';
  if (preferredLanguage === 'hindi') return 'hi-IN';
  if (voiceLanguage === 'hi-IN') return 'hi-IN';
  if (voiceLanguage === 'bn-BD' || voiceLanguage === 'bn-IN') {
    // Latin script (e.g. Banglish) reads most naturally with en-IN / en-US when no Bengali script is present
    return 'en-IN';
  }
  return 'en-US';
}

export function pickVoiceForCharacter(
  voices: SpeechSynthesisVoice[],
  targetLang: string,
  gender: CharacterId,
  preferredVoiceURI?: string | null
): { voice: SpeechSynthesisVoice | null; exactLangAvailable: boolean } {
  if (voices.length === 0) {
    return { voice: null, exactLangAvailable: false };
  }

  const baseLang = targetLang.split('-')[0].toLowerCase();

  if (preferredVoiceURI) {
    const manual = voices.find((v) => v.voiceURI === preferredVoiceURI);
    if (manual && manual.lang.toLowerCase().startsWith(baseLang)) {
      return { voice: manual, exactLangAvailable: true };
    }
  }

  const langMatched = voices.filter((v) => v.lang.toLowerCase().startsWith(baseLang));
  const exactLangAvailable = langMatched.length > 0;

  // Fallback chain if Bengali/Hindi voice isn't installed on device
  let pool = langMatched;
  if (pool.length === 0 && baseLang === 'bn') {
    pool = voices.filter((v) => v.lang.toLowerCase() === 'en-in');
  }
  if (pool.length === 0) {
    pool = voices.filter((v) => v.lang.toLowerCase().startsWith('en'));
  }
  if (pool.length === 0) {
    pool = voices;
  }

  const targetLower = targetLang.toLowerCase();
  const desiredHints = gender === 'female' ? FEMALE_VOICE_HINTS : MALE_VOICE_HINTS;
  const oppositeHints = gender === 'female' ? MALE_VOICE_HINTS : FEMALE_VOICE_HINTS;

  const scored = pool.map((v) => {
    let score = 0;
    const name = v.name.toLowerCase();
    const lang = v.lang.toLowerCase();
    if (lang === targetLower) score += 25;
    else if (lang.startsWith(baseLang)) score += 15;
    if (desiredHints.some((h) => name.includes(h))) score += 20;
    if (oppositeHints.some((h) => name.includes(h))) score -= 18;
    if (name.includes('google') || name.includes('natural')) score += 6;
    if (v.default) score += 2;
    return { v, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    voice: scored[0]?.v || null,
    exactLangAvailable,
  };
}

function splitIntoSpeechChunks(text: string): string[] {
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) return [];
  const rawParts = cleaned.split(/(?<=[.!?।\n])\s+/);
  const chunks: string[] = [];
  let buffer = '';

  for (const part of rawParts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if ((buffer + ' ' + trimmed).trim().length <= 180) {
      buffer = (buffer + ' ' + trimmed).trim();
    } else {
      if (buffer) chunks.push(buffer);
      if (trimmed.length <= 180) {
        buffer = trimmed;
      } else {
        // Hard-split very long clauses at commas or spaces
        const words = trimmed.split(/\s+/);
        let sub = '';
        for (const w of words) {
          if ((sub + ' ' + w).trim().length > 170) {
            if (sub) chunks.push(sub);
            sub = w;
          } else {
            sub = (sub + ' ' + w).trim();
          }
        }
        buffer = sub;
      }
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}

export interface SpeakOptions {
  messageId: string;
  characterId: CharacterId;
  text: string;
  preferredLanguage: PreferredLanguage;
  voiceLanguage: VoiceLanguage;
  speechRate: number;
  preferredVoiceURI?: string | null;
  onComplete?: () => void;
  onUnavailableNotice?: (msg: string) => void;
}

export function useVoicePlayback() {
  const support = useBrowserVoices();
  const [status, setStatus] = useState<PlaybackStatus>('idle');
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [activeCharacterId, setActiveCharacterId] = useState<CharacterId | null>(null);
  const [activeVoiceLabel, setActiveVoiceLabel] = useState<string | null>(null);

  const sessionIdRef = useRef(0);
  const chunksRef = useRef<string[]>([]);
  const chunkIndexRef = useRef(0);
  const currentOptionsRef = useRef<SpeakOptions | null>(null);
  const currentVoiceRef = useRef<{ voice: SpeechSynthesisVoice | null; lang: string }>({
    voice: null,
    lang: 'en-US',
  });

  const stop = useCallback(() => {
    sessionIdRef.current += 1;
    chunksRef.current = [];
    chunkIndexRef.current = 0;
    currentOptionsRef.current = null;
    if (isTtsSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setStatus('idle');
    setActiveMessageId(null);
    setActiveCharacterId(null);
    setActiveVoiceLabel(null);
  }, []);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      if (isTtsSupported()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const speakChunkAtIndex = useCallback(
    (index: number, sessionId: number) => {
      if (sessionId !== sessionIdRef.current) return;
      const chunks = chunksRef.current;
      const opts = currentOptionsRef.current;
      if (!opts || index >= chunks.length || !isTtsSupported()) {
        if (sessionId === sessionIdRef.current) {
          setStatus('idle');
          setActiveMessageId(null);
          setActiveCharacterId(null);
          setActiveVoiceLabel(null);
          opts?.onComplete?.();
        }
        return;
      }

      chunkIndexRef.current = index;
      const utterance = new SpeechSynthesisUtterance(chunks[index]);
      const { voice, lang } = currentVoiceRef.current;
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = lang;
      }
      utterance.rate = opts.speechRate;
      utterance.pitch = opts.characterId === 'female' ? 1.05 : 0.94;

      utterance.onend = () => {
        if (sessionId !== sessionIdRef.current) return;
        speakChunkAtIndex(index + 1, sessionId);
      };

      utterance.onerror = (ev) => {
        if (sessionId !== sessionIdRef.current) return;
        if (ev.error === 'interrupted' || ev.error === 'canceled') return;
        setStatus('idle');
        setActiveMessageId(null);
        setActiveCharacterId(null);
        setActiveVoiceLabel(null);
      };

      window.speechSynthesis.speak(utterance);
    },
    []
  );

  const play = useCallback(
    (opts: SpeakOptions) => {
      if (!isTtsSupported()) {
        opts.onUnavailableNotice?.('Text-to-speech is not supported in this browser.');
        return;
      }

      const chunks = splitIntoSpeechChunks(opts.text);
      if (chunks.length === 0) return;

      sessionIdRef.current += 1;
      const mySession = sessionIdRef.current;

      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }

      const voices = window.speechSynthesis.getVoices();
      const targetLang = detectSpeechLang(opts.text, opts.preferredLanguage, opts.voiceLanguage);
      const { voice, exactLangAvailable } = pickVoiceForCharacter(
        voices,
        targetLang,
        opts.characterId,
        opts.preferredVoiceURI
      );

      if (targetLang.startsWith('bn') && !exactLangAvailable) {
        opts.onUnavailableNotice?.(
          'No native Bengali TTS voice is installed on this browser; using fallback voice.'
        );
      }

      chunksRef.current = chunks;
      chunkIndexRef.current = 0;
      currentOptionsRef.current = opts;
      currentVoiceRef.current = { voice, lang: targetLang };

      setStatus('speaking');
      setActiveMessageId(opts.messageId);
      setActiveCharacterId(opts.characterId);
      setActiveVoiceLabel(voice ? `${voice.name} (${voice.lang})` : targetLang);

      speakChunkAtIndex(0, mySession);
    },
    [speakChunkAtIndex]
  );

  const pause = useCallback(() => {
    if (!isTtsSupported() || status !== 'speaking') return;
    try {
      window.speechSynthesis.pause();
    } catch {
      // ignore
    }
    setStatus('paused');
  }, [status]);

  const resume = useCallback(() => {
    if (!isTtsSupported() || status !== 'paused') return;
    setStatus('speaking');
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        return;
      }
    } catch {
      // fall through to chunk replay
    }

    // Fallback for browsers where speechSynthesis.pause cancels utterance
    const currentIndex = chunkIndexRef.current;
    const mySession = sessionIdRef.current;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    speakChunkAtIndex(currentIndex, mySession);
  }, [status, speakChunkAtIndex]);

  const toggleMessage = useCallback(
    (opts: SpeakOptions) => {
      if (activeMessageId === opts.messageId) {
        if (status === 'speaking') {
          pause();
          return;
        }
        if (status === 'paused') {
          resume();
          return;
        }
      }
      play(opts);
    },
    [activeMessageId, status, pause, resume, play]
  );

  return {
    support,
    status,
    activeMessageId,
    activeCharacterId,
    activeVoiceLabel,
    play,
    pause,
    resume,
    stop,
    toggleMessage,
  };
}

export interface SpeechInputHookOptions {
  language: VoiceLanguage;
  continuous?: boolean;
  onFinalTranscript?: (text: string) => void;
  onInterimTranscript?: (text: string) => void;
  onNotify?: (msg: string) => void;
}

export function useSpeechRecognitionInput({
  language,
  continuous = true,
  onFinalTranscript,
  onInterimTranscript,
  onNotify,
}: SpeechInputHookOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [interimText, setInterimText] = useState('');

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const finalAccRef = useRef('');
  const latestTranscriptRef = useRef('');

  const callbacksRef = useRef({ onFinalTranscript, onInterimTranscript, onNotify });
  callbacksRef.current = { onFinalTranscript, onInterimTranscript, onNotify };

  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    setIsRecording(false);
  }, []);

  useEffect(() => {
    return () => {
      stopListening();
    };
  }, [stopListening]);

  const startMediaRecorderFallback = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setIsRecording(false);
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 100) return;

        setIsTranscribing(true);
        try {
          const reader = new FileReader();
          const base64 = await new Promise<string>((resolve, reject) => {
            reader.onerror = () => reject(new Error('Failed to read audio'));
            reader.onload = () => {
              const res = String(reader.result || '');
              const idx = res.indexOf(',');
              resolve(idx >= 0 ? res.slice(idx + 1) : res);
            };
            reader.readAsDataURL(blob);
          });

          const response = await fetch('/api/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64: base64,
              mimeType,
              languageHint: language,
            }),
          });
          const data = await response.json();
          if (!response.ok) {
            throw new Error(data.error || 'Voice transcription failed');
          }
          const transcript = String(data.transcript || '').trim();
          if (transcript) {
            callbacksRef.current.onFinalTranscript?.(transcript);
          } else {
            callbacksRef.current.onNotify?.('Could not hear speech clearly. Try again.');
          }
        } catch (err) {
          callbacksRef.current.onNotify?.(
            err instanceof Error ? err.message : 'Voice transcription failed'
          );
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start();
      setIsRecording(true);
    } catch {
      setIsRecording(false);
      callbacksRef.current.onNotify?.('Microphone permission is required for voice input.');
    }
  }, [language]);

  const startListening = useCallback(() => {
    if (isRecording || isTranscribing) return;
    finalAccRef.current = '';
    latestTranscriptRef.current = '';
    setInterimText('');

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        const recognition = new SpeechRec();
        recognition.lang = language || 'en-US';
        recognition.interimResults = true;
        recognition.continuous = continuous;

        recognition.onresult = (event: SpeechRecognitionEventLike) => {
          let finalized = '';
          let interim = '';
          for (let i = 0; i < event.results.length; i++) {
            const txt = event.results[i][0]?.transcript || '';
            if (event.results[i].isFinal) {
              finalized += (finalized ? ' ' : '') + txt.trim();
            } else {
              interim += (interim ? ' ' : '') + txt.trim();
            }
          }
          finalAccRef.current = finalized.trim();
          const combined = [finalized, interim].filter(Boolean).join(' ').trim();
          latestTranscriptRef.current = combined;
          setInterimText(combined);
          callbacksRef.current.onInterimTranscript?.(combined);
        };

        recognition.onerror = (event) => {
          recognitionRef.current = null;
          setIsRecording(false);
          if (event.error === 'not-allowed' || event.error === 'audio-capture') {
            callbacksRef.current.onNotify?.(
              'Microphone access denied. Please allow microphone permissions.'
            );
          } else if (event.error === 'network' || event.error === 'service-not-allowed') {
            void startMediaRecorderFallback();
          }
        };

        recognition.onend = () => {
          recognitionRef.current = null;
          setIsRecording(false);
          const finalOut = (finalAccRef.current || latestTranscriptRef.current).trim();
          finalAccRef.current = '';
          latestTranscriptRef.current = '';
          setInterimText('');
          if (finalOut) {
            callbacksRef.current.onFinalTranscript?.(finalOut);
          }
        };

        recognitionRef.current = recognition;
        recognition.start();
        setIsRecording(true);
        return;
      } catch {
        // Fallback below
      }
    }

    void startMediaRecorderFallback();
  }, [isRecording, isTranscribing, language, continuous, startMediaRecorderFallback]);

  const toggleListening = useCallback(() => {
    if (isRecording) {
      stopListening();
    } else {
      startListening();
    }
  }, [isRecording, stopListening, startListening]);

  return {
    isRecording,
    isTranscribing,
    interimText,
    startListening,
    stopListening,
    toggleListening,
  };
}
