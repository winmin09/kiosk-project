import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';

interface Props {
  prompt: string;
  onCommand: (transcript: string) => void;
}

const getVoiceApiUrl = () => (import.meta.env.VITE_VOICE_API_URL as string | undefined) || '/api/transcribe';

export default function VoiceKioskAssistant({ prompt, onCommand }: Props) {
  const [isListening, setIsListening] = useState(false);
  const [status, setStatus] = useState('대기 중');
  const [message, setMessage] = useState('음성 시작을 누르면 바로 듣습니다.');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [commandVersion, setCommandVersion] = useState(0);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const liveRecognitionRef = useRef<any>(null);
  const listeningRef = useRef(false);
  const sessionActiveRef = useRef(false);
  const busyRef = useRef(false);
  const commandSentRef = useRef(false);
  const previousPromptRef = useRef(prompt);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;

  const speakPrompt = (text: string) => {
    if (!('speechSynthesis' in window) || !text) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ko-KR';
    utterance.rate = 0.85;
    utterance.volume = 1;
    const voices = window.speechSynthesis.getVoices();
    const minjun = voices.find((voice) => /민준|minjun/i.test(voice.name));
    const koreanVoice = voices.find((voice) => voice.lang.toLowerCase().startsWith('ko'));
    if (minjun || koreanVoice) utterance.voice = minjun || koreanVoice || null;
    window.speechSynthesis.resume();
    window.speechSynthesis.speak(utterance);
  };

  const looksLikeKioskCommand = (text: string) => /먹고|포장|아메리|라떼|에이드|티|케이크|크로플|커피|디저트|아이스|핫|샷|시럽|결제|계산|현금|카드|포인트|적립|뒤로|이전|돌아|다시|메뉴|카테고리|처음|홈|다음/.test(text);

  const stopListening = () => {
    listeningRef.current = false;
    sessionActiveRef.current = false;
    setIsListening(false);
    setStatus('대기 중');
    liveRecognitionRef.current?.abort();
    liveRecognitionRef.current = null;
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  };

  const startLiveTranscription = () => {
    const recognitionConstructor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!recognitionConstructor) {
      setLiveTranscript('이 브라우저는 실시간 전사를 지원하지 않습니다. 서버 전사를 기다리는 중입니다.');
      return;
    }

    const recognition = new recognitionConstructor();
    recognition.lang = 'ko-KR';
    recognition.continuous = true;
    recognition.interimResults = true;
    liveRecognitionRef.current = recognition;
    recognition.onstart = () => setStatus('실시간 전사 연결됨');
    recognition.onresult = (event: any) => {
      let text = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const part = event.results[i][0].transcript;
        text += part;
        if (event.results[i].isFinal) finalText += part;
      }
      if (text.trim()) setLiveTranscript(text.trim());
    };
    recognition.onerror = (event: any) => {
      const error = event?.error || '알 수 없는 오류';
      setStatus(`실시간 전사 오류: ${error}`);
      setMessage('브라우저가 음성을 받지 못했습니다. 마이크 권한과 네트워크를 확인해 주세요.');
    };
    recognition.onend = () => {
      if (listeningRef.current && liveRecognitionRef.current === recognition) {
        try { recognition.start(); } catch { /* already starting */ }
      }
    };
    try { recognition.start(); } catch { /* browser may already be starting */ }
  };

  const startRecorder = (stream: MediaStream) => {
    if (!listeningRef.current || busyRef.current) return;

    const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
      .find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorderRef.current = recorder;
    setIsListening(true);
    setStatus('녹음 중');
    setLiveTranscript('');
    setMessage('듣고 있습니다. 말씀해 주세요.');

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };

    recorder.onstop = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      setStatus('서버 전사 중');
      try {
        const type = recorder.mimeType || 'audio/webm';
        const audio = new Blob(chunks, { type });
        if (audio.size < 1000) throw new Error('empty-audio');

        const extension = type.includes('mp4') ? 'm4a' : 'webm';
        const form = new FormData();
        form.append('audio', audio, `voice.${extension}`);
        const response = await fetch(getVoiceApiUrl(), { method: 'POST', body: form });
        const result = await response.json();
        if (response.status === 429) {
          const limit = result.rateLimit || {};
          throw new Error(`rate-limit:${JSON.stringify(limit)}`);
        }
        if (!response.ok) throw new Error(result.error || 'transcribe-failed');

        const transcript = String(result.text || '').trim();
        if (transcript.length < 2) {
          setLiveTranscript('');
          setStatus('다시 듣는 중');
          setMessage('잘 듣지 못했습니다. 다시 듣습니다.');
        } else if (!looksLikeKioskCommand(transcript)) {
          setLiveTranscript('');
          setStatus('다시 듣는 중');
          setMessage(`“${transcript}”는 주문 명령으로 인식하지 못했습니다. 다시 말씀해 주세요.`);
        } else if (!commandSentRef.current) {
          commandSentRef.current = true;
          setLiveTranscript(transcript);
          setStatus('인식 완료');
          setMessage(`“${transcript}”라고 들었습니다.`);
          onCommandRef.current(transcript);
          // Allow the parent kiosk screen to update before replaying the new prompt.
          window.setTimeout(() => {
            if (sessionActiveRef.current) setCommandVersion((version) => version + 1);
          }, 500);
          liveRecognitionRef.current?.abort();
          liveRecognitionRef.current = null;
        }
      } catch (error) {
        console.error('voice transcription error', error);
        if (error instanceof Error && error.message.startsWith('rate-limit:')) {
          let detail = 'Groq 제한 정보를 받지 못했습니다.';
          try {
            const limit = JSON.parse(error.message.slice('rate-limit:'.length));
            const remaining = limit.remainingRequests || '알 수 없음';
            const reset = limit.resetRequests || limit.retryAfter || '알 수 없음';
            detail = `남은 요청: ${remaining}, 초기화: ${reset}`;
          } catch { /* use generic detail */ }
          listeningRef.current = false;
          setIsListening(false);
          setStatus('음성 서버 요청 제한');
          setMessage(`음성 서버 요청 제한으로 중지했습니다. ${detail}`);
          liveRecognitionRef.current?.abort();
          liveRecognitionRef.current = null;
          streamRef.current?.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
        } else {
          setStatus('전사 오류 - 잠시 후 다시 녹음');
          setMessage('인식하지 못했습니다. 잠시 후 다시 듣습니다.');
        }
      } finally {
        busyRef.current = false;
        if (listeningRef.current && streamRef.current && !commandSentRef.current) {
          window.setTimeout(() => startRecorder(streamRef.current as MediaStream), 800);
        }
      }
    };

    recorder.start();
    window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, 8000);
  };

  const startListening = async () => {
    stopListening();
    listeningRef.current = true;
    sessionActiveRef.current = true;
    commandSentRef.current = false;
    setIsListening(true);
    setStatus('마이크 준비 중');
    setLiveTranscript('');
    setMessage('마이크 권한을 확인하고 있습니다.');
    speakPrompt(prompt);
    // Safari requires SpeechRecognition to start directly from the tap.
    startLiveTranscription();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      startRecorder(stream);
    } catch (error) {
      console.error('microphone error', error);
      listeningRef.current = false;
      setIsListening(false);
      setStatus('마이크 권한 필요');
      setMessage('마이크 권한을 허용해 주세요.');
    }
  };

  useEffect(() => {
    const promptChanged = previousPromptRef.current !== prompt;
    previousPromptRef.current = prompt;
    if (!sessionActiveRef.current || !streamRef.current || (!commandSentRef.current && !promptChanged)) return;

    commandSentRef.current = false;
    const stream = streamRef.current;
    const guideDelay = Math.max(3000, prompt.length * 120 + 500);
    setStatus('다음 화면 안내 중');
    setMessage('다음 화면의 선택지를 안내합니다.');
    window.setTimeout(() => {
      if (sessionActiveRef.current) speakPrompt(prompt);
    }, 100);
    window.setTimeout(() => {
      if (sessionActiveRef.current && streamRef.current === stream) {
        startLiveTranscription();
        startRecorder(stream);
      }
    }, guideDelay);
  }, [prompt, commandVersion]);

  useEffect(() => () => stopListening(), []);

  return (
    <section className="w-full bg-[#EAF4FF] border-2 border-[#4A90E2] rounded-2xl p-3 shadow-sm" aria-label="음성인식">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={isListening ? stopListening : startListening}
          className={`min-w-[76px] min-h-[64px] px-3 rounded-xl text-white font-black text-xs flex flex-col items-center justify-center gap-1 shadow-md ${isListening ? 'bg-rose-500 animate-pulse' : 'bg-[#357ABD]'}`}
          aria-label={isListening ? '음성인식 중지' : '음성인식 시작'}
        >
          {isListening ? <MicOff size={25} /> : <Mic size={25} />}
          <span>{isListening ? '듣는 중' : '음성 시작'}</span>
        </button>
        <div className="min-w-0 flex-1 text-left">
          <p className="text-xs font-black text-[#245B94]" aria-live="polite">현재 상태: {status}</p>
          <p className="text-sm text-slate-700 font-bold leading-snug" aria-live="polite">{message}</p>
          <p className="mt-1 text-xs text-blue-800 font-bold leading-snug" aria-live="polite">
            실시간 전사: {liveTranscript || '말씀을 기다리는 중...'}
          </p>
        </div>
      </div>
    </section>
  );
}
