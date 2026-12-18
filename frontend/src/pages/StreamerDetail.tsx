import { Link, useParams } from 'react-router-dom';
import { avatar, vodThumb } from '../lib/avatar';
import { HttpError, useStreamerDetail, useStreamerVods } from '../api/hooks';
import type { StreamerDetail as StreamerDetailData } from '../api/types';
import { BroadcastRecord } from '../components/BroadcastRecord';
import { FALLBACK_COLOR, fmtCompact, fmtDurClock, fmtDurKo, fmtRelDate, fmtTime } from '../lib/format';
import { useTitle } from '../lib/useTitle';
import { canHover } from '../lib/device';
import { useHlsPreview } from '../lib/useHlsPreview';
import { useRef, useState } from 'react';

export function StreamerDetail() {
  const id = Number(useParams().id);
  const { data: s, isLoading, isError, error, refetch, isFetching } = useStreamerDetail(id);
  useTitle(s?.name);

  if (isLoading) return <div className="loading">불러오는 중…</div>;
  // 없는(또는 비활성) 스트리머는 재시도해도 같으므로 바로 안내
  if (isError && error instanceof HttpError && error.status === 404)
    return (
      <main className="wrap">
        <div className="loading">
          스트리머를 찾을 수 없어요
          <br />
          <Link className="retrybtn" to="/" style={{ display: 'inline-block' }}>
            홈으로
          </Link>
        </div>
      </main>
    );
  // 통신 실패(모바일 네트워크 끊김·캐시된 오류 등)와 '없는 스트리머'를 구분하고 재시도 제공
  if (isError)
    return (
      <main className="wrap">
        <div className="loading">
          불러오지 못했어요
          <br />
          <button className="retrybtn" onClick={() => void refetch()} disabled={isFetching}>
            {isFetching ? '다시 시도 중…' : '다시 시도'}
          </button>
        </div>
      </main>
    );
  if (!s) return <div className="loading">스트리머를 찾을 수 없어요</div>;

  const c = s.color ?? FALLBACK_COLOR;

  return (
    <main style={{ '--c': c } as React.CSSProperties}>
      <DetailHero s={s} />

      <div className="wrap">
        <BroadcastRecord
          id={id}
          color={c}
          liveThumbnail={s.live?.thumbnail ?? null}
          liveUrl={s.live?.url ?? null}
          topCategory={s.stats.topCategory}
        />
        <Vods id={id} color={c} />
      </div>
    </main>
  );
}

const ExtIcon = () => (
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 4h6v6" />
    <path d="M20 4l-9 9" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </svg>
);
const PlayIcon = () => (
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
    <path d="M7 4.5v15l13-7.5z" />
  </svg>
);

/** "오후 3시" */
const hourLabel = (h: number) => `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}시`;

/**
 * 상세 상단 (시안 B) — 방송 중이면 실시간 썸네일, 아니면 최근 다시보기를 크게.
 * 둘 다 없으면 프로필·통계만.
 */
