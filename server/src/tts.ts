const SENTENCE_END = /[。．！？!?]+(?=[」』）)]*$)/;

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。．！？!?])(?![。．！？!?」』）)])|\r?\n/)
    .map((sentence) => sentence.trim().replace(SENTENCE_END, "").trim())
    .filter((sentence) => sentence !== "")
    .map((sentence) => `${sentence}。`);
}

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
