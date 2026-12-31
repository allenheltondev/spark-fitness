import { useId, type ReactNode } from 'react';
import type { Emotion, Energy } from '../types';

export type SparkProp = 'none' | 'barbell' | 'dumbbell' | 'kettlebell';

export interface SparkPoseProps {
  energy: Energy;
  emotion: Emotion;
  prop?: SparkProp;
}

/** The one silhouette every energy shares. */
export const STAR =
  'M7 81 C76 78 91 12 168 7 C124 31 131 75 194 99 C149 99 111 139 76 175 C91 127 55 92 7 81 Z';
export const INK = '#1a0f2e';
export const ORANGE = '#ff6908';
export const DEEP = '#a82d0b';
export const MINT = '#6ff2b4';
export const IVORY = '#fff6e0';
export const GLOW = '#ffd93d';
/** Static poses and sprite frames share one canvas, so swapping between them never moves Spark. */
export const VIEW_BOX = '-10 -40 220 240';

const about = (scale: number) => `translate(102 90) scale(${scale}) translate(-102 -90)`;

export function Limb({ d }: { d: string }) {
  return (
    <>
      <path d={d} fill="none" stroke={INK} strokeWidth="12" strokeLinecap="round" />
      <path d={d} fill="none" stroke={ORANGE} strokeWidth="9" strokeLinecap="round" />
    </>
  );
}

export function Fist({ x, y, turn = 0 }: { x: number; y: number; turn?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <path d="M-14 2 C-16 -14 3 -18 11 -9 Q16 -4 13 3 Q13 14 0 13 Q-12 13 -14 2Z" fill={ORANGE} stroke={INK} strokeWidth="2" />
      <path d="M-13 0 Q-5 14 12 4 Q9 14 -2 12 Q-12 10 -13 0" fill={DEEP} />
      <path d="M-4 -12 Q-7 -8 -6 -4 M3 -12 Q0 -9 1 -4 M13 -2 Q6 -6 6 0 Q6 4 11 4" fill="none" stroke={DEEP} strokeWidth="2" strokeLinecap="round" />
      <path d="M-12 -2 Q-11 -9 -5 -10Z" fill={IVORY} />
    </g>
  );
}

export function Foot({ x, y, turn = 0 }: { x: number; y: number; turn?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <path d="M-18 8 C-20 -18 17 -19 18 6 Q18 11 13 11 H-14 Q-18 11 -18 8Z" fill={ORANGE} stroke={INK} strokeWidth="2" />
      <path d="M-17 7 Q5 11 11 -6 Q18 0 16 9 H-16Z" fill={DEEP} />
      <path d="M-15 4 Q-13 -8 -1 -9 Q-10 -5 -15 4" fill={IVORY} />
    </g>
  );
}

export function Marks({ d }: { d: string }) {
  return <path d={d} fill="none" stroke="#ffe27a" strokeWidth="4.5" strokeLinecap="round" />;
}

export function Flames({ big }: { big: boolean }) {
  return (
    <g transform={big ? 'translate(100 48) scale(1.18) translate(-100 -48)' : undefined}>
      <path
        d="M64 62 C54 40 62 26 76 18 C74 30 80 34 86 36 C82 14 100 2 118 -2 C108 12 116 22 126 24 C138 16 152 14 166 2 C160 24 170 30 182 28 C172 44 176 60 164 72 Z"
        fill={ORANGE}
        stroke={DEEP}
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path
        d="M84 58 C80 44 88 38 94 36 C96 46 104 46 108 42 C104 28 114 20 122 16 C120 30 132 36 140 34 C146 30 150 26 154 22 C152 40 160 46 162 50 C156 62 146 66 140 68 Z"
        fill={GLOW}
      />
    </g>
  );
}

