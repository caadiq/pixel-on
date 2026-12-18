/**
 * 숲(SOOP) 비공식 API 어댑터 — 호출부는 반드시 이 파일만 거칠 것
 *
 * ⚠ chapi는 브라우저 UA가 아니면 404를 반환한다 (없는 채널로 오인 주의)
 * ⚠ 구 도메인(bjapi.afreecatv.com) 사용 금지 — 현행은 chapi.sooplive.co.kr
 */

import { parseKst } from '../lib/time.js';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const TIMEOUT_MS = 10_000;

async function get(url: string): Promise<unknown | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      // 간헐적 커넥션 리셋 실측됨 — 1회 재시도
    }
  }
  return null;
}

/* ── 카테고리 번호 → 이름 사전 (sch.sooplive.co.kr, 6시간 캐시) ──
   station API의 broad_cate_no는 숫자만 줘서 그대로 노출하면 "40019"처럼 보임 */
interface CategoryListResponse {
  data?: { is_more?: boolean; list?: { category_no?: string; category_name?: string }[] };
}

let cateMap = new Map<number, string>();
let cateLoadedAt = 0;
let cateLoading: Promise<void> | null = null;

async function loadCategories(): Promise<void> {
  const map = new Map<number, string>();
  for (let page = 1; page <= 10; page++) {
    const j = (await get(
      `https://sch.sooplive.co.kr/api.php?m=categoryList&szKeyword=&nPageNo=${page}&nListCnt=300`,
    )) as CategoryListResponse | null;
    const list = j?.data?.list ?? [];
    for (const c of list) {
      if (c.category_no && c.category_name) map.set(Number(c.category_no), c.category_name);
    }
    if (!j?.data?.is_more) break;
  }
  if (map.size > 0) {
    cateMap = map;
    cateLoadedAt = Date.now();
  }
}

/** 카테고리 번호 → 이름. 사전에 없으면 null (호출부에서 번호 그대로 쓸지 결정) */
export async function soopCategoryName(no: number): Promise<string | null> {
  if (Date.now() - cateLoadedAt > 6 * 3600_000 || cateMap.size === 0) {
    cateLoading ??= loadCategories().finally(() => {
      cateLoading = null;
    });
    await cateLoading;
  }
  return cateMap.get(no) ?? null;
}

export interface SoopStation {
  nickname: string;
  profileImage: string;
  /** 애청자 수 (팔로워에 해당) */
  followers: number;
  live: {
    broadNo: number;
    title: string;
    viewers: number;
    /** 응답에 없으면 null */
    startedAt: Date | null;
    category: string | null;
    /** 라이브 썸네일 (캐시버스터 필요 시 ?t= 추가) */
    thumbnail: string;
  } | null;
}

interface StationResponse {
  station?: {
    user_nick?: string;
    upd?: { fan_cnt?: number };
    broad_start?: string;
  };
  profile_image?: string;
  broad?: {
    broad_no?: number;
    broad_title?: string;
    current_sum_viewer?: number;
    broad_cate_no?: number;
  } | null;
}

/** 채널 정보 + 현재 라이브 (broad 키 존재 = 방송 중) */
export async function fetchSoopStation(soopId: string): Promise<SoopStation | null> {
  const j = (await get(
    `https://chapi.sooplive.co.kr/api/${encodeURIComponent(soopId)}/station`,
  )) as StationResponse | null;
  if (!j?.station) return null;

  const profile = j.profile_image ?? '';
  const broad = j.broad ?? null;

  return {
    nickname: j.station.user_nick ?? soopId,
    profileImage: profile.startsWith('//') ? `https:${profile}` : profile,
    followers: j.station.upd?.fan_cnt ?? 0,
    live: broad
      ? {
          broadNo: broad.broad_no ?? 0,
          title: broad.broad_title ?? '',
          viewers: broad.current_sum_viewer ?? 0,
          // 정확한 시작 시각은 station.broad_start (KST 문자열)
          startedAt: j.station.broad_start ? parseKst(j.station.broad_start) : null,
          category:
            broad.broad_cate_no != null
              ? ((await soopCategoryName(broad.broad_cate_no)) ?? String(broad.broad_cate_no))
              : null,
          thumbnail: `https://liveimg.sooplive.com/m/${broad.broad_no ?? 0}`,
        }
      : null,
  };
}

export interface SoopVod {
  titleNo: number;
  title: string;
  category: string | null;
  thumbnail: string | null;
  /** 등록 시각 ≈ 방송 종료 직후 */
  regDate: Date;
  /** 영상 길이 (초) */
  duration: number;
}

interface VodListRaw {
  data?: Array<{
    title_no: number;
    title_name: string;
    reg_date: string;
    ucc?: {
      total_file_duration?: number;
      category_tags?: string[];
      thumb?: string;
    };
  }>;
  meta?: { last_page?: number; current_page?: number };
}

