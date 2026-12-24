import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';

interface Props {
  prompt: string;
  onCommand: (transcript: string) => void;
}

export default function VoiceKioskAssistant({ prompt, onCommand }: Props) {
  const [isListening, setIsListening] = useState(false);
  const [status, setStatus] = useState('대기 중');
  const [message, setMessage] = useState('음성 시작을 누르면 바로 듣습니다.');
  const [liveTranscript, setLiveTranscript] = useState('');
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const listeningRef = useRef(false);
  const sessionActiveRef = useRef(false);
  const commandSentRef = useRef(false);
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

  const stopListening = () => {
    listeningRef.current = false;
    sessionActiveRef.current = false;
    setIsListening(false);
    setStatus('대기 중');
    socketRef.current?.close();
    socketRef.current = null;
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  };

  const startRecorder = (stream: MediaStream) => {
    if (!listeningRef.current || !sessionActiveRef.current) return;
    socketRef.current?.close();

    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
      .find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const isMp4 = mimeType.includes('mp4');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${window.location.host}/api/deepgram-stream?format=${isMp4 ? 'mp4' : 'webm'}`);
    socketRef.current = socket;
    socket.binaryType = 'arraybuffer';

    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recorderRef.current = recorder;
    setIsListening(true);
    setStatus('Deepgram 연결 중');
    setLiveTranscript('');
    setMessage('실시간으로 듣고 있습니다. 말씀해 주세요.');

    socket.onopen = () => {
      if (!listeningRef.current) return;
      setStatus('실시간 전사 중');
      recorder.start(250);
    };

    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'error') {
          setStatus('Deepgram 오류');
          setMessage(data.message || '실시간 전사에 실패했습니다.');
          return;
        }
        const alternative = data.channel?.alternatives?.[0];
        const transcript = String(alternative?.transcript || '').trim();
        if (!transcript) return;
        setLiveTranscript(transcript);
        if (data.is_final && !commandSentRef.current && transcript.length >= 2) {
          commandSentRef.current = true;
          setStatus('인식 완료');
          setMessage(`“${transcript}”라고 들었습니다.`);
          onCommandRef.current(transcript);
          recorder.stop();
          socket.close();
        }
      } catch {
        // Ignore non-JSON websocket frames.
      }
    };

    socket.onerror = () => {
      setStatus('Deepgram 연결 오류');
      setMessage('음성 서버에 연결하지 못했습니다.');
    };

    socket.onclose = () => {
      if (!commandSentRef.current && listeningRef.current) {
        setStatus('Deepgram 연결 종료');
        setMessage('음성 서버 연결이 종료되었습니다.');
      }
    };

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0 && socket.readyState === WebSocket.OPEN) socket.send(event.data);
    };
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

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      startRecorder(stream);
    } catch (error) {
      console.error('microphone error', error);
      listeningRef.current = false;
      sessionActiveRef.current = false;
      setIsListening(false);
      setStatus('마이크 권한 필요');
      setMessage('마이크 권한을 허용해 주세요.');
    }
  };

  useEffect(() => {
    if (!sessionActiveRef.current || !commandSentRef.current || !streamRef.current) return;
    commandSentRef.current = false;
    const stream = streamRef.current;
    const guideDelay = Math.max(3000, prompt.length * 120 + 500);
    setStatus('다음 화면 안내 중');
    setMessage('다음 화면의 선택지를 안내합니다.');
    speakPrompt(prompt);
    window.setTimeout(() => {
      if (sessionActiveRef.current && streamRef.current === stream) startRecorder(stream);
    }, guideDelay);
  }, [prompt]);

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
          <p className="mt-1 text-xs text-blue-800 font-bold leading-snug" aria-live="polite">실시간 전사: {liveTranscript || '말씀을 기다리는 중...'}</p>
        </div>
      </div>
    </section>
  );
}