export function Body({ energy, clip, glow = 1 }: { energy: Energy; clip: string; glow?: number }) {
  const cracked = energy === 'ignition';
  const gold = energy === 'determined';
  return (
    <g>
      <path d={STAR} fill={ORANGE} stroke={INK} strokeWidth="2" />
      <path
        d={STAR}
        transform={about(cracked ? 0.9 : 0.88)}
        fill={cracked ? '#33202f' : gold ? '#ffbe0b' : GLOW}
      />
      {gold && <path d="M48 82 C88 63 97 34 139 21 Q104 52 141 86 Q111 87 87 135 Q84 97 48 82" fill={GLOW} />}
      {energy === 'ember' && <path d={STAR} transform={about(0.66)} fill="#2e1a2c" />}
      {cracked ? (
        <g clipPath={`url(#${clip})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
          {[
            [ORANGE, 6],
            [GLOW, 2],
          ].map(([color, width]) => (
            <path
              key={color}
              stroke={color as string}
              strokeWidth={(width as number) * glow}
              d="M46 76 L66 86 L60 100 L76 112 M66 86 L84 62 L80 48 M84 62 L104 56 L118 36 L142 26 M118 36 L134 56 L128 70 L150 84 L176 86 M150 84 L134 104 L138 120 M60 100 L40 98 M76 112 L96 122 L92 142 L104 160 M96 122 L118 124 L130 116"
            />
          ))}
        </g>
      ) : (
        <g fill={IVORY}>
          <path d="M62 72 C83 63 107 25 144 16 C112 32 91 67 62 72" />
          <path d="M47 77 Q55 73 60 74 Q55 78 47 77" />
          <path d="M84 149 Q91 135 87 122 Q94 136 84 149" />
        </g>
      )}
      {cracked && <ellipse cx="102" cy="90" rx="34" ry="28" fill="#33202f" />}
    </g>
  );
}

function Eye({ x, y = 84, ry = 9, fill, dark }: { x: number; y?: number; ry?: number; fill: string; dark: boolean }) {
  return (
    <g>
      <ellipse cx={x} cy={y} rx="5.5" ry={ry} fill={fill} />
      {!dark && ry > 6 && <circle cx={x + 1.8} cy={y - 3.5} r="2" fill={IVORY} />}
    </g>
  );
}

export type EyeKind = 'open' | 'happy' | 'fierce' | 'sleepy' | 'proud' | 'squeeze' | 'side' | 'wide' | 'wink';
export type MouthKind = 'smile' | 'grin' | 'grit' | 'o' | 'cheer' | 'sip' | 'flat' | 'gasp' | 'none';

const EMOTION_FACE: Record<Emotion, { eyes: EyeKind; mouth: MouthKind }> = {
  neutral: { eyes: 'open', mouth: 'smile' },
  happy: { eyes: 'happy', mouth: 'grin' },
  focused: { eyes: 'fierce', mouth: 'grit' },
  sleepy: { eyes: 'sleepy', mouth: 'o' },
  proud: { eyes: 'proud', mouth: 'cheer' },
};

export interface FaceProps {
  energy: Energy;
  eyes: EyeKind;
  mouth: MouthKind;
  blush?: boolean;
}

export function Features({ energy, eyes, mouth, blush = true }: FaceProps) {
  const dark = energy === 'ember' || energy === 'ignition';
  const line = dark ? GLOW : INK;
  const stroke = { fill: 'none', stroke: line, strokeWidth: 4.5, strokeLinecap: 'round' as const };
  const eyeArt: Record<EyeKind, ReactNode> = {
    open: (
      <>
        <Eye x={87} fill={line} dark={dark} />
        <Eye x={117} fill={line} dark={dark} />
      </>
    ),
    wide: (
      <>
        <Eye x={87} y={82} ry={11} fill={line} dark={dark} />
        <Eye x={117} y={82} ry={11} fill={line} dark={dark} />
      </>
    ),
    wink: (
      <>
        <Eye x={87} fill={line} dark={dark} />
        <path d="M108 87 Q117 74 126 87" {...stroke} />
      </>
    ),
    happy: <path d="M78 87 Q87 74 96 87 M108 87 Q117 74 126 87" {...stroke} />,
    fierce: (
      <>
        <path d="M80 75 Q94 79 91 91 C87 99 77 93 80 75 M123 75 Q109 79 112 91 C116 99 126 93 123 75" fill={line} />
        <path d="M71 67 Q86 77 99 80 M133 67 Q118 77 105 80" {...stroke} strokeWidth="5" />
      </>
    ),
    sleepy: <path d="M79 85 Q87 91 95 85 M109 85 Q117 91 125 85" {...stroke} />,
    proud: <path d="M78 84 Q87 74 96 84 M108 84 Q117 74 126 84 M78 68 Q86 63 95 67 M109 67 Q118 63 126 68" {...stroke} />,
    squeeze: <path d="M80 78 L94 85 L80 92 M124 78 L110 85 L124 92" {...stroke} strokeLinejoin="round" />,
    // Half-lidded, pupils pushed to the corner: the unimpressed glance.
    side: (
      <>
        {[87, 117].map((x) => (
          <g key={x}>
            <path d={`M${x - 10} 83 H${x + 10} Q${x + 9} 96 ${x} 96 Q${x - 9} 96 ${x - 10} 83 Z`} fill={IVORY} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
            <ellipse cx={x + 4.5} cy="88.5" rx="4" ry="5" fill={INK} />
            <path d={`M${x - 11} 83 H${x + 11}`} {...stroke} />
          </g>
        ))}
        <path d="M76 75 H97 M107 72 Q118 66 128 70" {...stroke} />
      </>
    ),
  };
  const mouthArt: Record<MouthKind, ReactNode> = {
    smile: <path d="M94 103 Q102 109 110 103" {...stroke} />,
    grin: (
      <>
        <path d="M88 98 Q102 102 116 98 Q114 118 102 118 Q90 118 88 98 Z" fill={dark ? GLOW : INK} />
        <path d="M94 112 Q102 105 110 112 Q102 119 94 112 Z" fill="#ff6b5e" />
      </>
    ),
    grit: (
      <>
        <path d="M85 113 Q87 99 103 99 Q118 99 119 113 Q102 109 85 113Z" fill={IVORY} stroke={INK} strokeWidth="3" />
        <path d="M96 100 V111 M107 100 V111" stroke={INK} strokeWidth="1.8" />
      </>
    ),
    o: <ellipse cx="102" cy="105" rx="5" ry="6" fill={line} />,
    cheer: (
      <path d="M86 99 Q102 104 118 99 Q112 116 102 116 Q92 116 86 99 Z" fill={IVORY} stroke={INK} strokeWidth="3" />
    ),
    sip: <ellipse cx="100" cy="105" rx="4.5" ry="4" fill={line} />,
    flat: <path d="M93 106 L111 104" {...stroke} />,
    gasp: <ellipse cx="102" cy="108" rx="10" ry="11" fill={dark ? '#ff6b5e' : INK} stroke={line} strokeWidth="3.5" />,
    none: null,
  };
  return (
    <g>
      {eyeArt[eyes]}
      {mouthArt[mouth]}
      {!dark && blush && (
        <path d="M70 97 l-3 7 M76 98 l-3 7 M132 97 l-3 7 M138 96 l-3 7" stroke="#ff5a36" strokeWidth="3" strokeLinecap="round" />
      )}
    </g>
  );
}

/** A "Z" drawn as a path, so sprites never depend on installed fonts. */
export function Zed({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <path
      d={`M${x} ${y} h${size} l${-size} ${size} h${size}`}
      fill="none"
      stroke={IVORY}
      strokeWidth="3.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

export function Sparkle({ x, y, size = 1, fill = MINT }: { x: number; y: number; size?: number; fill?: string }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${size})`}
      d="M0 -14 L4 -4 L14 0 L4 4 L0 14 L-4 4 L-14 0 L-4 -4 Z"
      fill={fill}
    />
  );
}

function Face({ energy, emotion }: { energy: Energy; emotion: Emotion }) {
  return (
    <g>
      <Features energy={energy} {...EMOTION_FACE[emotion]} blush={emotion !== 'sleepy'} />
      {emotion === 'sleepy' && (
        <>
          <Zed x={168} y={34} size={12} />
          <Zed x={184} y={16} size={9} />
        </>
      )}
      {emotion === 'proud' && <Sparkle x={48} y={28} />}
    </g>
  );
}

export function Barbell({ y }: { y: number }) {
  return (
    <g>
      <rect x="14" y={y - 3.5} width="172" height="7" rx="3.5" fill="#c9c6e8" />
      {[14, 186].map((x) => (
        <g key={x}>
          <ellipse cx={x < 100 ? x - 7 : x + 7} cy={y} rx="11" ry="23" fill="#30233d" stroke="#987b95" strokeWidth="2" />
          <rect x={x - 10} y={y - 27} width="20" height="54" rx="10" fill="#35253c" stroke="#987b95" strokeWidth="2" />
          <path transform={`translate(${x} ${y})`} d="M-9 -8 Q-10 -27 0 -26 Q9 -26 9 -15Z" fill="#b28fa4" />
          <rect x={x < 100 ? x + 10 : x - 17} y={y - 10} width="7" height="20" rx="3" fill={MINT} />
        </g>
      ))}
    </g>
  );
}

export function Kettlebell() {
  return (
    <g>
      <path d="M82 158 Q82 132 102 132 Q122 132 122 158" fill="none" stroke="#8a7fae" strokeWidth="9" />
      <circle cx="102" cy="170" r="25" fill="#392b47" stroke="#987b95" strokeWidth="2" />
      <path d="M81 169 Q84 145 107 149 Q90 153 81 169" fill={IVORY} />
      <path d="M106 156 L94 173 H102 L98 186 L112 167 H103 Z" fill={MINT} />
    </g>
  );
}

export function Dumbbell({ x, y, turn = 0 }: { x: number; y: number; turn?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <rect x="-22" y="-3.5" width="44" height="7" rx="3.5" fill="#c9c6e8" />
      {[-23, 23].map((dx) => (
        <rect key={dx} x={dx - 7} y="-17" width="14" height="34" rx="5" fill="#392b47" stroke="#987b95" strokeWidth="2" />
      ))}
    </g>
  );
}

interface Pose {
  behind: ReactNode;
  front: ReactNode;
  lean?: number;
}

function pose(energy: Energy, prop: SparkProp): Pose {
  const loaded = energy === 'chill' || energy === 'excited' ? 'none' : prop;
  // Legs and arms for a braced, planted stance with equipment in hand.
  const holding = (): Pose => {
    const y = loaded === 'barbell' ? (energy === 'ignition' ? 34 : 146) : 140;
    const hands = loaded === 'barbell' ? [58, 146] : loaded === 'dumbbell' ? [40, 164] : [86, 118];
    return {
      behind: (
        <>
          <Limb d="M84 136 Q68 156 68 182" />
          <Limb d="M118 134 Q136 156 136 182" />
          <Foot x={62} y={186} />
          <Foot x={142} y={186} />
        </>
      ),
      front: (
        <>
          <Limb d={`M56 100 Q${hands[0]! - 24} ${(y + 100) / 2} ${hands[0]} ${y}`} />
          <Limb d={`M150 100 Q${hands[1]! + 24} ${(y + 100) / 2} ${hands[1]} ${y}`} />
          {loaded === 'barbell' && <Barbell y={y} />}
          {loaded === 'kettlebell' && <Kettlebell />}
          {loaded === 'dumbbell' && hands.map((x) => <Dumbbell key={x} x={x} y={y} />)}
          <Fist x={hands[0]!} y={y} />
          <Fist x={hands[1]!} y={y} />
        </>
      ),
    };
  };
  if (loaded !== 'none') return holding();

  switch (energy) {
    case 'chill':
      return {
        lean: -7,
        behind: (
          <path
            d="M28 128 A84 78 0 0 0 188 112"
            fill="none"
            stroke={MINT}
            strokeWidth="9"
            pathLength="100"
            strokeDasharray="11 3.8"
          />
        ),
        front: (
          <>
            <Foot x={82} y={172} turn={-72} />
            <Foot x={124} y={170} turn={72} />
            <Limb d="M54 96 Q36 138 66 142" />
            <path d="M84 118 Q88 104 100 106" fill="none" stroke={IVORY} strokeWidth="4" strokeLinecap="round" />
            <g transform="translate(74 134) rotate(32)">
              <rect x="-13" y="-20" width="26" height="40" rx="9" fill={MINT} stroke="#1f9e6e" strokeWidth="3" />
              <path d="M3 -12 L-6 1 H0 L-3 11 L7 -3 H1 Z" fill={INK} />
            </g>
            <Fist x={66} y={142} turn={20} />
            <Limb d="M150 102 Q164 132 134 136" />
            <Fist x={132} y={136} turn={-20} />
          </>
        ),
      };
    case 'excited':
      return {
        lean: -5,
        behind: (
          <>
            <Limb d="M50 96 Q24 104 24 66" />
            <Limb d="M152 100 Q184 116 180 130" />
            <Limb d="M90 140 Q70 150 74 162" />
            <Limb d="M112 140 Q132 148 130 164" />
            <Marks d="M76 190 L90 184 M102 195 V182 M128 190 L114 184" />
          </>
        ),
        front: (
          <>
            <Fist x={24} y={58} turn={-18} />
            <Fist x={179} y={134} turn={24} />
            <Foot x={72} y={167} turn={28} />
            <Foot x={132} y={168} turn={-16} />
            <Marks d="M52 36 L60 48 M72 26 L76 42 M180 56 L192 48" />
          </>
        ),
      };
    case 'determined':
      return {
        behind: (
          <>
            <Limb d="M84 136 Q70 156 72 178" />
            <Limb d="M118 134 Q134 156 132 178" />
          </>
        ),
        front: (
          <>
            <Foot x={66} y={183} />
            <Foot x={138} y={183} />
            <Limb d="M54 98 Q28 130 64 136" />
            <Limb d="M152 100 Q178 130 142 136" />
            <Fist x={70} y={136} turn={12} />
            <Fist x={136} y={136} turn={-12} />
            <path d="M170 46 Q182 64 170 68 Q158 64 170 46 Z" fill={MINT} stroke="#d9fff0" strokeWidth="2" />
            <Marks d="M44 38 L54 50 M66 28 L72 44" />
          </>
        ),
      };
    case 'ember':
      return {
        behind: (
          <>
            <Flames big={false} />
            <Limb d="M84 136 Q60 150 64 178" />
            <Limb d="M118 134 Q146 150 142 178" />
          </>
        ),
        front: (
          <>
            <Foot x={58} y={183} turn={-6} />
            <Foot x={148} y={183} turn={6} />
            <Limb d="M54 98 Q34 140 76 130" />
            <Limb d="M152 100 Q174 140 130 130" />
            <Fist x={78} y={130} turn={-12} />
            <Fist x={128} y={130} turn={12} />
            <Marks d="M22 50 L34 58 M30 34 L42 48 M184 124 L196 130" />
          </>
        ),
      };
    case 'ignition':
      return {
        behind: (
          <>
            <Flames big />
            <Limb d="M50 94 Q18 106 22 60" />
            <Limb d="M154 96 Q188 108 184 60" />
            <Limb d="M84 138 Q62 154 64 180" />
            <Limb d="M118 134 Q144 154 140 180" />
          </>
        ),
        front: (
          <>
            <Fist x={22} y={54} turn={-12} />
            <Fist x={184} y={54} turn={12} />
            <Foot x={58} y={185} />
            <Foot x={146} y={185} />
            <Marks d="M10 126 L26 120 M14 146 L28 136 M194 126 L178 120 M190 146 L176 136" />
          </>
        ),
      };
  }
}

/** Still pose shown whenever motion or a sprite atlas is unavailable. */
export function SparkPose({ energy, emotion, prop = 'none' }: SparkPoseProps) {
  const clip = useId();
  const { behind, front, lean = 0 } = pose(energy, prop);
  return (
    <svg viewBox={VIEW_BOX} width="100%" style={{ display: 'block', overflow: 'visible' }} focusable="false">
      <clipPath id={clip}>
        <path d={STAR} transform={about(0.9)} />
      </clipPath>
      {(energy === 'determined' || energy === 'ember' || energy === 'ignition') && (
        <ellipse cx="102" cy="192" rx="76" ry="6" fill="#513952" />
      )}
      {behind}
      <g transform={lean ? `rotate(${lean} 102 100)` : undefined}>
        <Body energy={energy} clip={clip} />
        <Face energy={energy} emotion={emotion} />
      </g>
      {front}
    </svg>
  );
}
