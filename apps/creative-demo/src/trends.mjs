import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

const source = 'https://trends.google.com/trending/rss?geo=US';
const parser = new XMLParser({ ignoreAttributes: false, trimValues: true, processEntities: false });
const invalid = () => { throw Error('TREND_EVIDENCE_INVALID'); };

async function boundedText(response) {
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > 256_000) throw Error('TREND_FEED_TOO_LARGE');
    return text;
  }
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 256_000) throw Error('TREND_FEED_TOO_LARGE');
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

export function createTrendsProvider({ fetchImpl = fetch, now = () => new Date() } = {}) {
  return {
    async search({ theme, signal } = {}) {
      if (typeof theme !== 'string' || !theme.trim() || theme.length > 80) throw Error('TREND_INPUT_INVALID');
      const fetchedAt = now().toISOString();
      try {
        const timeout = AbortSignal.timeout(10_000);
        const response = await fetchImpl(source, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          headers: { Accept: 'application/rss+xml, application/xml' } });
        if (!response.ok) throw Error('TREND_UPSTREAM_FAILED');
        const feed = parser.parse(await boundedText(response));
        const raw = feed?.rss?.channel?.item ?? [];
        const items = Array.isArray(raw) ? raw : [raw];
        const signals = items.slice(0, 12).map(item => {
          const title = typeof item?.title === 'string' ? item.title.trim().slice(0, 180) : '';
          const url = typeof item?.link === 'string' ? item.link.trim() : '';
          if (!title || !/^https:\/\//.test(url)) return null;
          const published = Date.parse(item.pubDate ?? '');
          return { id: createHash('sha256').update(`${title}\n${url}`).digest('hex').slice(0, 16),
            title, url: url.slice(0, 500), publishedAt: Number.isFinite(published) ? new Date(published).toISOString() : null };
        }).filter(Boolean);
        return { status: 'fresh', source, fetchedAt, signals };
      } catch {
        return { status: 'unavailable', source, fetchedAt, signals: [] };
      }
    },
  };
}

export function verifyTrendSelection({ analysis, trends }) {
  if (!analysis || typeof analysis.angle !== 'string' || !analysis.angle.trim() || analysis.angle.length > 240
    || !Array.isArray(analysis.selectedSignalIds) || analysis.selectedSignalIds.length > 5
    || analysis.selectedSignalIds.some(id => typeof id !== 'string')
    || new Set(analysis.selectedSignalIds).size !== analysis.selectedSignalIds.length
    || !trends || !['fresh', 'unavailable'].includes(trends.status) || !Array.isArray(trends.signals)) invalid();
  const byId = new Map(trends.signals.map(item => [item.id, item]));
  const selectedSignals = analysis.selectedSignalIds.map(id => byId.get(id));
  if (selectedSignals.some(item => !item) || (trends.status === 'unavailable' && selectedSignals.length)
    || analysis.confidence !== (selectedSignals.length ? 'supported' : 'theme_only')) invalid();
  return { angle: analysis.angle, selectedSignals, confidence: analysis.confidence,
    sourceStatus: trends.status, fetchedAt: trends.fetchedAt };
}
