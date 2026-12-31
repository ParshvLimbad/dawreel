import { Bookmark, Camera, Ellipsis, Heart, MessageCircle, Music2, Send } from 'lucide-react';
import { safeZoneRect } from '../../engine/snap';

const SIDE = [
  { Icon: Heart, y: 960, count: '12.4K' },
  { Icon: MessageCircle, y: 1112, count: '318' },
  { Icon: Send, y: 1264, count: '1,024' },
  { Icon: Bookmark, y: 1416, count: '2,310' },
];

/** What a phone app puts on top of a reel. Only for the preview, never in the exported video. */
export function SafeArea({ x, y, scale, w, h }: { x: number; y: number; scale: number; w: number; h: number }) {
  const s = safeZoneRect(w, h);
  const tall = h / w > 1.5;
  return (
    <svg x={x} y={y} width={w * scale} height={h * scale} viewBox={`0 0 ${w} ${h}`} data-safe-area data-motion="fade">
      <path
        d={`M0 0H${w}V${h}H0ZM${s.left} ${s.top}V${s.bottom}H${s.right}V${s.top}Z`}
        fill="rgba(0,0,0,0.42)"
        fillRule="evenodd"
      />
      <rect
        x={s.left}
        y={s.top}
        width={s.right - s.left}
        height={s.bottom - s.top}
        rx={14}
        fill="none"
        stroke="#8cff00"
        strokeWidth={4}
        strokeDasharray="20 14"
      />
      {tall && (
        <g fill="#fff" color="#fff" fontFamily="Geist UI, system-ui, sans-serif" fontWeight={600}>
          <text x={s.left} y={136} fontSize={56} fontWeight={700}>
            Reels
          </text>
          <Camera x={948} y={84} size={68} />
          {SIDE.map(({ Icon, y: top, count }) => (
            <g key={count}>
              <Icon x={968} y={top} size={72} />
              <text x={1004} y={top + 112} fontSize={30} textAnchor="middle">
                {count}
              </text>
            </g>
          ))}
          <Ellipsis x={972} y={1568} size={64} />
          <rect x={970} y={1670} width={68} height={68} rx={16} fill="#333333" stroke="#fff" strokeWidth={4} />
          <Music2 x={985} y={1685} size={38} />

          <circle cx={s.left + 38} cy={1600} r={36} fill="#333333" stroke="#fff" strokeWidth={4} />
          <circle cx={s.left + 38} cy={1590} r={12} />
          <path d={`M${s.left + 16} 1622a22 18 0 0 1 44 0Z`} />
          <text x={s.left + 96} y={1613} fontSize={38} fontWeight={700}>
            yourname
          </text>
          <rect x={s.left + 296} y={1570} width={150} height={60} rx={16} fill="none" stroke="#fff" strokeWidth={3} />
          <text x={s.left + 371} y={1611} fontSize={32} textAnchor="middle">
            Follow
          </text>
          <text x={s.left} y={1700} fontSize={34} fontWeight={400}>
            Your caption shows here… more
          </text>
          <Music2 x={s.left} y={1740} size={34} />
          <text x={s.left + 48} y={1769} fontSize={32} fontWeight={400}>
            yourname · Original audio
          </text>
          <rect x={0} y={1868} width={w} height={6} opacity={0.4} />
          <rect x={0} y={1868} width={w * 0.35} height={6} />
        </g>
      )}
    </svg>
  );
}
