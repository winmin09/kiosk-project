export const config = { runtime: 'edge' };

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'POST 요청만 허용됩니다.' }), {
      status: 405,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: '서버에 OPENAI_API_KEY가 설정되지 않았습니다.' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  try {
    const incoming = await request.formData();
    const audio = incoming.get('audio');
    if (!(audio instanceof File)) {
      return new Response(JSON.stringify({ error: '음성 파일이 없습니다.' }), {
        status: 400,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    const form = new FormData();
    form.append('file', audio, audio.name || 'kiosk-voice.webm');
    form.append('model', 'whisper-1');
    form.append('language', 'ko');
    form.append('temperature', '0');

    const transcriptionResponse = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });

    const result = await transcriptionResponse.json();
    if (!transcriptionResponse.ok) {
      return new Response(JSON.stringify({ error: result?.error?.message || '음성 변환에 실패했습니다.' }), {
        status: transcriptionResponse.status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    return new Response(JSON.stringify({ text: result.text || '' }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  } catch (error) {
    console.error(error);
    return new Response(JSON.stringify({ error: '음성 서버 처리 중 오류가 발생했습니다.' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }
}
