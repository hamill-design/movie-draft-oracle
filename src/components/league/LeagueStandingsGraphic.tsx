import type { CSSProperties } from 'react';
import avatarCircle from '@/assets/illustrations/league-standings/avatar-circle.svg';
import avatar1Mask from '@/assets/illustrations/league-standings/avatar-1-mask.svg';
import avatar1 from '@/assets/illustrations/league-standings/avatar-1.svg';
import avatar2Mask from '@/assets/illustrations/league-standings/avatar-2-mask.svg';
import avatar2 from '@/assets/illustrations/league-standings/avatar-2.svg';
import avatar3Mask from '@/assets/illustrations/league-standings/avatar-3-mask.svg';
import avatar3 from '@/assets/illustrations/league-standings/avatar-3.svg';
import linePurple from '@/assets/illustrations/league-standings/line-purple.svg';
import lineLavender from '@/assets/illustrations/league-standings/line-lavender.svg';
import lineBlue from '@/assets/illustrations/league-standings/line-blue.svg';

/**
 * The "League Standings" illustration from the Movie Draft Dark Figma file (Leagues page): three ranked players above a
 * three-line chart. Drawn from the Figma exports at their original sizes (the card is 310px wide) so it matches the
 * design; the pixel offsets below are the design's own.
 */

interface AvatarSpec {
  /** Silhouette (the face and shoulders) and the circle shape that clips it. */
  mask: string;
  art: string;
  /** Where the circle sits inside the avatar box (the design offsets it by a fraction of a pixel in two of the three). */
  circleTop: number;
  circleLeft: number;
  /** Where the artwork sits and how big it is. */
  artLeft: number;
  artTop: number;
  artWidth: number;
  artHeight: number;
  /** The artwork is clipped to the circle, so the circle is slid back by the artwork's own offset. */
  maskX: number;
  maskY: number;
  /** Width of the avatar box. */
  width: number;
  badge: { rank: number; left: number; background: string; border: string };
}

const AVATARS: AvatarSpec[] = [
  {
    mask: avatar1Mask,
    art: avatar1,
    circleLeft: 0,
    circleTop: 0,
    artLeft: 14.38,
    artTop: 7.72,
    artWidth: 34.028,
    artHeight: 56.438,
    maskX: -14.385,
    maskY: -7.719,
    width: 60.884,
    badge: { rank: 1, left: 21.97, background: '#FFD60A', border: '#FFF2B2' },
  },
  {
    mask: avatar2Mask,
    art: avatar2,
    circleLeft: 0,
    circleTop: 0.14,
    artLeft: 7.32,
    artTop: 6.61,
    artWidth: 51.551,
    artHeight: 57.202,
    maskX: -7.258,
    maskY: -6.613,
    width: 60.943,
    badge: { rank: 2, left: 22.11, background: '#CCCCCC', border: '#E5E5E5' },
  },
  {
    mask: avatar3Mask,
    art: avatar3,
    circleLeft: 0.02,
    circleTop: 0.14,
    artLeft: 5.22,
    artTop: 6.35,
    artWidth: 42.395,
    artHeight: 60.542,
    maskX: -5.221,
    maskY: -6.349,
    width: 60.905,
    badge: { rank: 3, left: 21.97, background: '#DE7E3E', border: '#FFAE78' },
  },
];

function maskStyle(mask: string, x: number, y: number): CSSProperties {
  const url = `url("${mask}")`;
  return {
    WebkitMaskImage: url,
    maskImage: url,
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskSize: '60.885px 60.869px',
    maskSize: '60.885px 60.869px',
    WebkitMaskPosition: `${x}px ${y}px`,
    maskPosition: `${x}px ${y}px`,
    maskMode: 'alpha',
  };
}

export function LeagueStandingsGraphic({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={`flex w-[310px] max-w-full shrink-0 flex-col items-center gap-[10.528px] rounded-[3.509px] border-[0.439px] border-solid border-[#393C3C] bg-[#1D1D1F] p-[10.089px] font-brockmann ${className ?? ''}`}
    >
      <p className="m-0 w-[288.943px] max-w-full whitespace-nowrap text-center text-[10.528px] font-bold uppercase leading-[14.038px] tracking-[0.4211px] text-[#FCFFFF]">
        League standings
      </p>

      <div className="flex h-[69.064px] w-[220.509px] max-w-full items-start justify-between">
        {AVATARS.map((avatar) => (
          <div key={avatar.badge.rank} className="relative h-[69.058px] shrink-0" style={{ width: avatar.width }}>
            <img
              alt=""
              src={avatarCircle}
              width={60.884}
              height={60.869}
              className="absolute block max-w-none"
              style={{ left: avatar.circleLeft, top: avatar.circleTop, width: 60.884, height: 60.869 }}
            />
            <div
              className="absolute"
              style={{
                left: avatar.artLeft,
                top: avatar.artTop,
                width: avatar.artWidth,
                height: avatar.artHeight,
                ...maskStyle(avatar.mask, avatar.maskX, avatar.maskY),
              }}
            >
              <img alt="" src={avatar.art} className="absolute inset-0 block size-full max-w-none" />
            </div>
            <div
              className="absolute top-[52.18px] flex size-[16.883px] items-center justify-center rounded-full border-[1.055px] border-solid text-[8.441px] font-bold leading-[12.662px] text-[#1D1D1F]"
              style={{ left: avatar.badge.left, background: avatar.badge.background, borderColor: avatar.badge.border }}
            >
              {avatar.badge.rank}
            </div>
          </div>
        ))}
      </div>

      <div className="relative aspect-[1296/663] w-full shrink-0">
        <img
          alt=""
          src={linePurple}
          className="absolute block max-w-none"
          style={{ top: '-0.01%', right: '0.21%', bottom: '17.13%', left: 0, width: '99.79%', height: '82.88%' }}
        />
        <img
          alt=""
          src={lineLavender}
          className="absolute block max-w-none"
          style={{ top: '39.68%', right: '0.01%', bottom: '8.94%', left: '1.52%', width: '98.47%', height: '51.38%' }}
        />
        <img
          alt=""
          src={lineBlue}
          className="absolute block max-w-none"
          style={{ top: '63.2%', right: '0.22%', bottom: 0, left: '1.61%', width: '98.17%', height: '36.8%' }}
        />
      </div>
    </div>
  );
}
