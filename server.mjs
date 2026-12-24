import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });
const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);

app.use(express.static(path.join(root, 'dist')));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'kiosk-voice-server' }));

app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  try {
    if (!process.env.GROQ_API_KEY) return res.status(500).json({ error: '서버에 GROQ_API_KEY가 설정되지 않았습니다.' });
    if (!req.file) return res.status(400).json({ error: '음성 파일이 없습니다.' });

    const form = new FormData();
    form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype || 'audio/webm' }), req.file.originalname || 'kiosk-voice.webm');
    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', 'ko');
    form.append('temperature', '0');
    form.append('response_format', 'json');
    form.append('prompt', '카페 키오스크 주문. 먹고 가기, 포장하기, 아메리카노, 카페라떼, 바닐라라떼, 레몬에이드, 복숭아 아이스티, 초코 조각케이크, 플레인 크로플, 커피, 에이드와 티, 디저트, 아이스, 핫, 샷 추가, 시럽 추가, 결제, 현금, 카드, 포인트, 적립, 적립 안함, 뒤로, 다시 말해줘.');

    const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: form,
    });
    const result = await response.json();
    const rateLimit = {
      retryAfter: response.headers.get('retry-after'),
      limitRequests: response.headers.get('x-ratelimit-limit-requests'),
      remainingRequests: response.headers.get('x-ratelimit-remaining-requests'),
      resetRequests: response.headers.get('x-ratelimit-reset-requests'),
      limitAudio: response.headers.get('x-ratelimit-limit-audio'),
      remainingAudio: response.headers.get('x-ratelimit-remaining-audio'),
      resetAudio: response.headers.get('x-ratelimit-reset-audio'),
    };
    res.set('x-groq-rate-limit', JSON.stringify(rateLimit));
    if (!response.ok) {
      return res.status(response.status).json({
        error: result?.error?.message || '음성 변환에 실패했습니다.',
        rateLimit,
      });
    }
    res.json({ text: result.text || '', rateLimit });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: '음성 서버 처리 중 오류가 발생했습니다.' });
  }
});

app.get('*', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
app.listen(port, '0.0.0.0', () => console.log(`KIOSK_VOICE_SERVER_READY port=${port}`));
