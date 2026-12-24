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

export default function VoiceKioskAssistant({ prompt, onCommand }: Props) {
  const [isListening, setIsListening] = useState(false);
  const [message, setMessage] = useState('버튼을 누르면 음성으로 안내해 드립니다.');
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const shouldRestartRef = useRef(false);

  const speak = (text: string) => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'ko-KR';
      utterance.rate = 0.82;
      utterance.volume = 1;
      window.speechSynthesis.speak(utterance);
    }
  };

  const stopListening = () => {
    shouldRestartRef.current = false;
    recognitionRef.current?.stop();
    setIsListening(false);
  };

  const startListening = async () => {
    stopListening();

    // 음성인식 API가 권한 요청을 생략하는 브라우저가 있어, 버튼 클릭 직후
    // getUserMedia로 마이크 권한을 먼저 명시적으로 요청합니다.
    if (navigator.mediaDevices?.getUserMedia) {
      setMessage('마이크 사용 권한을 확인하고 있습니다. 허용을 눌러 주세요.');
      try {
        const microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        microphoneStream.getTracks().forEach((track) => track.stop());
      } catch {
        const permissionMessage = '마이크 사용을 허용해 주세요. 브라우저 주소창의 자물쇠 아이콘에서 마이크 권한을 변경할 수 있습니다.';
        setMessage(permissionMessage);
        speak(permissionMessage);
        return;
      }
    }

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setMessage('마이크 권한은 허용되었지만 이 브라우저는 음성인식을 지원하지 않습니다. Safari 최신 버전이나 Chrome에서 다시 확인해 주세요.');
      speak('마이크 권한은 허용되었지만 이 브라우저는 음성인식을 지원하지 않습니다.');
      return;
    }

    const recognition = new Recognition();
    recognition.lang = 'ko-KR';
    recognition.interimResults = false;
    // 모바일 브라우저에서 continuous 모드가 불안정할 수 있어 한 문장씩 듣고
    // onend에서 자동으로 새 세션을 시작합니다. 사용자 입장에서는 계속 듣는 방식입니다.
    recognition.continuous = false;
    recognition.interimResults = true;
    recognitionRef.current = recognition;
    shouldRestartRef.current = true;
    setIsListening(true);
    setMessage('듣고 있습니다. 원하시는 메뉴나 기능을 말씀해 주세요.');
    const startRecognitionAfterGuide = () => {
      window.setTimeout(() => {
        if (!shouldRestartRef.current) return;
        try {
          recognition.start();
        } catch {
          // 이미 시작된 경우에는 무시합니다.
        }
      }, 180);
    };

    // 안내 음성의 onend에서 바로 인식을 시작해, 음성 안내가 잘리지 않도록 합니다.
    if ('speechSynthesis' in window) {
      const utterance = new SpeechSynthesisUtterance(prompt);
      utterance.lang = 'ko-KR';
      utterance.rate = 0.82;
      utterance.volume = 1;
      utterance.onend = startRecognitionAfterGuide;
      utterance.onerror = startRecognitionAfterGuide;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    } else {
      startRecognitionAfterGuide();
    }

    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result.isFinal) continue;

        const alternative = result[0];
        const transcript = alternative.transcript.trim();
        const confidence = alternative.confidence ?? 0;

        // 짧은 숨소리·기계음·주변 대화처럼 보이는 결과는 명령으로 처리하지 않습니다.
        // 일부 모바일 브라우저는 confidence를 0으로 반환하므로, 0은 알 수 없는 값으로 허용합니다.
        const isLowConfidence = confidence > 0 && confidence < 0.35;
        if (transcript.length < 2 || isLowConfidence) continue;

        setMessage(`“${transcript}”라고 들었습니다.`);
        onCommand(transcript);
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        shouldRestartRef.current = false;
        setIsListening(false);
        const errorMessage = '마이크 권한이 필요합니다. 브라우저 설정에서 마이크를 허용해 주세요.';
        setMessage(errorMessage);
        speak(errorMessage);
        return;
      }

      // no-speech, aborted, network 오류는 주변 소음이나 모바일 브라우저의
      // 일시적인 인식 종료일 수 있으므로 onend에서 자동으로 다시 시작합니다.
      if (shouldRestartRef.current) {
        setMessage('다시 듣고 있습니다. 천천히 말씀해 주세요.');
      }
    };

    recognition.onstart = () => {
      setIsListening(true);
    };

    recognition.onend = () => {
      if (!shouldRestartRef.current) {
        setIsListening(false);
        return;
      }

      // Chrome 계열 브라우저는 연속 청취 중에도 일정 시간 뒤 인식을 종료할 수 있어
      // 짧은 간격으로 자동 재시작합니다.
      window.setTimeout(() => {
        if (!shouldRestartRef.current) return;
        try {
          recognition.start();
          setIsListening(true);
        } catch {
          // 이미 시작된 경우에는 다음 onend에서 다시 시도하지 않습니다.
        }
      }, 250);
    };

    // 음성 안내가 끝난 뒤 startRecognitionAfterGuide가 인식을 시작합니다.
  };

  useEffect(() => () => {
    shouldRestartRef.current = false;
    recognitionRef.current?.stop();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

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
