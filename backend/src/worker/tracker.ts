/**
 * 방송 상태 머신 — 폴링 결과를 sessions 기록으로 변환
 *
 * 전환 규칙:
 *  CLOSE→OPEN  세션 시작 (10분 내 재시작이면 직전 세션 재개 = 끊김 병합)
 *  OPEN→OPEN   peak/제목/카테고리 갱신. 단, 마지막으로 살아 있던 시각보다 10분 넘게 늦게
 *              시작한 방송이면 (서버 중단·백오프 사이에 끄고 다시 켠 경우) 이전 세션을 닫고 새로 시작
 *  OPEN→CLOSE  세션 종료 (치지직은 closeDate 정확값, 숲은 폴링 감지 시각)
 *
 * 서버 재시작 대비:
 *  - 기동 시 endedAt IS NULL 세션을 읽어 메모리 상태 복원 (마지막 스냅샷 = 마지막으로 살아 있던 시각)
 *  - 같은 openDate(±60초)의 세션이 이미 있으면 새로 만들지 않고 이어받음
 */
import { and, desc, eq, isNull, max } from 'drizzle-orm';
import { db } from '../db/index.js';
import { sessions, snapshots, type Session } from '../db/schema.js';

/** 이 간격 이내 재시작은 같은 방송으로 병합 (인터넷 끊김 대응) */
export const MERGE_WINDOW_MS = 10 * 60 * 1000;
/** openDate가 이 오차 이내면 같은 방송으로 판단 */
export const SAME_OPEN_TOLERANCE_MS = 60 * 1000;
/** 시청자 스냅샷 간격 */
export const SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;
/** 마지막 관측이 이보다 오래됐으면 감지 시각 대신 마지막 관측 시각으로 종료 (중단 후 재기동) */
const STALE_SEEN_MS = 10 * 60 * 1000;

export interface LiveInfo {
  title: string;
  category: string | null;
  viewers: number;
  accumulate: number | null;
  /** 플랫폼이 주는 정확한 시작 시각 (응답에 없으면 null) */
  startedAt: Date | null;
}

interface TrackerState {
  /** 현재 진행 중인 세션 id (없으면 오프라인) */
  sessionId: number | null;
  /** 진행 중 세션의 시작 시각 */
  sessionStart: number;
  /** 마지막으로 방송 중임을 확인한 시각 */
  lastSeenAt: number;
  lastSnapshotAt: number;
}

const states = new Map<number, TrackerState>();

function state(streamerId: number): TrackerState {
  let s = states.get(streamerId);
  if (!s) {
    s = { sessionId: null, sessionStart: 0, lastSeenAt: 0, lastSnapshotAt: 0 };
    states.set(streamerId, s);
  }
  return s;
}

/**
 * 진행 중 세션에 새 방송 신호가 왔을 때, 별개의 방송인지 판정.
 * 시작 시각이 세션보다 뚜렷이 늦고(±60초 초과) 마지막 관측 뒤 10분을 넘겨 시작했으면 별개.
 * (10분 이내 재시작은 기존 정책대로 끊김 병합)
 */
export function isNewBroadcast(
  sessionStart: number,
  lastSeenAt: number,
  liveStartedAt: number | null,
): boolean {
  if (liveStartedAt === null) return false;
  return (
    liveStartedAt - sessionStart > SAME_OPEN_TOLERANCE_MS && liveStartedAt - lastSeenAt > MERGE_WINDOW_MS
  );
}

/**
 * 종료 시각 결정.
 * - 치지직 closeDate는 그 방송(openDate)이 우리 세션과 같은 방송일 때만 쓴다:
 *   openDate가 세션 시작 이후이고, 마지막 관측 후 10분 이내에 시작한 방송(=병합 대상)이어야 함.
 *   아니면 서버가 멈춘 사이 다른 방송이 끝난 것 → 그 closeDate는 이 세션 것이 아니다.
 * - 그 외에는 감지 시각. 단 마지막 관측이 오래됐으면(중단 후 재기동) 마지막 관측 시각.
 */
export function decideEndedAt(
  sessionStart: number,
  lastSeenAt: number,
  now: number,
  closed: { openDate: number | null; closeDate: number | null } | null,
): number {
  if (closed?.openDate != null && closed.closeDate != null) {
    const sameBroadcast =
      closed.openDate >= sessionStart - SAME_OPEN_TOLERANCE_MS &&
      closed.openDate <= lastSeenAt + MERGE_WINDOW_MS &&
      closed.closeDate >= sessionStart;
    if (sameBroadcast) return closed.closeDate;
  }
  if (now - lastSeenAt > STALE_SEEN_MS) return Math.max(lastSeenAt, sessionStart);
  return now;
}

/** 기동 시 미종료 세션 복원 — 마지막 스냅샷을 마지막 관측 시각으로 */
export async function restoreOpenSessions(): Promise<number> {
  const open = await db
    .select({ id: sessions.id, streamerId: sessions.streamerId, startedAt: sessions.startedAt, lastAt: max(snapshots.at) })
    .from(sessions)
    .leftJoin(snapshots, eq(snapshots.sessionId, sessions.id))
    .where(isNull(sessions.endedAt))
    .groupBy(sessions.id, sessions.streamerId, sessions.startedAt);
  for (const s of open) {
    const start = s.startedAt.getTime();
    states.set(s.streamerId, {
      sessionId: s.id,
      sessionStart: start,
      lastSeenAt: Math.max(start, s.lastAt ? new Date(s.lastAt).getTime() : 0),
      lastSnapshotAt: 0,
    });
  }
  return open.length;
}

