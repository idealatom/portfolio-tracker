const secret = Deno.env.get('CRON_SECRET');
if (!secret) throw new Error('Missing CRON_SECRET');

while (true) {
  const start = Date.now();
  try {
    const response = await fetch('http://api:8000/functions/v1/portfolio-api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cron-secret': secret },
      body: JSON.stringify({ action: 'cron' }),
      signal: AbortSignal.timeout(180_000),
      redirect: 'error'
    });
    await response.body?.cancel();
    console.log(`Portfolio refresh: HTTP ${response.status}`);
  } catch {
    console.error('Portfolio refresh: API unavailable or request timed out');
  }
  await new Promise(resolve => setTimeout(resolve, Math.max(0, start + 300_000 - Date.now())));
}
