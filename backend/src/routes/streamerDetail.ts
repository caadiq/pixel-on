/** 스트리머 상세 관련 조회 라우트 (:id 하위) */
import { Hono } from 'hono';
import { and, desc, eq, gte, lt } from 'drizzle-orm';
import { db } from '../db/index.js';
import { sessions, streamers } from '../db/schema.js';
import { kstDateStr, kstParts } from '../lib/time.js';
import { ThrottledError, fetchChzzkLiveHls, fetchChzzkVideos } from '../services/chzzk.js';
import { fetchSoopLiveHls, fetchSoopMedia, fetchSoopVods, isSoopMediaUrl } from '../services/soop.js';
import { liveNow } from '../worker/poller.js';

export const streamerDetailRoute = new Hono();

async function getStreamer(id: number) {
  const [s] = await db.select().from(streamers).where(eq(streamers.id, id));
  return s && s.active ? s : null;
}

const durMs = (s: { startedAt: Date; endedAt: Date | null }) =>
  (s.endedAt ?? new Date()).getTime() - s.startedAt.getTime();

/** 상세 헤더: 채널 정보 + 통계 요약 */
streamerDetailRoute.get('/', async (c) => {
  const id = Number(c.req.param('id'));
  const s = await getStreamer(id);
  if (!s) return c.json({ error: 'not found' }, 404);

  const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const recent = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.streamerId, id), gte(sessions.startedAt, monthAgo)));

  const totalMs = recent.reduce((a, r) => a + durMs(r), 0);

  /**
   * 마지막 방송 — 가장 최근 세션의 시작·종료.
   * 기간 제한 없이 조회해 한 달 이상 쉰 경우도 표시된다.
   */
  const [lastRow] = await db
    .select({ startedAt: sessions.startedAt, endedAt: sessions.endedAt })
    .from(sessions)
    .where(eq(sessions.streamerId, id))
    .orderBy(desc(sessions.startedAt))
    .limit(1);
  const lastSession = lastRow
    ? {
        startedAt: lastRow.startedAt.toISOString(),
        endedAt: lastRow.endedAt?.toISOString() ?? null,
        durationMs: (lastRow.endedAt ?? new Date()).getTime() - lastRow.startedAt.getTime(),
      }
    : null;
  // 최다 카테고리
  const catCount = new Map<string, number>();
  for (const r of recent) if (r.category) catCount.set(r.category, (catCount.get(r.category) ?? 0) + 1);
  const topCategory = [...catCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // 평소 시작 시각 — 최근 30일 시작 시(KST) 최빈값. 3회 이상일 때만
  const startCount = new Map<number, number>();
  for (const r of recent) {
    const h = kstParts(r.startedAt).hour;
    startCount.set(h, (startCount.get(h) ?? 0) + 1);
  }
  const usualStartHour =
    recent.length >= 3 ? ([...startCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null) : null;
  // 역대 최고 동접 (poll 기록만 의미 있음)
  const [peakRow] = await db
    .select({ peak: sessions.peakViewers, title: sessions.title })
    .from(sessions)
    .where(eq(sessions.streamerId, id))
    .orderBy(desc(sessions.peakViewers))
    .limit(1);

  return c.json({
    id: s.id,
    name: s.name,
    shortName: s.shortName,
    platform: s.platform,
    profileImage: s.profileImage,
    followers: s.followers,
    color: s.color ?? s.autoColor ?? null,
    channelUrl:
      s.platform === 'soop'
        ? `https://www.sooplive.co.kr/station/${s.soopId}`
        : `https://chzzk.naver.com/${s.chzzkId}`,
    live: liveNow.has(s.id)
      ? {
          ...liveNow.get(s.id)!,
          url:
            s.platform === 'soop'
              ? `https://play.sooplive.co.kr/${s.soopId}`
              : `https://chzzk.naver.com/live/${s.chzzkId}`,
        }
      : null,
    stats: {
      monthCount: recent.length,
      monthHours: Math.round(totalMs / 3_600_000),
      avgMs: recent.length ? Math.round(totalMs / recent.length) : 0,
      usualStartHour,
      lastSession,
      topCategory,
      bestPeak: peakRow?.peak ?? 0,
    },
  });
});