/** 방송 중 신호 처리. 진행 중 세션의 시작 시각을 반환 */
export async function onLive(
  streamerId: number,
  platform: 'chzzk' | 'soop',
  live: LiveInfo,
): Promise<Date> {
  const st = state(streamerId);
  const now = Date.now();

  if (st.sessionId !== null && isNewBroadcast(st.sessionStart, st.lastSeenAt, live.startedAt?.getTime() ?? null)) {
    // 놓친 사이에 이전 방송은 끝났다 — 마지막으로 살아 있던 시각에 닫는다
    const endedAt = new Date(Math.max(st.lastSeenAt, st.sessionStart));
    await db
      .update(sessions)
      .set({ endedAt })
      .where(and(eq(sessions.id, st.sessionId), isNull(sessions.endedAt)));
    console.log(`■ 이전 방송 분리 종료 #${streamerId} (${endedAt.toISOString()})`);
    st.sessionId = null;
  }

  if (st.sessionId === null) {
    const startedAt = live.startedAt ?? new Date(now);
    const resumed = await findResumable(streamerId, startedAt);
    if (resumed) {
      // 직전 세션 병합(끊김 재시작) 또는 재시작 전 세션 이어받기
      await db
        .update(sessions)
        .set({ endedAt: null, title: live.title || undefined })
        .where(eq(sessions.id, resumed.id));
      st.sessionId = resumed.id;
      st.sessionStart = resumed.startedAt.getTime();
    } else {
      const [row] = await db
        .insert(sessions)
        .values({
          streamerId,
          platform,
          title: live.title,
          category: live.category,
          startedAt,
          peakViewers: live.viewers,
          accumulate: live.accumulate,
          source: 'poll',
        })
        .$returningId();
      st.sessionId = row.id;
      st.sessionStart = startedAt.getTime();
      console.log(`▶ 방송 시작 감지 #${streamerId} "${live.title}"`);
    }
  }
  st.lastSeenAt = now;

  // OPEN→OPEN: peak·제목·누적 갱신
  const sessionStart = new Date(st.sessionStart);
  const current = await db
    .select({ peak: sessions.peakViewers, title: sessions.title, category: sessions.category })
    .from(sessions)
    .where(eq(sessions.id, st.sessionId));
  if (current.length === 0) {
    // 세션이 외부에서 삭제된 경우 — 상태 리셋 후 다음 폴링에서 재생성
    st.sessionId = null;
    return sessionStart;
  }
  const cur = current[0];
  const patch: Partial<typeof sessions.$inferInsert> = {};
  if (live.viewers > cur.peak) patch.peakViewers = live.viewers;
  if (live.title && live.title !== cur.title) patch.title = live.title;
  if (live.category && live.category !== cur.category) patch.category = live.category;
  if (live.accumulate != null) patch.accumulate = live.accumulate;
  if (Object.keys(patch).length > 0) {
    await db.update(sessions).set(patch).where(eq(sessions.id, st.sessionId));
  }
  return sessionStart;
}

/**
 * 오프라인 신호 처리.
 * closed: 치지직이 남겨 주는 직전 방송의 openDate/closeDate (숲은 null)
 */
export async function onOffline(
  streamerId: number,
  closed: { openDate: Date | null; closeDate: Date | null } | null,
): Promise<void> {
  const st = state(streamerId);
  if (st.sessionId === null) return;

  const endedAt = decideEndedAt(
    st.sessionStart,
    st.lastSeenAt,
    Date.now(),
    closed ? { openDate: closed.openDate?.getTime() ?? null, closeDate: closed.closeDate?.getTime() ?? null } : null,
  );
  await db
    .update(sessions)
    .set({ endedAt: new Date(endedAt) })
    .where(and(eq(sessions.id, st.sessionId), isNull(sessions.endedAt)));
  console.log(`■ 방송 종료 기록 #${streamerId}`);
  st.sessionId = null;
}

/** 스냅샷을 기록해야 할 세션 id 반환 (간격 미달이면 null) */
export function snapshotDue(streamerId: number): number | null {
  const st = state(streamerId);
  if (st.sessionId === null) return null;
  const now = Date.now();
  if (now - st.lastSnapshotAt < SNAPSHOT_INTERVAL_MS) return null;
  st.lastSnapshotAt = now;
  return st.sessionId;
}

/**
 * 이어받을 세션 탐색:
 *  1) openDate가 같은(±60초) 세션 — 방송 중 서버 재시작 케이스
 *  2) 종료 후 10분 이내 세션 — 인터넷 끊김 재시작 케이스
 */
async function findResumable(streamerId: number, startedAt: Date): Promise<Session | null> {
  const [last] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.streamerId, streamerId))
    .orderBy(desc(sessions.startedAt))
    .limit(1);
  if (!last) return null;

  if (Math.abs(last.startedAt.getTime() - startedAt.getTime()) <= SAME_OPEN_TOLERANCE_MS) {
    return last;
  }
  if (
    last.endedAt &&
    startedAt.getTime() - last.endedAt.getTime() <= MERGE_WINDOW_MS &&
    startedAt.getTime() > last.endedAt.getTime()
  ) {
    return last;
  }
  return null;
}
