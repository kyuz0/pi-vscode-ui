/** Transient audio transport only. Never include it in a draft or saved conversation. */
export const VOICE_MIME_TYPES = ["audio/webm", "audio/webm;codecs=opus", "audio/ogg", "audio/ogg;codecs=opus", "audio/wav", "audio/mpeg", "audio/flac"] as const;
export interface VoiceAudio { data: string; mimeType: typeof VOICE_MIME_TYPES[number] }

export interface VoiceInputConfiguration { maxRecordingSeconds: number }
