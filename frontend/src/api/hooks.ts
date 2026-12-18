import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  DaySession,
  SessionsResponse,
  Streamer,
  StreamerDetail,
  Vod,
  WeeklyStats,
} from './types';

/** HTTP 상태를 담은 오류 — 404 등 4xx는 재시도해도 같으므로 구분한다 */
export class HttpError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

export async function get<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new HttpError(res.status);
  return res.json() as Promise<T>;
}

/** 4xx(요청 자체가 잘못됨)는 재시도하지 않고, 그 외는 3회까지 */
export const shouldRetry = (count: number, err: unknown) =>
  !(err instanceof HttpError && err.status >= 400 && err.status < 500 && err.status !== 429) && count < 3;

/** 오늘(KST) "YYYY-MM-DD" */
export const kstToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

/** 홈 — 30초 자동 갱신 */
export const useStreamers = () =>
  useQuery({
    queryKey: ['streamers'],
    queryFn: () => get<Streamer[]>('/api/streamers'),
    refetchInterval: 30_000,
  });

export const useStreamerDetail = (id: number) =>
  useQuery({
    queryKey: ['streamer', id],
    queryFn: () => get<StreamerDetail>(`/api/streamers/${id}`),
    refetchInterval: 60_000,
  });

export const useStreamerSessions = (id: number, days = 182) =>
  useQuery({
    queryKey: ['sessions', id, days],
    queryFn: () => get<SessionsResponse>(`/api/streamers/${id}/sessions?days=${days}`),
  });

/** 달력용 — 해당 KST 월의 세션 전체 (30건 제한 없음). 월 이동 중엔 이전 데이터 유지 */
export const useStreamerMonthSessions = (id: number, year: number, month0: number) => {
  const key = `${year}-${String(month0 + 1).padStart(2, '0')}`;
  return useQuery({
    queryKey: ['sessions-month', id, key],
    queryFn: () => get<SessionsResponse>(`/api/streamers/${id}/sessions?month=${key}`),
    placeholderData: keepPreviousData,
  });
};

/** 주간 보기용 — weekStart(월요일 KST) 기준 7일 + 전날 시작분 */
export const useStreamerWeekSessions = (id: number, weekStart: string) =>
  useQuery({
    queryKey: ['sessions-week', id, weekStart],
    queryFn: () => get<SessionsResponse>(`/api/streamers/${id}/sessions?week=${weekStart}`),
    placeholderData: keepPreviousData,
    // 이번 주면 진행 중 방송이 있을 수 있으므로 1분마다 갱신
    refetchInterval: weekStart >= kstWeekStart() ? 60_000 : false,
  });

/** 이번 주 월요일(KST) "YYYY-MM-DD" */
export const kstWeekStart = (base = kstToday()) => {
  const d = new Date(`${base}T00:00:00Z`);
  const wd = (d.getUTCDay() + 6) % 7; // 0=월
  return new Date(d.getTime() - wd * 86400_000).toISOString().slice(0, 10);
};

export const useStreamerPattern = (id: number) =>
  useQuery({
    queryKey: ['pattern', id],
    queryFn: () => get<{ grid: number[][] }>(`/api/streamers/${id}/pattern`),
  });

export const useStreamerVods = (id: number) =>
  useQuery({
    queryKey: ['vods', id],
    queryFn: () => get<{ vods: Vod[]; hasMore: boolean }>(`/api/streamers/${id}/vods`),
  });

export const useDaySessions = (date?: string) =>
  useQuery({
    queryKey: ['day', date ?? 'today'],
    queryFn: () =>
      get<{ date: string; sessions: DaySession[] }>(
        `/api/sessions/day${date ? `?date=${date}` : ''}`,
      ),
    // 오늘(진행 중 방송이 있을 수 있는 날)만 1분마다 갱신 — 날짜를 지정해도 오늘이면 갱신
    refetchInterval: !date || date === kstToday() ? 60_000 : false,
  });

export const useWeeklyStats = () =>
  useQuery({
    queryKey: ['weekly'],
    queryFn: () => get<WeeklyStats>('/api/stats/weekly'),
    refetchInterval: 5 * 60_000,
  });