/**
 * 방송 이력 + 일별 집계.
 * ?month=YYYY-MM (KST 월 단위 — 달력용, 그 달 세션 전체 반환)
 * ?days=182 (최근 N일 — 목록용, limit 적용)
 */
streamerDetailRoute.get('/sessions', async (c) => {
  const id = Number(c.req.param('id'));
  const s = await getStreamer(id);
  if (!s) return c.json({ error: 'not found' }, 404);

  const month = c.req.query('month');
  const week = c.req.query('week');
  let from: Date;
  let to: Date | null = null;
  let limit: number;

  if (week && /^\d{4}-\d{2}-\d{2}$/.test(week) && !Number.isNaN(Date.parse(week))) {
    // 주간 보기: 그 주 월요일 기준 7일 + 전날 시작해 월요일로 이어진 방송까지
    const monday = new Date(`${week}T00:00:00+09:00`);
    from = new Date(monday.getTime() - 24 * 60 * 60 * 1000);
    to = new Date(monday.getTime() + 7 * 24 * 60 * 60 * 1000);
    limit = 200;
  } else if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    from = new Date(`${month}-01T00:00:00+09:00`);
    to = new Date(`${next}-01T00:00:00+09:00`);
    limit = 200; // 한 달 세션은 전부 (하루 2방송이어도 ~60건)
  } else {
    const days = Math.min(Number(c.req.query('days') ?? 182), 730);
    from = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    limit = Math.min(Number(c.req.query('limit') ?? 30), 100);
  }

  const rows = await db
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.streamerId, id),
        gte(sessions.startedAt, from),
        ...(to ? [lt(sessions.startedAt, to)] : []),
      ),
    )
    .orderBy(desc(sessions.startedAt));

  // 잔디: KST 날짜별 방송 시간(시간 단위, 시작일 귀속)
  const daily = new Map<string, number>();
  for (const r of rows) {
    const key = kstDateStr(r.startedAt);
    daily.set(key, (daily.get(key) ?? 0) + durMs(r) / 3_600_000);
  }

  return c.json({
    sessions: rows.slice(0, limit).map((r) => ({
      id: r.id,
      title: r.title,
      category: r.category,
      startedAt: r.startedAt.toISOString(),
      endedAt: r.endedAt?.toISOString() ?? null,
      peakViewers: r.peakViewers,
      accumulate: r.accumulate,
      source: r.source,
      vodId: r.vodId,
      thumbnail: r.thumbnail,
    })),
    daily: [...daily.entries()].map(([date, hours]) => ({ date, hours: Math.round(hours * 10) / 10 })),
  });
});

/** 요일×시간 패턴 (최근 180일, 각 셀 = 그 시간대에 방송한 시간 합) */
streamerDetailRoute.get('/pattern', async (c) => {
  const id = Number(c.req.param('id'));
  const s = await getStreamer(id);
  if (!s) return c.json({ error: 'not found' }, 404);

  const from = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ startedAt: sessions.startedAt, endedAt: sessions.endedAt })
    .from(sessions)
    .where(and(eq(sessions.streamerId, id), gte(sessions.startedAt, from)));

  // 7×24 격자에 시간 단위로 분배
  const grid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of rows) {
    let t = r.startedAt.getTime();
    const end = (r.endedAt ?? new Date()).getTime();
    while (t < end) {
      const next = Math.min(end, Math.ceil((t + 1) / 3_600_000) * 3_600_000);
      const p = kstParts(new Date(t));
      grid[p.weekday][p.hour] += (next - t) / 3_600_000;
      t = next;
    }
  }
  return c.json({ grid: grid.map((row) => row.map((v) => Math.round(v * 10) / 10)) });
});

/** 호버 미리보기용 HLS URL (치지직만, 30초 캐시 — 토큰이 만료되므로 짧게) */
const previewCache = new Map<number, { at: number; url: string | null }>();
const PREVIEW_CACHE_MS = 30_000;