function DetailHero({ s }: { s: StreamerDetailData }) {
  const { data: vodData } = useStreamerVods(s.id);
  const { dataUpdatedAt: detailAt } = useStreamerDetail(s.id);
  const live = s.live;
  const vod = live ? null : (vodData?.vods[0] ?? null);
  const chLabel = s.platform === 'soop' ? '숲 방송국' : '치지직 채널';

  // 마우스를 0.5초 올리면 썸네일 자리에서 바로 라이브 재생 (치지직은 직접 재생, 숲은 백엔드 중계)
  const canPreview = !!live;
  const [hover, setHover] = useState(false);
  const hoverTimer = useRef<number | undefined>(undefined);
  const { videoRef, playing, onPlaying } = useHlsPreview(s.id, canPreview && hover);
  const enter = () => {
    if (!canPreview || !canHover()) return;
    hoverTimer.current = window.setTimeout(() => setHover(true), 500);
  };
  const leave = () => {
    window.clearTimeout(hoverTimer.current);
    setHover(false);
  };

  // 방송 중 썸네일 URL은 고정이라 캐시버스터로 갱신
  const media = live
    ? {
        url: live.url,
        thumb: live.thumbnail ? `${live.thumbnail}${live.thumbnail.includes('?') ? '&' : '?'}t=${detailAt}` : null,
        title: live.title || '(제목 없음)',
        category: live.category,
      }
    : vod
      ? { url: vod.url, thumb: vod.thumbnail ? vodThumb(vod.thumbnail) : null, title: vod.title, category: vod.category }
      : null;
  // 다시보기 시작 시각 = 업로드(종료) − 길이 → 방송일은 시작일 기준
  const vodStart = vod ? new Date(new Date(vod.publishedAt).getTime() - vod.duration * 1000).toISOString() : null;

  return (
    <div className={`dhero ${media ? '' : 'nomedia'}`}>
      <div className="wrap dhero-in">
        {media && (
          <a
            className={`dh-media ${playing ? 'playing' : ''}`}
            href={media.url}
            target="_blank"
            rel="noreferrer"
            aria-label={live ? `${s.name} 방송 보러 가기` : '최근 방송 다시보기'}
            onMouseEnter={enter}
            onMouseLeave={leave}
          >
            {media.thumb ? <img src={media.thumb} alt="" decoding="async" /> : <span className="dh-fallback" />}
            {canPreview && <video ref={videoRef} className={playing ? 'on' : ''} muted playsInline onPlaying={onPlaying} />}
            <span className="dh-badges">
              {live ? (
                <>
                  <span className="onair static">
                    <i />
                    LIVE
                  </span>
                  <span className="dh-chip num">{live.viewers.toLocaleString('ko-KR')}명 시청</span>
                </>
              ) : (
                <>
                  <span className="dh-chip light">다시보기</span>
                  <span className="dh-chip">{fmtRelDate(vodStart!)} 방송</span>
                </>
              )}
            </span>
            <span className="dh-time num">
              {live ? fmtDurClock((Date.now() - new Date(live.startedAt).getTime()) / 1000) : fmtDurClock(vod!.duration)}
            </span>
          </a>
        )}

        <div className="dh-who">
          <img className={live ? 'on' : ''} src={avatar(s.profileImage, 240)} alt="" />
          <div>
            <h1 className="jua">{s.name}</h1>
            <div className="meta">
              <span className={`pfbadge ${s.platform}`}>{s.platform === 'soop' ? '숲' : '치지직'}</span>
              <span className="num">팔로워 {fmtCompact(s.followers)}</span>
            </div>
          </div>
          <a className="dh-chicon" href={s.channelUrl} target="_blank" rel="noreferrer" aria-label={`${chLabel} 열기`}>
            <ExtIcon />
          </a>
        </div>

        {media && (
          <div className="dh-now">
            <b>{media.title}</b>
            <span className="dh-meta">
              {media.category && <span className="dh-cat">{media.category}</span>}
              <span className="num">
                {live
                  ? `${fmtTime(live.startedAt)} 시작`
                  : `${fmtRelDate(vodStart!)} ${fmtTime(vodStart!)} · ${fmtDurKo(vod!.duration * 1000)}`}
              </span>
            </span>
          </div>
        )}

        <div className="dh-acts">
          {live ? (
            <a className="dh-btn live" href={live.url} target="_blank" rel="noreferrer">
              <PlayIcon />
              방송 보러 가기
            </a>
          ) : vod ? (
            <a className="dh-btn" href={vod.url} target="_blank" rel="noreferrer">
              <PlayIcon />
              다시보기 보기
            </a>
          ) : null}
          <a className="dh-btn ghost" href={s.channelUrl} target="_blank" rel="noreferrer">
            {chLabel}
            <ExtIcon />
          </a>
        </div>
        {!live && (
          <p className="dh-note">
            지금은 방송 중이 아니에요
            {s.stats.usualStartHour !== null && (
              <>
                {' '}· 보통 <b>{hourLabel(s.stats.usualStartHour)}</b>쯤 켜요
              </>
            )}
          </p>
        )}

        <div className="dh-stats">
          <div>
            <b className="num">
              {s.stats.monthCount}회<em> · {s.stats.monthHours}시간</em>
            </b>
            <span>최근 30일</span>
          </div>
          <div>
            <b className="num">{s.stats.avgMs > 0 ? fmtDurKo(s.stats.avgMs) : '—'}</b>
            <span>평균 방송 시간</span>
          </div>
          <div>
            <b className="num">{s.stats.bestPeak > 0 ? s.stats.bestPeak.toLocaleString('ko-KR') : '—'}</b>
            <span>최고 시청자 수</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Vods({ id, color }: { id: number; color: string }) {
  const { data } = useStreamerVods(id);
  if (!data || data.vods.length === 0) return null;

  return (
    <section className="sec">
      <div className="shead">
        <h2>다시보기</h2>
        <Link to={`/vods?s=${id}`} className="more">전체보기 →</Link>
      </div>
      <div className="vgrid">
        {data.vods.slice(0, 8).map((v, i) => (
          <a
            key={v.id}
            className="vod"
            href={v.url}
            target="_blank"
            rel="noreferrer"
            style={{ '--c': color, animationDelay: `${i * 0.04}s` } as React.CSSProperties}
          >
            <div className="th">
              {v.thumbnail && <img src={vodThumb(v.thumbnail)} alt="" loading="lazy" decoding="async" />}
              <span className="dur num">{fmtDurClock(v.duration)}</span>
            </div>
            <div className="bd">
              <b>{v.title}</b>
              <span className="sub">
                {v.category && <span className="vcat">{v.category}</span>}
                {/* 업로드(종료) 시각이 아니라 시작 시각 기준 — 방송 이력과 날짜를 맞춘다 */}
                <span className="when">{fmtRelDate(new Date(new Date(v.publishedAt).getTime() - v.duration * 1000).toISOString())}</span>
              </span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
