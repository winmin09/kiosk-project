import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2 } from 'lucide-react';

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognition;
    webkitSpeechRecognition?: new () => SpeechRecognition;
  }

  interface SpeechRecognition extends EventTarget {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    start: () => void;
    stop: () => void;
    onresult: ((event: SpeechRecognitionEvent) => void) | null;
    onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
    onstart: (() => void) | null;
    onend: (() => void) | null;
  }

  interface SpeechRecognitionEvent extends Event {
    resultIndex: number;
    results: SpeechRecognitionResultList;
  }

  interface SpeechRecognitionErrorEvent extends Event {
    error: string;
  }
}

interface Props {
  prompt: string;
  onCommand: (transcript: string) => void;
}

const getVoiceApiUrl = () => {
  const configured = import.meta.env.VITE_VOICE_API_URL as string | undefined;
  if (configured) return configured;
  return window.location.hostname.endsWith('vercel.app') ? '/api/transcribe' : '';
};

export default function VoiceKioskAssistant({ prompt, onCommand }: Props) {
  const [isListening, setIsListening] = useState(false);
  const [message, setMessage] = useState('버튼을 누르면 음성으로 안내해 드립니다.');
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const shouldListenRef = useRef(false);
  const serverBusyRef = useRef(false);
  const autoResumeRef = useRef(false);
  const replayGuideRef = useRef(false);
  const latestPromptRef = useRef(prompt);
  const latestOnCommandRef = useRef(onCommand);
  latestPromptRef.current = prompt;
  latestOnCommandRef.current = onCommand;

  const speak = (text: string, onDone?: () => void) => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ko-KR';
    utterance.rate = 0.82;
    utterance.volume = 1;
    let completed = false;
    const complete = () => {
      if (completed) return;
      completed = true;
      onDone?.();
    };
    utterance.onend = complete;
    utterance.onerror = complete;
    window.setTimeout(() => {
      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utterance);
    }, 80);
    if (onDone) window.setTimeout(complete, Math.max(3000, text.length * 180));
  };

  const isReplayRequest = (text: string) => {
    const normalized = text.toLowerCase().replace(/[.,!?]/g, '').replace(/\s+/g, '');
    return normalized.includes('다시')
      || normalized.includes('한번더')
      || normalized.includes('메뉴알려')
      || normalized.includes('카테고리알려')
      || normalized.includes('뭐가있어');
  };

  const stopListening = () => {
    shouldListenRef.current = false;
    autoResumeRef.current = false;
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    recorderRef.current?.stop();
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    serverBusyRef.current = false;
    setIsListening(false);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  };

  const finishVoiceCommand = () => {
    shouldListenRef.current = false;
    autoResumeRef.current = true;
    recorderRef.current = null;
    setIsListening(false);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();

    // Keep the already-approved microphone stream alive. iPhone Safari can
    // reject a second getUserMedia call when it is not caused by a tap.
    const resume = () => {
      if (!autoResumeRef.current) return;
      if (serverBusyRef.current) {
        window.setTimeout(resume, 200);
        return;
      }
      autoResumeRef.current = false;
      shouldListenRef.current = true;
      const apiUrl = getVoiceApiUrl();
      if (apiUrl && streamRef.current) {
        const stream = streamRef.current;
        setIsListening(true);
        setMessage('다음 화면 안내를 시작합니다. 지금 말씀하셔도 됩니다.');
        let started = false;
        const beginRecording = () => {
          if (started || !shouldListenRef.current) return;
          started = true;
          window.setTimeout(() => startServerRecorder(stream, apiUrl), 500);
        };
        if ('speechSynthesis' in window) {
          const utterance = new SpeechSynthesisUtterance(latestPromptRef.current);
          utterance.lang = 'ko-KR';
          utterance.rate = 0.82;
          utterance.volume = 1;
          window.speechSynthesis.cancel();
          window.setTimeout(() => {
            window.speechSynthesis.resume();
            window.speechSynthesis.speak(utterance);
          }, 80);
          window.setTimeout(beginRecording, 120);
        } else {
          beginRecording();
        }
      } else {
        void startListening();
      }
    };
    window.setTimeout(resume, 650);
  };

  const startServerRecorder = (stream: MediaStream, apiUrl: string) => {
    if (!shouldListenRef.current || serverBusyRef.current) return;

    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
      .find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorderRef.current = recorder;
    setIsListening(true);
    setMessage('듣고 있습니다. 10초 안에 천천히 말씀해 주세요.');

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };

    recorder.onstop = async () => {
      if (serverBusyRef.current) return;
      serverBusyRef.current = true;
      try {
        const audioBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (audioBlob.size < 1000) return;
        const formData = new FormData();
        const extension = recorder.mimeType.includes('mp4') ? 'm4a' : 'webm';
        formData.append('audio', audioBlob, `kiosk-voice.${extension}`);
        const response = await fetch(apiUrl, { method: 'POST', body: formData });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '음성 변환 실패');
        const transcript = String(result.text || '').trim();
        if (transcript.length >= 2) {
          setMessage(`“${transcript}”라고 들었습니다.`);
          if (isReplayRequest(transcript)) {
            replayGuideRef.current = true;
            speak(latestPromptRef.current, () => {
              replayGuideRef.current = false;
              if (shouldListenRef.current && streamRef.current) {
                window.setTimeout(() => startServerRecorder(streamRef.current as MediaStream, apiUrl), 300);
              }
            });
          } else {
            finishVoiceCommand();
            latestOnCommandRef.current(transcript);
          }
        } else {
          setMessage('잘 듣지 못했어요. 다시 듣고 있습니다.');
        }
      } catch (error) {
        console.error(error);
        setMessage('음성을 처리하지 못했어요. 다시 듣고 있습니다.');
      } finally {
        serverBusyRef.current = false;
        if (replayGuideRef.current) return;
        if (shouldListenRef.current && streamRef.current) {
          window.setTimeout(() => startServerRecorder(streamRef.current as MediaStream, apiUrl), 250);
        }
      }
    };

    recorder.start();
    // 한 문장을 충분히 말할 수 있는 길이로 녹음한 뒤 서버로 보냅니다.
    window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, 10000);
  };

  const startBrowserRecognition = (promptText: string) => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setMessage('이 브라우저는 음성인식을 지원하지 않습니다. Vercel 서버 방식으로 배포된 주소에서 사용해 주세요.');
      speak('이 브라우저는 음성인식을 지원하지 않습니다.');
      return;
    }

    const recognition = new Recognition();
    recognition.lang = 'ko-KR';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognitionRef.current = recognition;

    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result.isFinal) continue;
        const transcript = result[0].transcript.trim();
        const confidence = result[0].confidence ?? 0;
        if (transcript.length < 2 || (confidence > 0 && confidence < 0.35)) continue;
        setMessage(`“${transcript}”라고 들었습니다.`);
        if (isReplayRequest(transcript)) {
          speak(promptText);
        } else {
          finishVoiceCommand();
          latestOnCommandRef.current(transcript);
        }
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        shouldListenRef.current = false;
        setIsListening(false);
        setMessage('마이크 권한이 필요합니다. 브라우저 설정에서 허용해 주세요.');
        return;
      }
      if (shouldListenRef.current) setMessage('다시 듣고 있습니다. 천천히 말씀해 주세요.');
    };

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => {
      if (!shouldListenRef.current) {
        setIsListening(false);
        return;
      }
      window.setTimeout(() => {
        if (shouldListenRef.current) {
          try { recognition.start(); } catch { /* already starting */ }
        }
      }, 250);
    };

    const startAfterGuide = () => {
      window.setTimeout(() => {
        if (shouldListenRef.current) {
          try { recognition.start(); } catch { /* already started */ }
        }
      }, 180);
    };

    if ('speechSynthesis' in window) {
      const utterance = new SpeechSynthesisUtterance(promptText);
      utterance.lang = 'ko-KR';
      utterance.rate = 0.82;
      utterance.onend = startAfterGuide;
      utterance.onerror = startAfterGuide;
      window.speechSynthesis.cancel();
      window.setTimeout(() => {
        window.speechSynthesis.resume();
        window.speechSynthesis.speak(utterance);
      }, 80);
    } else {
      startAfterGuide();
    }
  };

  const startListening = async () => {
    stopListening();
    shouldListenRef.current = true;
    const apiUrl = getVoiceApiUrl();

    // iPhone Safari may block speech synthesis if it is started only after
    // an awaited getUserMedia call. Start the guide immediately from the tap,
    // then request the microphone when the guide finishes.
    if (apiUrl && 'speechSynthesis' in window) {
      setIsListening(true);
      setMessage('안내를 시작합니다. 안내가 끝나면 말씀해 주세요.');
      const utterance = new SpeechSynthesisUtterance(latestPromptRef.current);
      utterance.lang = 'ko-KR';
      utterance.rate = 0.82;
      utterance.volume = 1;
      let guideFinished = false;
      const requestMicrophone = () => {
        if (guideFinished || !shouldListenRef.current) return;
        guideFinished = true;
        void requestMicrophoneAndStart(apiUrl);
      };
      utterance.onend = requestMicrophone;
      utterance.onerror = requestMicrophone;
      window.speechSynthesis.cancel();
      window.setTimeout(() => {
        window.speechSynthesis.resume();
        window.speechSynthesis.speak(utterance);
      }, 80);
      window.setTimeout(requestMicrophone, 10000);
      return;
    }

    setMessage('마이크 사용 권한을 확인하고 있습니다. 허용을 눌러 주세요.');

    await requestMicrophoneAndStart(apiUrl);
  };

  const requestMicrophoneAndStart = async (apiUrl: string) => {
    if (!shouldListenRef.current) return;

    let stream: MediaStream;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('media-not-supported');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
    } catch {
      shouldListenRef.current = false;
      const permissionMessage = '마이크 사용을 허용해 주세요. 브라우저 주소창의 사이트 설정에서 마이크 권한을 허용할 수 있습니다.';
      setMessage(permissionMessage);
      speak(permissionMessage);
      return;
    }

    if (apiUrl) {
      setIsListening(true);
      setMessage('음성 서버를 준비하고 있습니다. 안내가 끝나면 말씀해 주세요.');
      startServerRecorder(stream, apiUrl);
      return;
    }

    startBrowserRecognition(latestPromptRef.current);
  };

  useEffect(() => () => stopListening(), []);

  return (
    <section className="w-full bg-[#EAF4FF] border-2 border-[#4A90E2] rounded-2xl p-3 shadow-sm" aria-label="음성 안내 및 음성인식">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={isListening ? stopListening : startListening}
          className={`min-w-[76px] min-h-[64px] px-3 rounded-xl text-white font-black text-xs flex flex-col items-center justify-center gap-1 shadow-md transition-all cursor-pointer ${isListening ? 'bg-rose-500 animate-pulse' : 'bg-[#357ABD] hover:bg-[#2866A8]'}`}
          aria-label={isListening ? '음성인식 중지' : '음성인식 시작'}
        >
          {isListening ? <MicOff size={25} /> : <Mic size={25} />}
          <span>{isListening ? '듣는 중' : '음성 시작'}</span>
        </button>
        <div className="min-w-0 flex-1 text-left">
          <div className="flex items-center gap-1 text-[#245B94] text-xs font-black mb-1">
            <Volume2 size={15} /> 음성으로 주문하기
          </div>
          <p className="text-sm text-slate-700 font-bold leading-snug" aria-live="polite">{message}</p>
        </div>
      </div>
    </section>
  );
}
