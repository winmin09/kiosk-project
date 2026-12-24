import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });
const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);

app.use(express.static(path.join(root, 'dist')));
app.get('/health', (_req, res) => res.json({
  ok: true,
  service: 'kiosk-voice-server',
  transcription: process.env.DEEPGRAM_API_KEY ? 'deepgram' : 'groq',
  streaming: Boolean(process.env.DEEPGRAM_API_KEY),
}));

// Fallback for browsers that cannot use WebSocket streaming.
app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '음성 파일이 없습니다.' });

    if (process.env.DEEPGRAM_API_KEY) {
      const params = new URLSearchParams({ model: 'nova-3', language: 'ko', smart_format: 'true', punctuate: 'true' });
      const response = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
        method: 'POST',
        headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, 'Content-Type': req.file.mimetype || 'audio/webm' },
        body: req.file.buffer,
      });
      const result = await response.json();
      if (!response.ok) return res.status(response.status).json({ error: result?.err_msg || result?.message || 'Deepgram 음성 변환 실패' });
      return res.json({ text: result?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '', provider: 'deepgram' });
    }

    if (!process.env.GROQ_API_KEY) return res.status(500).json({ error: 'DEEPGRAM_API_KEY 또는 GROQ_API_KEY가 설정되지 않았습니다.' });
    const form = new FormData();
    form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype || 'audio/webm' }), req.file.originalname || 'kiosk-voice.webm');
    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', 'ko');
    form.append('temperature', '0');
    form.append('response_format', 'json');
    form.append('prompt', '카페 키오스크 주문. 먹고 가기, 포장하기, 아메리카노, 카페라떼, 바닐라라떼, 레몬에이드, 복숭아 아이스티, 초코 조각케이크, 플레인 크로플, 커피, 에이드와 티, 디저트, 아이스, 핫, 샷 추가, 시럽 추가, 결제, 현금, 카드, 포인트, 적립, 적립 안함, 뒤로, 다시 말해줘.');
    const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` }, body: form });
    const result = await response.json();
    if (!response.ok) return res.status(response.status).json({ error: result?.error?.message || 'Groq 음성 변환 실패' });
    res.json({ text: result.text || '', provider: 'groq' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: '음성 서버 처리 중 오류가 발생했습니다.' });
  }
});

const server = app.listen(port, '0.0.0.0', () => console.log(`KIOSK_VOICE_SERVER_READY port=${port}`));
const streamingServer = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url || '/', `http://${request.headers.host}`).pathname;
  if (pathname !== '/api/deepgram-stream') {
    socket.destroy();
    return;
  }
  streamingServer.handleUpgrade(request, socket, head, (client) => streamingServer.emit('connection', client, request));
});

streamingServer.on('connection', (client, request) => {
  if (!process.env.DEEPGRAM_API_KEY) {
    client.send(JSON.stringify({ type: 'error', message: 'DEEPGRAM_API_KEY가 설정되지 않았습니다.' }));
    client.close();
    return;
  }

  const params = new URLSearchParams({
    model: 'nova-3',
    language: 'ko',
    channels: '1',
    interim_results: 'true',
    smart_format: 'true',
    endpointing: '800',
    utterance_end_ms: '1200',
  });
  const deepgram = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
    headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` },
  });

  deepgram.on('open', () => client.send(JSON.stringify({ type: 'ready' })));
  deepgram.on('message', (data) => {
    if (client.readyState === WebSocket.OPEN) client.send(data);
  });
  deepgram.on('error', (error) => {
    console.error('Deepgram websocket error', error);
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'error', message: error.message || 'Deepgram WebSocket 오류' }));
  });
  deepgram.on('unexpected-response', (_request, response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk.toString(); });
    response.on('end', () => {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'error', message: `Deepgram ${response.statusCode}: ${body}` }));
    });
  });
  deepgram.on('close', () => {
    if (client.readyState === WebSocket.OPEN) client.close();
  });
  client.on('message', (data) => {
    if (deepgram.readyState === WebSocket.OPEN) deepgram.send(data);
  });
  client.on('close', () => {
    if (deepgram.readyState === WebSocket.OPEN) deepgram.close();
  });
});

app.get('*', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