streamerDetailRoute.get('/preview', async (c) => {
  const id = Number(c.req.param('id'));
  const s = await getStreamer(id);
  if (!s) return c.json({ error: 'not found' }, 404);
  if (s.platform === 'soop' && s.soopId) {
    // 숲은 CDN이 브라우저 직접 재생을 막아(CORS) 백엔드 중계 주소를 준다
    const upstream = await soopUpstream(id, s.soopId);
    return c.json({ url: upstream ? `/api/streamers/${id}/soop/live.m3u8` : null });
  }
  if (s.platform !== 'chzzk' || !s.chzzkId) return c.json({ url: null });

  const hit = previewCache.get(id);
  if (hit && Date.now() - hit.at < PREVIEW_CACHE_MS) return c.json({ url: hit.url });

  const url = await fetchChzzkLiveHls(s.chzzkId).catch(() => null);
  previewCache.set(id, { at: Date.now(), url });
  return c.json({ url });
});

/* ── 숲 라이브 미리보기 중계 ──
   브라우저 → /soop/live.m3u8 → (숲 재생목록을 받아 조각 주소를 /soop/seg?u=로 바꿔 줌)
   브라우저 → /soop/seg?u=… → (숲 CDN에서 조각을 받아 그대로 전달)
   중계 대상은 숲 CDN 호스트로 제한, 동시 조각 중계 수에 상한. */
const soopCache = new Map<number, { at: number; url: string | null }>();
const SOOP_UPSTREAM_MS = 5 * 60_000;
const SOOP_MAX_RELAYS = 8;
let soopRelays = 0;

async function soopUpstream(id: number, soopId: string, fresh = false): Promise<string | null> {
  const hit = soopCache.get(id);
  // 방송 없음(null)은 30초만 기억 — 곧 켤 수 있음
  if (!fresh && hit && Date.now() - hit.at < (hit.url ? SOOP_UPSTREAM_MS : PREVIEW_CACHE_MS)) return hit.url;
  const url = await fetchSoopLiveHls(soopId).catch(() => null);
  soopCache.set(id, { at: Date.now(), url });
  return url;
}

async function soopStreamer(id: number) {
  const s = await getStreamer(id);
  return s?.platform === 'soop' && s.soopId ? s : null;
}

/** 재생목록의 조각·하위 재생목록 주소를 중계 경로로 바꿈 */
export function rewritePlaylist(text: string, base: string): string {
  const relay = (ref: string) => {
    const abs = new URL(ref, base).href;
    return `${/\.m3u8$/i.test(new URL(abs).pathname) ? 'live.m3u8' : 'seg'}?u=${encodeURIComponent(abs)}`;
  };
  return text
    .split('\n')
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) return t.replace(/URI="([^"]+)"/g, (_, ref: string) => `URI="${relay(ref)}"`);
      return relay(t);
    })
    .join('\n');
}

streamerDetailRoute.get('/soop/live.m3u8', async (c) => {
  const id = Number(c.req.param('id'));
  const s = await soopStreamer(id);
  if (!s) return c.json({ error: 'not found' }, 404);

  const sub = c.req.query('u');
  if (sub && !isSoopMediaUrl(sub)) return c.json({ error: 'bad url' }, 400);

  let url = sub ?? (await soopUpstream(id, s.soopId!));
  if (!url) return c.json({ error: 'offline' }, 404);
  let res = await fetchSoopMedia(url).catch(() => null);
  // 토큰 만료 등 — 최상위 재생목록이면 새로 배정받아 한 번 더
  if (!sub && (!res || res.status === 401 || res.status === 403)) {
    url = await soopUpstream(id, s.soopId!, true);
    if (!url) return c.json({ error: 'offline' }, 404);
    res = await fetchSoopMedia(url).catch(() => null);
  }
  if (!res?.ok) return c.json({ error: 'upstream' }, 502);

  return c.body(rewritePlaylist(await res.text(), url), 200, {
    'Content-Type': 'application/vnd.apple.mpegurl',
    'Cache-Control': 'no-store',
  });
});

