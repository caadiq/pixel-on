/** 불러오기 실패 안내 + 다시 시도 (빈 화면·무한 로딩·"기록 없음" 오인 방지) */
export function ErrorState({
  onRetry,
  retrying = false,
  message = '불러오지 못했어요',
  compact = false,
}: {
  onRetry?: () => void;
  retrying?: boolean;
  message?: string;
  /** 패널 안에 들어가는 작은 형태 */
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'empty' : 'loading'} role="alert">
      {message}
      {onRetry && (
        <>
          <br />
          <button className="retrybtn" onClick={onRetry} disabled={retrying}>
            {retrying ? '다시 시도 중…' : '다시 시도'}
          </button>
        </>
      )}
    </div>
  );
}