/** 다시보기(REVIEW=본방 다시보기) 목록 — page는 1부터 */
export async function fetchSoopVods(
  soopId: string,
  page: number,
): Promise<{ vods: SoopVod[]; hasMore: boolean } | null> {
  const j = (await get(
    `https://chapi.sooplive.co.kr/api/${encodeURIComponent(soopId)}/vods/review?page=${page}&per_page=30&orderby=reg_date`,
  )) as VodListRaw | null;
  if (!j?.data) return null;
  return {
    vods: j.data.map((v) => ({
      titleNo: v.title_no,
      title: v.title_name,
      category: v.ucc?.category_tags?.[0] ?? null,
      thumbnail: v.ucc?.thumb ? (v.ucc.thumb.startsWith('//') ? 'https:' + v.ucc.thumb : v.ucc.thumb) : null,
      regDate: parseKst(v.reg_date),
      duration: normalizeDuration(v.ucc?.total_file_duration ?? 0),
    })),
    hasMore: (j.meta?.current_page ?? page) < (j.meta?.last_page ?? page),
  };
}

/** 숲 duration은 ms로 오는 경우가 있어 보정 (3일 초과 값이면 ms로 간주) */
function normalizeDuration(d: number): number {
  return d > 86_400 * 3 ? Math.round(d / 1000) : d;
}

export interface SoopSearchResult {
  soopId: string;
  name: string;
  profileImage: string;
  followers: number;
}

interface BjSearchRaw {
  DATA?: Array<{
    user_id: string;
    user_nick: string;
    station_logo?: string;
    favorite_cnt?: string | number;
  }>;
}

export async function searchSoopChannels(keyword: string): Promise<SoopSearchResult[]> {
  const j = (await get(
    `https://sch.sooplive.co.kr/api.php?m=bjSearch&v=1.0&szKeyword=${encodeURIComponent(keyword)}&c=UTF-8&nPageNo=1&nListCnt=5`,
  )) as BjSearchRaw | null;
  return (j?.DATA ?? []).map((d) => ({
    soopId: d.user_id,
    name: d.user_nick,
    profileImage: d.station_logo ?? '',
    followers: Number(d.favorite_cnt ?? 0),
  }));
}

/* ── 라이브 미리보기 재생목록 ──
   숲 플레이어와 같은 순서: 방송 정보(player_live_api, type=live) → 인증 토큰(type=aid)
   → 스트림 배정(broad_stream_assign) → `${view_url}?aid=토큰`.
   ⚠ 숲 영상 CDN은 Origin이 play.sooplive.co.kr일 때만 CORS를 허용 → 브라우저 직접 재생 불가,
     백엔드가 재생목록·조각을 중계한다 (routes/streamerDetail.ts의 /soop/*). */
const PLAYER_API = 'https://live.sooplive.co.kr/afreeca/player_live_api.php';
/** 540p(약 1Mbps) — 미리보기에 충분하고 중계 부담이 작음 */
const PREVIEW_QUALITY = 'hd';

interface PlayerLiveResponse {
  CHANNEL?: {
    RESULT?: number;
    BNO?: string;
    BPWD?: string;
    GRADE?: string;
    DRM?: number;
    RMD?: string;
    AID?: string;
  };
}

async function playerApi(soopId: string, params: Record<string, string>): Promise<PlayerLiveResponse['CHANNEL'] | null> {
  try {
    const res = await fetch(PLAYER_API, {
      method: 'POST',
      headers: {
        'User-Agent': BROWSER_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: `https://play.sooplive.co.kr/${soopId}`,
      },
      body: new URLSearchParams({
        bid: soopId,
        player_type: 'html5',
        mode: 'landing',
        from_api: '0',
        pwd: '',
        stream_type: 'common',
        quality: PREVIEW_QUALITY,
        ...params,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return ((await res.json()) as PlayerLiveResponse).CHANNEL ?? null;
  } catch {
    return null;
  }
}

/** 방송 중이면 미리보기용 HLS 재생목록 URL (숲 CDN 원본 주소). 비밀번호·연령 제한·DRM 방송은 null */
export async function fetchSoopLiveHls(soopId: string): Promise<string | null> {
  const ch = await playerApi(soopId, { type: 'live' });
  if (ch?.RESULT !== 1 || !ch.BNO) return null;
  if (ch.BPWD === 'Y' || (ch.GRADE && ch.GRADE !== '0') || ch.DRM) return null;

  const aid = (await playerApi(soopId, { type: 'aid', bno: ch.BNO }))?.AID;
  if (!aid) return null;

  const rmd = ch.RMD?.startsWith('https://') ? ch.RMD : 'https://livestream-manager.sooplive.com';
  const assign = (await get(
    `${rmd}/broad_stream_assign.html?return_type=gcp_cdn&use_cors=true&cors_origin_url=play.sooplive.co.kr&broad_key=${ch.BNO}-common-${PREVIEW_QUALITY}-hls`,
  )) as { result?: string | number; view_url?: string } | null;
  if (!assign?.view_url) return null;
  return `${assign.view_url}?aid=${encodeURIComponent(aid)}`;
}

/** 중계 허용 호스트 — 숲 영상 CDN만 (임의 주소 프록시 방지) */
export function isSoopMediaUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && (u.hostname.endsWith('.sooplive.co.kr') || u.hostname.endsWith('.sooplive.com'));
  } catch {
    return false;
  }
}

/** 숲 CDN에서 재생목록·조각을 받아옴 (중계용) */
export function fetchSoopMedia(url: string, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    headers: { 'User-Agent': BROWSER_UA, Referer: 'https://play.sooplive.co.kr/', Origin: 'https://play.sooplive.co.kr' },
    signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
}
