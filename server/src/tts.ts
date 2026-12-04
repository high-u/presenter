/**
 * speech.cpp (`speech serve irodori-tts`) でテキストを WAV 音声に変換する。
 * voice や instructions などはサーバー起動時の設定をそのまま使う。
 * フォールバックは一切行わず、エラー時は即座に例外を投げる。
 */
export async function synthesizeSpeech(
  text: string,
  baseUrl: string,
): Promise<Buffer> {
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new Error("Speech text must not be empty.");
  }

  const endpoint = `${baseUrl.replace(/\/$/, "")}/v1/audio/speech`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      input: trimmed,
      response_format: "wav",
    }),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(
      `TTS API failed (${response.status} ${response.statusText}): ${bodyText}`,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new Error("TTS API returned empty audio data.");
  }

  return Buffer.from(arrayBuffer);
}
