"use client";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { Mic, Square } from "lucide-react";
import styles from "./learning.module.css";

type Alternative = { transcript: string };
type RecognitionResult = ArrayLike<Alternative> & { isFinal: boolean };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };
type Recognition = {
  continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};
type RecognitionConstructor = new () => Recognition;
function recognitionConstructor(): RecognitionConstructor | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

// Dictation consent is browser-local and never part of learning data.
const KEY = "afterimage:learning:dictation";
const listeners = new Set<() => void>();
let memory = false;
const noSubscribe = () => () => {};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function readEnabled() { try { return localStorage.getItem(KEY) === "on"; } catch { return memory; } }
function writeEnabled(value: boolean) {
  memory = value;
  try { if (value) localStorage.setItem(KEY, "on"); else localStorage.removeItem(KEY); } catch { /* Storage may be blocked; remember for this page only. */ }
  listeners.forEach(listener => listener());
}
export function useDictationSettings() {
  const supported = useSyncExternalStore(noSubscribe, () => Boolean(recognitionConstructor()), () => false);
  const enabled = useSyncExternalStore(subscribe, readEnabled, () => false);
  return { supported, enabled, setEnabled: writeEnabled };
}

export function DictationToggle() {
  const { supported, enabled, setEnabled } = useDictationSettings();
  if (!supported) return null;
  return <button type="button" role="switch" aria-checked={enabled} className={styles.switch} onClick={() => {
      if (enabled) { window.dispatchEvent(new Event("afterimage:stop-dictation")); setEnabled(false); }
      else if (window.confirm("Enable dictation? Your browser may send audio to its speech service. Recording starts only when you press the microphone.")) setEnabled(true);
    }}
    title={enabled ? "Voice dictation is on. Listening starts only when you press the microphone." : "Turn on voice dictation"}>
    <Mic size={14} aria-hidden="true" /> Dictation <span className={styles.switchTrack} aria-hidden="true"><span /></span>
  </button>;
}

const errorCopy: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. You can keep typing.",
  "service-not-allowed": "This browser won't start speech recognition. You can keep typing.",
  "audio-capture": "No microphone was found. You can keep typing.",
  network: "Speech recognition needs a connection and couldn't reach its service. You can keep typing.",
  "language-not-supported": "This browser doesn't support dictation in your language. You can keep typing.",
};

export function DictationField({ value, onChange, label, hint, placeholder, rows = 6, maxLength, onSubmit, autoFocus, inputRef }: {
  value: string; onChange: (value: string) => void; label?: string; hint?: string; placeholder?: string; rows?: number;
  maxLength?: number; onSubmit?: () => void; autoFocus?: boolean; inputRef?: (element: HTMLTextAreaElement | null) => void;
}) {
  const id = useId();
  const { supported, enabled, setEnabled } = useDictationSettings();
  const [listening, setListening] = useState(false);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState("");
  const recognition = useRef<Recognition | null>(null);
  const base = useRef("");
  const latest = useRef({ value, onChange, maxLength });
  useEffect(() => { latest.current = { value, onChange, maxLength }; });

  // A delayed final transcript must never overwrite typing, a sent answer or
  // another prompt. Invalidate the callbacks before asking the browser to stop.
  const cancel = useCallback(() => {
    const active = recognition.current;
    if (!active) return;
    recognition.current = null;
    active.onresult = active.onend = active.onerror = null;
    active.abort();
    setListening(false);
  }, []);
  const stop = useCallback(() => { recognition.current?.stop(); }, []);
  const begin = useCallback(() => {
    const Recognizer = recognitionConstructor();
    if (!Recognizer || recognition.current) return;
    const next = new Recognizer();
    next.continuous = true;
    next.interimResults = true;
    next.lang = navigator.language || "en-US";
    base.current = latest.current.value.replace(/\s+$/, "");
    setMessage("");
    next.onresult = event => {
      if (recognition.current !== next) return;
      // The browser supplies all results, including unchanged earlier segments.
      // Rebuild instead of appending repeated interim/final events.
      const segments: string[] = [];
      for (let i = 0; i < event.results.length; i++) {
        segments.push(event.results[i][0].transcript.trim());
      }
      const joined = [base.current, ...segments].filter(Boolean).join(" ");
      const { onChange: change, maxLength: max } = latest.current;
      change(max ? joined.slice(0, max) : joined);
    };
    next.onerror = event => { if (event.error !== "no-speech" && event.error !== "aborted") setMessage(errorCopy[event.error] ?? "Dictation stopped unexpectedly. You can keep typing."); };
    next.onend = () => { recognition.current = null; setListening(false); };
    recognition.current = next;
    try { next.start(); setListening(true); }
    catch { recognition.current = null; setMessage("Dictation couldn't start. You can keep typing."); }
  }, []);

  useEffect(() => {
    const hide = () => { if (document.hidden) cancel(); };
    window.addEventListener("afterimage:stop-dictation", cancel);
    document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("afterimage:stop-dictation", cancel); document.removeEventListener("visibilitychange", hide); cancel(); };
  }, [cancel]);

  useEffect(() => {
    // A composer is reused after Send. It must not continue listening.
    if (!value && recognition.current) cancel();
  }, [value, cancel]);
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onSubmit && event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSubmit(); }
  };
  const mic = () => {
    if (listening) return stop();
    if (!enabled) return setAsking(true);
    begin();
  };
  const count = maxLength && value.length > maxLength * 0.8 ? `${value.length.toLocaleString()} / ${maxLength.toLocaleString()}` : "";
  return <div className={styles.field}>
    {label && <label htmlFor={id} className={styles.fieldLabel}>{label}{hint && <small>{hint}</small>}</label>}
    <div className={styles.well} data-listening={listening || undefined}>
      <textarea id={id} ref={inputRef} rows={rows} value={value} maxLength={maxLength} placeholder={placeholder} autoFocus={autoFocus} onKeyDown={keys}
        onChange={event => { if (listening) cancel(); onChange(event.target.value); }} />
      <div className={styles.wellBar}>
        {listening ? <span className={styles.listening} role="status"><i aria-hidden="true" /> Listening. Press stop or just type.</span>
          : <span className={styles.count}>{count}</span>}
        {supported
          ? <button type="button" className={`${styles.mic} ${listening ? styles.micOn : ""}`} onClick={mic} aria-pressed={listening}
              aria-label={listening ? "Stop dictation" : "Dictate with your voice"} title={listening ? "Stop dictation" : "Dictate"}>
              {listening ? <Square size={13} fill="currentColor" /> : <Mic size={15} />}
              <span>{listening ? "Stop" : "Dictate"}</span>
            </button>
          : <span className={styles.count} title="Voice dictation isn't available in this browser">Typing only</span>}
      </div>
    </div>
    {asking && !enabled && <div className={styles.consent} role="group" aria-label="Turn on voice dictation">
      <strong>Turn on voice dictation?</strong>
      <p>Your browser&apos;s speech service turns your voice into text. Depending on the browser, audio may be sent to Google or Apple to be transcribed. AfterImage never records or stores audio, and listening only runs while you see the &ldquo;Listening&rdquo; indicator. Typing always works.</p>
      <div>
        <button type="button" className="button primary small" onClick={() => { setEnabled(true); setAsking(false); begin(); }}>Turn on and start</button>
        <button type="button" className="button small" onClick={() => setAsking(false)}>Keep typing</button>
      </div>
    </div>}
    {message && <p className={styles.fieldNote} role="status">{message}</p>}
  </div>;
}
