import { Link, useParams } from 'react-router-dom';
import { avatar, vodThumb } from '../lib/avatar';
import { HttpError, useStreamerDetail, useStreamerVods } from '../api/hooks';
import { BroadcastRecord } from '../components/BroadcastRecord';
import { FALLBACK_COLOR, fmtCompact, fmtDurClock, fmtDurKo, fmtRelDate } from '../lib/format';
import { useTitle } from '../lib/useTitle';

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
      <div className="dhead">
        <div className="wrap">
          <img src={avatar(s.profileImage, 240)} alt={s.name} />
          <div>
            <h1 className="jua">
              {s.name}
              {s.live && (
                <span className="lbadge">
                  <i />
                  LIVE
                </span>
              )}
            </h1>
            <div className="meta">
              <span className={`pfbadge ${s.platform}`}>{s.platform === 'soop' ? '숲' : '치지직'}</span>
              <span className="num">팔로워 {fmtCompact(s.followers)}</span>
              {s.live && <span>{s.live.title}</span>}
            </div>
          </div>
        </div>
      </div>

      <div className="wrap">
        <div className="dstats">
          <div className="dstat">
            <i>이번 달 방송</i>
            <b className="num">
              {s.stats.monthCount}
              <em>회 · {s.stats.monthHours}시간</em>
            </b>
          </div>
          <div className="dstat">
            <i>마지막 방송</i>
            <b className={s.stats.lastSession ? 'num' : ''}>
              {s.stats.lastSession ? (
                <>
                  {s.stats.lastSession.endedAt === null
                    ? '방송 중'
                    : fmtRelDate(s.stats.lastSession.startedAt)}
                  <em>
                    {s.stats.lastSession.endedAt === null
                      ? ` · ${fmtDurKo(s.stats.lastSession.durationMs)}째`
                      : ` · ${fmtDurKo(s.stats.lastSession.durationMs)}`}
                  </em>
                </>
              ) : (
                '—'
              )}
            </b>
          </div>
          <div className="dstat">
            <i>최고 동시 시청</i>
            <b className="num">{s.stats.bestPeak > 0 ? s.stats.bestPeak.toLocaleString('ko-KR') : '—'}</b>
          </div>
          <div className="dstat">
            <i>주로 하는 카테고리</i>
            <b style={{ fontSize: 16 }}>{s.stats.topCategory ?? '—'}</b>
          </div>
        </div>

        <BroadcastRecord id={id} color={c} liveThumbnail={s.live?.thumbnail ?? null} liveUrl={s.live?.url ?? null} />
        <Vods id={id} color={c} />
      </div>
    </main>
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
                <span className="when">{fmtRelDate(v.publishedAt)}</span>
              </span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
