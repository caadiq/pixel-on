import { useEffect, useRef, useState } from 'react';

/**
 * 치지직 라이브 미리보기 — hls.js로 무음 저지연 재생 (홈 호버 팝업·상세 썸네일 공용).
 * active가 false가 되면 재생을 끊고 리소스를 해제한다.
 */
export function useHlsPreview(streamerId: number, active: boolean) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!active) return;
    let hls: { destroy(): void } | null = null;
    let alive = true;
    void (async () => {
      const res = await fetch(`/api/streamers/${streamerId}/preview`);
      const { url } = (await res.json()) as { url: string | null };
      const video = videoRef.current;
      if (!alive || !url || !video) return;
      const { default: Hls } = await import('hls.js');
      if (!alive) return;
      if (Hls.isSupported()) {
        /**
         * 저지연 설정 — 목표 지연은 재생목록의 PART-HOLD-BACK(치지직 실측 ≈3.05초)을 따른다.
         * ⚠ liveSyncDuration / liveSyncDurationCount / liveMaxLatency* 를 "생성자 인자"로 주지 말 것:
         *   hls.js는 userConfig에 그 키가 있는지만 보고 PART-HOLD-BACK을 통째로 버린 뒤
         *   liveSyncDurationCount(3) × targetduration(10) = 30초로 되돌아간다
         *   (latency-controller.ts targetLatency). 두 계열을 섞으면 생성자에서 예외까지 던진다.
         */
        const h = new Hls({
          lowLatencyMode: true, // 1.6.16 기본값도 true — 의도 고정용 명시
          maxMaxBufferLength: 20, // 실효 버퍼 상한 (maxBufferLength는 하한이라 여기서 무의미)
          backBufferLength: 0,
          maxLiveSyncPlaybackRate: 1.2, // 밀렸을 때만 개입해 따라잡음 (무음이라 티 안 남)
          abrEwmaDefaultEstimate: 3_000_000, // 첫 조각부터 720p로 시작
        });
        // 저지연 재생목록이 아닌 경우(PART-HOLD-BACK 없음)의 폴백을 30초 → 6초로.
        // userConfig가 아니라 config에만 넣어야 위 경고의 덮어쓰기를 피한다.
        h.config.liveSyncDuration = 6;
        hls = h;
        h.on(Hls.Events.MANIFEST_PARSED, () => {
          // 720p 상한 (팝업 크기상 1080p는 낭비) — 고정이 아니라 상한이라 회선이 나쁘면 ABR이 내려감
          const idx = h.levels.findIndex((l) => l.height >= 720);
          if (idx >= 0) h.autoLevelCapping = idx;
        });
        if (import.meta.env.DEV) (window as unknown as { __hls?: unknown }).__hls = h; // dev 지연 측정용
        h.loadSource(url);
        h.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = url; // Safari 네이티브 HLS
      } else {
        return;
      }
      void video.play().catch(() => {});
    })();
    return () => {
      alive = false;
      hls?.destroy();
      // Safari 네이티브 HLS 경로는 src를 직접 넣었으므로 비워서 연결을 끊음
      const v = videoRef.current;
      if (v?.getAttribute('src')) {
        v.removeAttribute('src');
        v.load();
      }
    };
  }, [streamerId, active]);

  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);

  return { videoRef, playing, onPlaying: () => setPlaying(true) };
}
