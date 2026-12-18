function cleanMediaUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.hostname.includes('youtube.com') && u.searchParams.get('v')) {
      return `https://www.youtube.com/watch?v=${u.searchParams.get('v')}`;
    }
    return raw;
  } catch {
    return raw;
  }
}

async function runYtDlpWithFallback(baseArgs, url) {
  const targetUrl = cleanMediaUrl(url);
  const attempts = [
    [...baseArgs, targetUrl],
    [...baseArgs, '--extractor-args', 'youtube:player_client=android,web', targetUrl],
    [...baseArgs, '--extractor-args', 'youtube:player_client=tv_embedded,web_safari', targetUrl],
  ];

  let lastErr;
  for (const args of attempts) {
    try {
      return await runYtDlp(args);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