streamerDetailRoute.get('/soop/seg', async (c) => {
  const id = Number(c.req.param('id'));
  const u = c.req.query('u');
  if (!u || !isSoopMediaUrl(u)) return c.json({ error: 'bad url' }, 400);
  if (!(await soopStreamer(id))) return c.json({ error: 'not found' }, 404);
  if (soopRelays >= SOOP_MAX_RELAYS) return c.json({ error: 'busy' }, 503);

  soopRelays++;
  try {
    const res = await fetchSoopMedia(u).catch(() => null);
    if (!res?.ok) return c.json({ error: 'upstream' }, 502);
    const buf = await res.arrayBuffer();
    return c.body(buf, 200, {
      'Content-Type': res.headers.get('content-type') ?? 'video/mp2t',
      'Cache-Control': 'no-store',
    });
  } finally {
    soopRelays--;
  }
});

/**
 * 다시보기 목록 (플랫폼 프록시 + 10분 캐시)
 * 공개 엔드포인트가 외부 API를 대신 호출하므로 페이지 범위를 묶는다 —
 * 임의 page로 반복 호출하면 폴러와 같은 IP로 나가는 요청이 늘어 스로틀을 부를 수 있다.
 * (화면은 0페이지만 쓴다. 키가 스트리머 수 × 21개로 묶여 캐시도 커지지 않음)
 */
const vodCache = new Map<string, { at: number; data: unknown }>();
const VOD_CACHE_MS = 10 * 60 * 1000;
const VOD_MAX_PAGE = 20;

streamerDetailRoute.get('/vods', async (c) => {
  const id = Number(c.req.param('id'));
  const s = await getStreamer(id);
  if (!s) return c.json({ error: 'not found' }, 404);

  const page = Number(c.req.query('page') ?? 0);
  if (!Number.isInteger(page) || page < 0 || page > VOD_MAX_PAGE) return c.json({ error: 'bad page' }, 400);
  const key = `${id}:${page}`;
  const hit = vodCache.get(key);
  if (hit && Date.now() - hit.at < VOD_CACHE_MS) return c.json(hit.data as object);

  let data: object;
  try {
    data = await loadVods(s, page);
  } catch (e) {
    if (e instanceof ThrottledError) return c.json({ error: 'upstream throttled' }, 503);
    console.warn((e as Error).message);
    return c.json({ error: 'upstream failed' }, 502);
  }
  vodCache.set(key, { at: Date.now(), data });
  return c.json(data);
});

/** 플랫폼 다시보기 조회. 외부 조회 실패는 예외 (빈 목록으로 캐시하지 않도록) */
async function loadVods(s: NonNullable<Awaited<ReturnType<typeof getStreamer>>>, page: number): Promise<object> {
  let data: object;
  if (s.platform === 'chzzk' && s.chzzkId) {
    const res = await fetchChzzkVideos(s.chzzkId, page);
    if (!res) throw new Error(`치지직 다시보기 조회 실패 #${s.id}`);
    data = {
      vods: res.videos.map((v) => ({
        id: `chzzk:${v.videoNo}`,
        title: v.title,
        category: v.category,
        thumbnail: v.thumbnail,
        publishedAt: v.publishDate.toISOString(),
        duration: v.duration,
        url: `https://chzzk.naver.com/video/${v.videoNo}`,
      })),
      hasMore: res.hasMore,
    };
  } else if (s.soopId) {
    const res = await fetchSoopVods(s.soopId, page + 1); // 숲은 1부터
    if (!res) throw new Error(`숲 다시보기 조회 실패 #${s.id}`);
    data = {
      vods: res.vods.map((v) => ({
        id: `soop:${v.titleNo}`,
        title: v.title,
        category: v.category,
        thumbnail: v.thumbnail,
        publishedAt: v.regDate.toISOString(),
        duration: v.duration,
        url: `https://vod.sooplive.co.kr/player/${v.titleNo}`,
      })),
      hasMore: res.hasMore,
    };
  } else {
    data = { vods: [], hasMore: false };
  }
  return data;
}
