export async function readBoundedText(message: Response | Request, maxBytes: number): Promise<string> {
  if (Number(message.headers.get('content-length')) > maxBytes) throw new Error('body_too_large');
  if (!message.body) return '';
  const reader = message.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('body_too_large');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
