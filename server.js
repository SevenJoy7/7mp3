const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '1mb' }));

const COOKIES_PATH = path.join(os.tmpdir(), 'yt_cookies.txt');
function getCookieArgs() {
  const raw = process.env.YOUTUBE_COOKIES;
  if (raw && raw.trim().length > 20) {
    fs.writeFileSync(COOKIES_PATH, raw.trim(), 'utf8');
    return ['--cookies', COOKIES_PATH];
  }
  return [];
}

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('yt-dlp', args);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));
    proc.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `yt-dlp exit ${code}`).slice(-600)));
    });
  });
}

function safeName(title) {
  return (title || 'media')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .trim()
    .slice(0, 80) || 'media';
}

function fmtDuration(sec) {
  if (!sec || isNaN(sec)) return '--:--';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

app.get('/', (_req, res) => {
  res.json({ ok: true, service: 'seven-mp3-server' });
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'seven-mp3-server', hasCookies: Boolean(process.env.YOUTUBE_COOKIES && process.env.YOUTUBE_COOKIES.trim().length > 20) });
});

app.post('/api/analyze', async (req, res) => {
  const url = (req.body?.url || '').trim();
  if (!url) return res.status(400).json({ error: 'Thiếu đường dẫn video.' });

  try {
    const args = ['--dump-json', '--no-playlist', '--no-warnings', ...getCookieArgs(), url];
    const { stdout } = await runYtDlp(args);
    const info = JSON.parse(stdout);
    const dur = info.duration || 0;

    return res.json({
      title: info.title || 'Video',
      channel: info.uploader || info.channel || 'Media',
      durationFormatted: fmtDuration(dur),
      thumbnail: info.thumbnail || null,
      platform: info.extractor_key || 'Video',
      sourceUrl: url,
      downloadReady: true,
      warningMessage: '',
      audioOptions: [
        { quality: '320', label: '320 kbps', detail: 'Âm thanh gốc · Chuẩn 320 kbps', estimatedBytes: dur ? Math.round((320000 / 8) * dur) : null, available: true },
        { quality: '256', label: '256 kbps', detail: 'Chất lượng cao · Cân bằng', estimatedBytes: dur ? Math.round((256000 / 8) * dur) : null, available: true },
        { quality: '128', label: '128 kbps', detail: 'Tiêu chuẩn · Dung lượng nhẹ', estimatedBytes: dur ? Math.round((128000 / 8) * dur) : null, available: true },
      ],
      videoOptions: [
        { quality: '1080', label: '1080p', detail: 'Full HD · Sắc nét', estimatedBytes: null, available: true },
        { quality: '720', label: '720p', detail: 'HD · Phổ biến nhất', estimatedBytes: null, available: true },
        { quality: '480', label: '480p', detail: 'SD · Tải nhanh', estimatedBytes: null, available: true },
        { quality: '360', label: '360p', detail: 'Tiết kiệm dung lượng', estimatedBytes: null, available: true },
      ],
    });
  } catch (err) {
    return res.status(500).json({
      error: `Không lấy được thông tin video: ${err.message}`,
    });
  }
});

const filesMap = new Map();

app.post('/api/convert', async (req, res) => {
  const url = (req.body?.url || '').trim();
  const format = req.body?.format === 'mp4' ? 'mp4' : 'mp3';
  const quality = String(req.body?.quality || (format === 'mp3' ? '320' : '720'));
  const title = safeName(req.body?.title);

  if (!url) return res.status(400).json({ error: 'Thiếu đường dẫn.' });

  const id = crypto.randomUUID();
  const outTpl = path.join(os.tmpdir(), `${id}.%(ext)s`);

  try {
    const args = format === 'mp3'
      ? ['--no-playlist', '-x', '--audio-format', 'mp3', '--audio-quality', `${quality}K`, '-o', outTpl, ...getCookieArgs(), url]
      : ['--no-playlist', '-f', `bestvideo[height<=${quality}][ext=mp4]+bestaudio[ext=m4a]/best[height<=${quality}][ext=mp4]/best`, '--merge-output-format', 'mp4', '-o', outTpl, ...getCookieArgs(), url];

    await runYtDlp(args);

    const ext = format === 'mp3' ? 'mp3' : 'mp4';
    const matches = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`${id}.`) && !f.endsWith('.part'));
    const found = matches.find((f) => f.endsWith(`.${ext}`)) || matches[0];
    if (!found) throw new Error('Không tìm thấy file sau khi chuyển đổi.');

    const filePath = path.join(os.tmpdir(), found);
    const actualExt = path.extname(found).replace(/^\./, '') || ext;
    const stat = fs.statSync(filePath);
    const filename = `${title}.${actualExt}`;
    filesMap.set(id, { filePath, filename, mime: actualExt === 'mp3' ? 'audio/mpeg' : 'video/mp4' });

    setTimeout(() => {
      const item = filesMap.get(id);
      if (item) {
        fs.unlink(item.filePath, () => {});
        filesMap.delete(id);
      }
    }, 10 * 60 * 1000);

    return res.json({ filename, sizeBytes: stat.size, downloadUrl: `/api/download/${id}` });
  } catch (err) {
    return res.status(500).json({
      error: `Chuyển đổi thất bại: ${err.message}`,
    });
  }
});

app.get('/api/download/:id', (req, res) => {
  const item = filesMap.get(req.params.id);
  if (!item || !fs.existsSync(item.filePath)) return res.status(404).send('File đã hết hạn hoặc không tồn tại.');
  res.setHeader('Content-Type', item.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(item.filename)}`);
  fs.createReadStream(item.filePath).pipe(res);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
