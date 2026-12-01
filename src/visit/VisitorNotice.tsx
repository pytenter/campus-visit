import { useEffect, useRef, useState } from 'react';

const READING_MS = 5000;
const CAMPUS_MAP = `${import.meta.env.BASE_URL}campus-map.jpg`;
const NOTICE_ITEMS = [
  '请按确认行程中的时间和地点集合。如需迟到或取消，请提前联系组织方。',
  '参观期间请跟随讲解员。需要暂时离队时，请先告知讲解员。',
  '请沿校园开放路线参观，未经允许请勿进入教学、办公及其他限制区域。',
  '请保持安静和环境整洁。进入明湖餐厅时，请有序排队，遵守现场安排。',
  '如遇天气变化、场地调整或其他突发情况，请听从讲解员和现场工作人员的指引。',
];

export function VisitorNotice({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [seconds, setSeconds] = useState(READING_MS / 1000);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    titleRef.current?.focus({ preventScroll: true });
    if (contentRef.current) contentRef.current.scrollTop = 0;

    let timeLeft = READING_MS;
    let visibleSince = document.hidden ? null : performance.now();
    const remaining = (now: number) => Math.max(0, visibleSince === null ? timeLeft : timeLeft - (now - visibleSince));
    function updateCountdown() {
      setSeconds(Math.ceil(remaining(performance.now()) / 1000));
    }
    function trackVisibility() {
      const now = performance.now();
      timeLeft = remaining(now);
      visibleSince = document.hidden ? null : now;
      updateCountdown();
    }

    const interval = window.setInterval(updateCountdown, 100);
    document.addEventListener('visibilitychange', trackVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', trackVisibility);
      dialog.close();
    };
  }, []);

  return <dialog className="notice-dialog" ref={dialogRef} aria-labelledby="notice-title" onCancel={(event) => {
    event.preventDefault();
    onCancel();
  }}>
    <header className="notice-header"><h2 ref={titleRef} tabIndex={-1} id="notice-title">访客须知</h2></header>
    <div className="notice-content" ref={contentRef}>
      <ol>{NOTICE_ITEMS.map((item) => <li key={item}>{item}</li>)}</ol>
      <figure>
        <figcaption>校园地图</figcaption>
        <a href={CAMPUS_MAP} target="_blank" rel="noreferrer" aria-label="放大校园地图（在新标签页打开）">
          <img src={CAMPUS_MAP} width={2160} height={1620} alt="华南理工大学广州国际校区地图" />
          <span className="notice-map-action" aria-hidden="true">查看大图 ↗</span>
        </a>
      </figure>
    </div>
    <footer className="notice-footer">
      {failed && <p role="alert">预约提交失败，请重试。</p>}
      <button className="secondary-button" type="button" onClick={onCancel}>返回修改</button>
      <button type="button" disabled={seconds > 0} onClick={() => {
        if (seconds === 0 && !onConfirm()) setFailed(true);
      }}>{seconds > 0 ? `请阅读须知（${seconds} 秒）` : '已阅读，提交预约'}</button>
    </footer>
  </dialog>;
}
