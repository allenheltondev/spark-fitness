/**
 * Parametric frame art for the sprite atlases, built from the same parts as the static poses.
 * Only `scripts/sprites/build.mjs` and tests import this; the app ships the rendered PNGs.
 */
import type { ReactNode } from 'react';
import type { Energy } from '../types';
import {
  Barbell,
  Body,
  DEEP,
  Dumbbell,
  Features,
  Fist,
  Flames,
  Foot,
  GLOW,
  INK,
  IVORY,
  Kettlebell,
  Limb,
  Marks,
  MINT,
  ORANGE,
  Sparkle,
  STAR,
  Zed,
  type FaceProps,
} from './SparkPose';

type Point = [number, number];
type Hand = [x: number, y: number, turn?: number];

interface Transform {
  dx?: number;
  dy?: number;
  sx?: number;
  sy?: number;
  lean?: number;
}

interface Figure {
  look: Energy;
  at?: Transform;
  face: Omit<FaceProps, 'energy'>;
  /** Left and right hands. `bend` is the elbow control point. */
  arms?: [{ hand: Hand; bend: Point }, { hand: Hand; bend: Point }];
  legs?: [{ foot: Hand; bend: Point }, { foot: Hand; bend: Point }];
  /** Flicker phase in turns; omit for no flames. */
  flames?: number;
  crackGlow?: number;
  /** Drawn on the body, moving with it. */
  worn?: ReactNode;
  /** Between the arms and the fists. */
  held?: ReactNode;
  /** Between the body and the limbs. */
  cover?: ReactNode;
}

const TAU = Math.PI * 2;
const wave = (turns: number) => Math.sin(turns * TAU);
const round = (value: number) => Math.round(value * 100) / 100;

const SHOULDERS: [Point, Point] = [
  [54, 98],
  [150, 100],
];
const HIPS: [Point, Point] = [
  [84, 136],
  [118, 134],
];

/** Where a point of the resting body ends up after squash (about the bottom tip), lean and offset. */
function place([x, y]: Point, { dx = 0, dy = 0, sx = 1, sy = 1, lean = 0 }: Transform): Point {
  const squashed: Point = [100 + (x - 100) * sx, 176 + (y - 176) * sy];
  const angle = (lean * Math.PI) / 180;
  const [rx, ry] = [squashed[0] - 102, squashed[1] - 100];
  return [
    round(102 + rx * Math.cos(angle) - ry * Math.sin(angle) + dx),
    round(100 + rx * Math.sin(angle) + ry * Math.cos(angle) + dy),
  ];
}

const bodyTransform = ({ dx = 0, dy = 0, sx = 1, sy = 1, lean = 0 }: Transform) =>
  `translate(${round(dx)} ${round(dy)}) rotate(${round(lean)} 102 100) translate(100 176) scale(${round(sx)} ${round(sy)}) translate(-100 -176)`;

const limb = (from: Point, bend: Point, to: Hand) => `M${from.join(' ')} Q${bend.join(' ')} ${to[0]} ${to[1]}`;

/** Every frame carries the same ground line, which is what keeps clips aligned with each other. */
function Ground({ width = 76 }: { width?: number }) {
  return <ellipse cx="100" cy="192" rx={width} ry="6" fill="#000" opacity="0.35" />;
}

/** Flames lick and stretch: a second, offset tongue keeps the loop from reading as a pure scale. */
function Fire({ phase, big }: { phase: number; big: boolean }) {
  const stretch = 1 + 0.09 * wave(phase);
  const skew = 5 * wave(phase + 0.3);
  return (
    <g transform={`translate(114 66) skewX(${round(skew)}) scale(${round(2 - stretch)} ${round(stretch)}) translate(-114 -66)`}>
      <Flames big={big} />
    </g>
  );
}

function Embers({ phase, count }: { phase: number; count: number }) {
  return (
    <g>
      {Array.from({ length: count }, (_, i) => {
        const rise = (phase + i / count) % 1;
        const x = 20 + ((i * 67) % 160) + 5 * wave(rise + i * 0.37);
        return <circle key={i} cx={round(x)} cy={round(70 - rise * 95)} r={round(4.2 * (1 - rise) + 1)} fill={i % 2 ? GLOW : ORANGE} />;
      })}
    </g>
  );
}

function Spark({ look, at = {}, face, arms, legs, flames, crackGlow, worn, held, cover }: Figure) {
  const hips = HIPS.map((hip) => place(hip, at));
  const shoulders = SHOULDERS.map((shoulder) => place(shoulder, at));
  return (
    <g>
      {flames !== undefined && (
        <g transform={bodyTransform(at)}>
          <Fire phase={flames} big={look === 'ignition'} />
        </g>
      )}
      {legs?.map((leg, i) => <Limb key={i} d={limb(hips[i]!, leg.bend, leg.foot)} />)}
      <g transform={bodyTransform(at)}>
        <Body energy={look} clip={`crack-${look}`} glow={crackGlow ?? 1} />
        <Features energy={look} {...face} />
        {worn}
      </g>
      {cover}
      {legs?.map(({ foot: [x, y, turn] }, i) => <Foot key={i} x={x} y={y} turn={turn ?? 0} />)}
      {arms?.map((arm, i) => <Limb key={i} d={limb(shoulders[i]!, arm.bend, arm.hand)} />)}
      {held}
      {arms?.map(({ hand: [x, y, turn] }, i) => <Fist key={i} x={x} y={y} turn={turn ?? 0} />)}
    </g>
  );
}

const planted = (left: Point = [66, 183], right: Point = [138, 183]): NonNullable<Figure['legs']> => [
  { foot: left, bend: [left[0] + 4, 154] },
  { foot: right, bend: [right[0] - 4, 154] },
];

/** Sitting with soles towards the viewer. */
const SEATED: NonNullable<Figure['legs']> = [
  { foot: [82, 176, -72], bend: [84, 160] },
  { foot: [124, 175, 72], bend: [122, 160] },
];

function Bottle({ x, y, turn }: { x: number; y: number; turn: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <path d="M0 -20 V-27 Q0 -30 -6 -30" fill="none" stroke={IVORY} strokeWidth="4.5" strokeLinecap="round" />
      <rect x="-13" y="-20" width="26" height="40" rx="9" fill={MINT} stroke="#1f9e6e" strokeWidth="3" />
      <path d="M3 -12 L-6 1 H0 L-3 11 L7 -3 H1 Z" fill={INK} />
    </g>
  );
}

function Drop({ x, y, size = 1 }: { x: number; y: number; size?: number }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${size})`}
      d="M0 -12 Q12 6 0 10 Q-12 6 0 -12 Z"
      fill={MINT}
      stroke="#d9fff0"
      strokeWidth="2"
    />
  );
}

function TimerRing({ phase }: { phase: number }) {
  return (
    <path
      d="M26 130 A84 74 0 0 0 190 116"
      fill="none"
      stroke={MINT}
      strokeWidth="9"
      pathLength="100"
      strokeDasharray="11 3.8"
      strokeDashoffset={round(-14.8 * phase)}
    />
  );
}

/** Sitting on the rest timer, sipping: sip, lower, "ahh", blink. */
function idle(i: number): ReactNode {
  const sipping = i < 6;
  const lower = [0, 0, 0, 0, 0, 0, 0.6, 1, 1, 1, 0.8, 0.3][i]!;
  const gulp = sipping && i % 2 === 1;
  const hand: Hand = [76 - 16 * lower, 142 + 8 * lower, 20 - 14 * lower];
  return (
    <>
      <Ground />
      <TimerRing phase={i / 12} />
      <Spark
        look="chill"
        at={{ lean: -7 + (gulp ? 1 : 0), sy: gulp ? 0.985 : 1 + (i === 8 ? 0.02 : 0), dy: -1 }}
        face={{
          eyes: i === 9 ? 'sleepy' : 'happy',
          mouth: sipping ? 'sip' : i < 9 ? 'grin' : 'smile',
        }}
        legs={SEATED}
        arms={[
          { hand, bend: [36, 138] },
          { hand: [134, 136, -20], bend: [166, 132] },
        ]}
        held={<Bottle x={84 - 18 * lower} y={133 + 11 * lower} turn={32 - 40 * lower} />}
      />
      {(i === 7 || i === 8) && <Marks d="M40 92 L28 88 M42 108 L30 110" />}
      <Marks d={i % 4 < 2 ? 'M44 38 L54 50 M66 28 L72 44' : 'M42 40 L52 51 M67 26 L72 41'} />
    </>
  );
}

/** A full bounce: crouch, leap, hang, land. */
function excited(i: number): ReactNode {
  const dy = [8, -4, -17, -23, -17, -4, 5, 9][i]!;
  const sy = [0.91, 1.08, 1.04, 1, 1.02, 1.06, 0.93, 0.89][i]!;
  const lift = [0, 3, 15, 22, 15, 3, 0, 0][i]!;
  const pump = [8, 0, -10, -14, -10, -2, 8, 12][i]!;
  const airborne = lift > 5;
  return (
    <>
      <Ground width={76 - lift} />
      <Spark
        look="excited"
        at={{ dy, sy, sx: 1 + (1 - sy) * 0.4, lean: -5 }}
        face={{ eyes: 'happy', mouth: i === 0 || i === 7 ? 'cheer' : 'grin' }}
        legs={[
          { foot: [72 - lift / 4, 183 - lift, airborne ? 28 : 0], bend: [66, 158 - lift / 2] },
          { foot: [132 + lift / 4, 183 - lift, airborne ? -16 : 0], bend: [138, 160 - lift / 2] },
        ]}
        arms={[
          { hand: [24, 62 + pump + dy, -18], bend: [20, 102 + dy] },
          { hand: [178, 128 - pump + dy, 24], bend: [184, 108 + dy] },
        ]}
      />
      {(i === 6 || i === 7 || i === 0) && <Marks d="M38 188 L24 182 M162 188 L176 182 M44 174 L34 166" />}
      {airborne && <Marks d="M50 34 L60 46 M70 22 L75 38 M180 50 L192 42" />}
    </>
  );
}

/** Golden grit: a tremble while bracing, sweat running off. */
function determined(i: number): ReactNode {
  const strain = [0, 2, 5, 7, 7, 5, 3, 1][i]!;
  const tremble = i >= 2 && i <= 5 ? (i % 2 ? 1.6 : -1.6) : 0;
  return (
    <>
      <Ground />
      <Spark
        look="determined"
        at={{ dx: tremble, dy: strain, sx: 1 + strain / 160, sy: 1 - strain / 110 }}
        face={{ eyes: 'fierce', mouth: 'grit' }}
        legs={planted()}
        arms={[
          { hand: [70 - strain / 2 + tremble, 136 + strain, 12], bend: [28 - strain / 2, 126 + strain] },
          { hand: [136 + strain / 2 + tremble, 136 + strain, -12], bend: [176 + strain / 2, 126 + strain] },
        ]}
      />
      <Drop x={172} y={52 + ((i * 7) % 56)} size={i === 7 ? 0.6 : 1} />
      {i >= 2 && i <= 6 && <Marks d="M44 38 L54 50 M66 26 L72 42" />}
      {(i === 3 || i === 4) && <Marks d="M20 148 L32 144 M190 146 L178 142" />}
    </>
  );
}

function ember(i: number): ReactNode {
  const t = i / 8;
  const breathe = 0.025 * wave(t);
  return (
    <>
      <Ground />
      <Embers phase={t} count={6} />
      <Spark
        look="ember"
        at={{ sy: 1 + breathe, sx: 1 - breathe / 2 }}
        flames={t * 2}
        face={{ eyes: 'fierce', mouth: 'grit' }}
        legs={[
          { foot: [58, 183, -6], bend: [62, 152] },
          { foot: [148, 183, 6], bend: [144, 152] },
        ]}
        arms={[
          { hand: [78 - 30 * breathe, 130 - 80 * breathe, -12], bend: [34, 140] },
          { hand: [128 + 30 * breathe, 130 - 80 * breathe, 12], bend: [174, 140] },
        ]}
      />
      <Marks d={i % 4 < 2 ? 'M20 60 L32 68 M18 128 L8 134' : 'M18 46 L31 56 M186 124 L196 130'} />
    </>
  );
}

function ignition(i: number): ReactNode {
  const t = i / 8;
  const shake = [0, 2.4, -2, 1.4, -2.4, 2, -1.4, 0.8][i]!;
  const heave = 3 * wave(t * 2);
  return (
    <>
      <Ground />
      <Embers phase={t} count={8} />
      <Spark
        look="ignition"
        at={{ dx: shake, dy: -heave, sy: 1 + heave / 130 }}
        flames={t * 2}
        crackGlow={1 + 0.5 * Math.max(0, wave(t))}
        face={{ eyes: 'fierce', mouth: 'grit' }}
        legs={[
          { foot: [58, 185], bend: [62, 154] },
          { foot: [146, 185], bend: [144, 154] },
        ]}
        arms={[
          { hand: [22 + shake, 56 - heave * 2, -12], bend: [18, 106] },
          { hand: [182 + shake, 56 - heave * 2, 12], bend: [188, 108] },
        ]}
      />
      <Marks
        d={
          i % 2
            ? 'M10 126 L26 120 M14 146 L28 136 M192 126 L178 120 M188 146 L176 136'
            : 'M12 134 L28 132 M20 154 L32 146 M190 134 L176 132 M182 154 L170 146'
        }
      />
    </>
  );
}

/** One deadlift rep: floor, pull, lockout, lower. */
function liftBarbell(i: number): ReactNode {
  const height = [0, 0, 0.25, 0.65, 1, 1, 1, 0.65, 0.3, 0][i]!;
  const y = 166 - 28 * height;
  const crouch = 13 * (1 - height);
  const shake = i === 2 || i === 4 ? 1.2 : i === 3 || i === 5 ? -1.2 : 0;
  return (
    <>
      <Ground width={92} />
      <Spark
        look="determined"
        at={{ dx: shake, dy: crouch, sy: 1 - crouch / 130 }}
        face={{ eyes: i === 2 || i === 3 ? 'squeeze' : 'fierce', mouth: 'grit' }}
        legs={planted()}
        arms={[
          { hand: [58, y], bend: [34, (y + 100) / 2] },
          { hand: [146, y], bend: [172, (y + 100) / 2] },
        ]}
        held={<Barbell y={y} />}
      />
      {height === 1 && <Marks d="M44 36 L54 50 M66 24 L72 42 M180 40 L190 30" />}
      {i >= 4 && <Drop x={176} y={50 + (i - 4) * 9} size={0.85} />}
    </>
  );
}

/** Alternating curls. */
function liftDumbbell(i: number): ReactNode {
  const left = Math.max(0, wave(i / 10));
  const right = Math.max(0, -wave(i / 10));
  const effort = Math.max(left, right);
  const l: Point = [round(40 - 4 * left), round(150 - 50 * left)];
  const r: Point = [round(164 + 4 * right), round(150 - 50 * right)];
  return (
    <>
      <Ground />
      <Spark
        look="determined"
        at={{ lean: 4 * right - 4 * left, sy: 1 - effort * 0.025 }}
        face={{ eyes: 'fierce', mouth: effort > 0.9 ? 'gasp' : 'grit' }}
        legs={planted()}
        arms={[
          { hand: l, bend: [24, 136] },
          { hand: r, bend: [182, 136] },
        ]}
        held={
          <>
            <Dumbbell x={l[0]} y={l[1]} turn={round(-18 * left)} />
            <Dumbbell x={r[0]} y={r[1]} turn={round(18 * right)} />
          </>
        }
      />
      {effort > 0.9 && <Marks d="M44 38 L54 50 M66 28 L72 44" />}
      <Drop x={174} y={46 + ((i * 6) % 48)} size={0.8} />
    </>
  );
}

/** Goblet squat with the kettlebell. */
function liftKettlebell(i: number): ReactNode {
  const down = [0, 0.3, 0.75, 1, 1, 0.75, 0.35, 0][i]!;
  const offset = -11 + 11 * down;
  const y = 143 + offset;
  return (
    <>
      <Ground />
      <Spark
        look="determined"
        at={{ dy: 5 * down, sx: 1 + down / 30, sy: 1 - down / 20 }}
        face={{ eyes: i === 5 ? 'squeeze' : 'fierce', mouth: 'grit' }}
        legs={[
          { foot: [62, 184], bend: [68 - 26 * down, 156] },
          { foot: [142, 184], bend: [136 + 26 * down, 156] },
        ]}
        arms={[
          { hand: [86, y], bend: [34, 134 + 10 * down] },
          { hand: [118, y], bend: [172, 134 + 10 * down] },
        ]}
        held={
          <g transform={`translate(0 ${offset})`}>
            <Kettlebell />
          </g>
        }
      />
      {down === 0 && <Marks d="M44 36 L54 50 M66 24 L72 42" />}
      {i >= 3 && <Drop x={174} y={52 + (i - 3) * 8} size={0.8} />}
    </>
  );
}

/** Raise the bottle, gulp, lower, "ahh". */
function waterBreak(i: number): ReactNode {
  const up = [0, 0, 0.45, 0.85, 1, 1, 1, 1, 0.6, 0.15, 0, 0][i]!;
  const drinking = up === 1;
  const gulp = drinking && i % 2 === 1;
  const refreshed = i >= 10;
  const bottle: Point = [round(160 - 42 * up), round(142 - 20 * up)];
  const hand: Hand = [bottle[0] + 4, bottle[1] + 7, -30 * up];
  return (
    <>
      <Ground />
      <Spark
        look="chill"
        at={{
          lean: round(5 * up + (refreshed ? -3 : 0)),
          sy: gulp ? 0.975 : refreshed && i === 10 ? 1.04 : 1,
        }}
        face={{
          eyes: up > 0.5 || refreshed ? 'happy' : 'open',
          mouth: drinking ? 'sip' : refreshed ? 'cheer' : up > 0 ? 'o' : 'smile',
        }}
        legs={planted([72, 183], [132, 183])}
        arms={[
          refreshed
            ? { hand: [46, 112, -16], bend: [20, 130] }
            : { hand: [50, 144, 16], bend: [26, 124] },
          { hand, bend: [178, 140 - 6 * up] },
        ]}
        held={<Bottle x={bottle[0]} y={bottle[1]} turn={round(-52 * up)} />}
      />
      {drinking && <Drop x={176} y={64 + (i - 4) * 10} size={0.65} />}
      {gulp && <Marks d="M64 116 L52 120 M66 126 L58 134" />}
      {refreshed && (
        <>
          <Marks d="M44 38 L54 50 M66 28 L72 44" />
          <Sparkle x={i === 10 ? 34 : 38} y={i === 10 ? 74 : 70} size={i === 10 ? 0.7 : 0.9} />
        </>
      )}
    </>
  );
}

const CONFETTI = [MINT, GLOW, ORANGE, '#ff6b5e', IVORY];

function Confetti({ phase }: { phase: number }) {
  return (
    <g>
      {Array.from({ length: 16 }, (_, i) => {
        const fall = (phase + ((i * 7) % 16) / 16) % 1;
        const x = 10 + ((i * 53) % 180) + 5 * wave(fall + i / 5);
        return (
          <rect
            key={i}
            x="-4"
            y="-2.5"
            width="8"
            height="5"
            rx="1.5"
            fill={CONFETTI[i % CONFETTI.length]}
            transform={`translate(${round(x)} ${round(-32 + fall * 214)}) rotate(${round(fall * 360 + i * 40)})`}
          />
        );
      })}
    </g>
  );
}

function celebration(i: number): ReactNode {
  const dy = [6, -8, -20, -24, -18, -4, 7, -6, -17, -21, -12, 2][i]!;
  const lift = Math.max(0, -dy);
  const squash = dy > 3 ? 0.91 : dy < -15 ? 1.03 : 1;
  const sway = 6 * wave(i / 12);
  return (
    <>
      <Ground width={76 - lift} />
      <Spark
        look="excited"
        at={{ dy, sy: squash, sx: 1 + (1 - squash) * 0.3, lean: sway * 0.8 }}
        face={{ eyes: i >= 6 && i < 9 ? 'wink' : 'happy', mouth: i % 6 < 3 ? 'grin' : 'cheer' }}
        legs={[
          { foot: [70 - lift / 3, 183 - lift, lift ? 24 : 0], bend: [66, 160 - lift / 2] },
          { foot: [134 + lift / 3, 183 - lift, lift ? -24 : 0], bend: [138, 160 - lift / 2] },
        ]}
        arms={[
          { hand: [24 + sway, 52 + dy * 0.8, -20], bend: [16, 108 + dy] },
          { hand: [180 + sway, 52 + dy * 0.8, 20], bend: [190, 108 + dy] },
        ]}
      />
      <Confetti phase={i / 12} />
      <Sparkle x={36} y={8} size={i % 4 < 2 ? 1 : 0.55} fill={GLOW} />
      <Sparkle x={182} y={96} size={i % 4 < 2 ? 0.5 : 0.85} />
    </>
  );
}

/** Armor plates: start on the body, then fly out and fall. */
const SHARDS: { d: string; at: Point; to: Point; spin: number }[] = [
  { d: 'M-16 -10 L12 -14 L16 6 L-8 14 Z', at: [66, 82], to: [-44, -16], spin: -170 },
  { d: 'M-12 -14 L16 -6 L6 14 L-14 6 Z', at: [132, 62], to: [38, -58], spin: 200 },
  { d: 'M-10 -12 L14 -10 L2 16 Z', at: [100, 52], to: [-20, -68], spin: -240 },
  { d: 'M-14 -8 L14 -12 L10 12 L-10 10 Z', at: [148, 94], to: [34, 6], spin: 150 },
  { d: 'M-12 -10 L12 -6 L0 16 Z', at: [78, 118], to: [-48, 22], spin: -120 },
  { d: 'M-10 -14 L12 -2 L-4 14 L-14 4 Z', at: [124, 122], to: [44, 30], spin: 190 },
  { d: 'M-12 -8 L10 -12 L8 12 Z', at: [100, 148], to: [8, 24], spin: 90 },
];

function Shards({ flight }: { flight: number }) {
  return (
    <g opacity={flight > 0.75 ? round(1 - (flight - 0.75) * 3) : 1}>
      {SHARDS.map(({ d, at: [x, y], to: [vx, vy], spin }, i) => {
        const px = Math.min(184, Math.max(16, x + vx * Math.min(1, flight * 1.5)));
        const py = Math.min(174, y + vy * Math.min(1, flight * 1.8) + 110 * flight * flight);
        return (
          <g key={i} transform={`translate(${round(px)} ${round(py)}) rotate(${round(spin * flight)})`}>
            <path d={d} fill="#33202f" stroke={DEEP} strokeWidth="3.5" strokeLinejoin="round" />
            <path d="M-7 -3 L-2 2 L1 -3 L7 3" fill="none" stroke={GLOW} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        );
      })}
    </g>
  );
}

/** "Ah... ah... CHOO": the armor comes off and a shiny Spark is underneath. */
function recordSneeze(i: number): ReactNode {
  const armored = i < 7;
  const lean = [0, -3, -2, -6, -8, -11, -15, 14, 10, 4, -2, 0, 0, 0, -3, -3][i]!;
  const sy = [1, 1, 1.01, 1.05, 1.03, 1.09, 1.13, 0.84, 0.92, 1.06, 0.98, 1, 1, 1, 1.02, 1][i]!;
  const eyes = (['open', 'wide', 'wide', 'squeeze', 'wide', 'squeeze', 'squeeze', 'squeeze', 'squeeze', 'wide', 'wide', 'open', 'open', 'happy', 'happy', 'wink'] as const)[i]!;
  const mouth = (['smile', 'flat', 'o', 'o', 'gasp', 'o', 'gasp', 'cheer', 'o', 'o', 'flat', 'smile', 'flat', 'grin', 'grin', 'grin'] as const)[i]!;
  const flung = i === 7 || i === 8;
  return (
    <>
      <Ground />
      <Spark
        look={armored ? 'ignition' : 'excited'}
        at={{ lean, sy, sx: 2 - sy }}
        crackGlow={1 + i / 8}
        face={{ eyes, mouth, blush: i > 9 || !armored }}
        legs={planted()}
        arms={
          flung
            ? [
                { hand: [20, 108, -40], bend: [30, 80] },
                { hand: [184, 108, 40], bend: [176, 80] },
              ]
            : i >= 13
              ? [
                  { hand: [44, 134, 20], bend: [24, 120] },
                  { hand: [166, 70, 30], bend: [190, 104] },
                ]
              : [
                  { hand: [76, 138, 8], bend: [32, 126] },
                  { hand: [i >= 1 && i <= 6 ? 118 : 130, i >= 1 && i <= 6 ? 128 : 138, -8], bend: [172, 126] },
                ]
        }
      />
      {(i === 2 || i === 3) && <Marks d="M66 108 L54 106 M68 118 L58 124" />}
      {(i === 5 || i === 6) && <Marks d="M178 44 L190 32 M184 62 L196 58 M168 30 L172 16" />}
      {i === 7 && (
        <Marks d="M58 150 L30 164 M54 128 L20 132 M146 150 L174 166 M150 128 L188 130 M100 20 L100 -8 M62 40 L40 14 M142 30 L164 4" />
      )}
      {i >= 7 && i <= 13 && <Shards flight={(i - 6) / 7} />}
      {i === 8 && <Embers phase={0.3} count={10} />}
      {i >= 11 && (
        <>
          <Sparkle x={34} y={34} size={i % 2 ? 1.2 : 0.8} fill={GLOW} />
          <Sparkle x={178} y={22} size={i % 2 ? 0.7 : 1.1} />
          <Sparkle x={24} y={104} size={i % 2 ? 0.8 : 0.5} fill={IVORY} />
        </>
      )}
      {i === 9 || i === 10 ? <Drop x={176} y={48} size={0.8} /> : null}
    </>
  );
}

interface Scene {
  i: number;
  /** Set while a tap has woken Spark. */
  glance?: boolean;
}

const sleeper = ({ i, glance }: Scene) => ({
  breathe: glance ? 0 : 0.03 * wave(i / 8),
  face: {
    eyes: glance ? ('side' as const) : ('sleepy' as const),
    mouth: glance ? ('flat' as const) : i % 8 < 4 ? ('o' as const) : ('smile' as const),
  },
});

function Snores({ i, x, y }: { i: number; x: number; y: number }) {
  return (
    <>
      {[0, 1, 2].map((n) => {
        const rise = (i / 8 + n / 3) % 1;
        return <Zed key={n} x={round(x + rise * 18 + 3 * wave(rise))} y={round(y - rise * 50)} size={round(6 + rise * 9)} />;
      })}
    </>
  );
}

function hammock(scene: Scene): ReactNode {
  const { i, glance } = scene;
  const { breathe, face } = sleeper(scene);
  const swing = glance ? 0 : round(4 * wave(i / 8));
  const at = { dx: swing, dy: -12, sy: 0.84 + breathe, sx: 1.02, lean: -9 };
  return (
    <>
      <Ground width={92} />
      {[10, 190].map((x) => (
        <g key={x} strokeLinecap="round">
          <path d={`M${x} 190 V72`} stroke="#453a5e" strokeWidth="9" />
          <circle cx={x} cy="70" r="6" fill={MINT} />
        </g>
      ))}
      <path d={`M10 76 L${22 + swing} 108 M190 76 L${178 + swing} 108`} stroke={IVORY} strokeWidth="3" strokeLinecap="round" />
      <path d={`M${22 + swing} 108 Q${100 + swing} 138 ${178 + swing} 108 Q${100 + swing} 210 ${22 + swing} 108 Z`} fill="#1f9e6e" />
      <Spark
        look="chill"
        at={at}
        face={face}
        cover={
          <g transform={`translate(${swing} 0)`}>
            <path d="M22 108 C50 148 150 148 178 108 C156 184 44 184 22 108 Z" fill={MINT} stroke="#1f9e6e" strokeWidth="4" strokeLinejoin="round" />
            <path d="M56 142 Q60 155 70 162 M100 148 V167 M144 142 Q140 155 130 162" fill="none" stroke="#1f9e6e" strokeWidth="4" strokeLinecap="round" />
          </g>
        }
        legs={[
          { foot: [146 + swing, 132, 40], bend: [120 + swing, 120] },
          { foot: [164 + swing, 144, 62], bend: [136 + swing, 150] },
        ]}
        arms={[
          { hand: [34 + swing, 100, -30], bend: [28 + swing, 122] },
          { hand: [96 + swing, 134, 70], bend: [160 + swing, 118] },
        ]}
      />
      {!glance && <Snores i={i} x={156} y={58} />}
      {glance && <Marks d="M34 52 L44 62 M56 40 L60 54" />}
    </>
  );
}

function Nightcap() {
  return (
    <g strokeLinejoin="round">
      <path d="M120 33 C134 6 166 -6 184 10 C192 20 192 34 190 44 C182 26 168 26 160 50 C148 38 134 32 120 33 Z" fill={MINT} stroke="#1f9e6e" strokeWidth="3.5" />
      <circle cx="190" cy="48" r="8" fill={IVORY} />
    </g>
  );
}

function nap(scene: Scene): ReactNode {
  const { i, glance } = scene;
  const { breathe, face } = sleeper(scene);
  return (
    <>
      <Ground width={94} />
      <ellipse cx="38" cy="150" rx="34" ry="20" fill={IVORY} stroke="#8a7fae" strokeWidth="3.5" transform="rotate(12 38 150)" />
      <Spark
        look="chill"
        at={{ dy: -4, lean: -15, sy: 0.86 + breathe, sx: 1.02 - breathe / 2 }}
        face={face}
        worn={<Nightcap />}
        cover={
          <g>
            <path
              d={`M44 ${162 - breathe * 90} Q84 ${136 - breathe * 180} 128 ${133 - breathe * 180} Q172 ${136 - breathe * 90} 180 186 Q112 196 40 186 Z`}
              fill="#453a5e"
              stroke="#8a7fae"
              strokeWidth="3.5"
              strokeLinejoin="round"
            />
            <path d="M72 164 l4 8 9 4 -9 3 -4 9 -4 -9 -9 -3 9 -4 Z M132 154 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3 Z" fill={MINT} />
          </g>
        }
        arms={[
          { hand: [66, 152 - breathe * 90, 30], bend: [28, 130] },
          { hand: [138, 142 - breathe * 120, -20], bend: [176, 118] },
        ]}
      />
      <Foot x={180} y={180} turn={64} />
      {!glance && <Snores i={i} x={20} y={58} />}
      {glance && <Marks d="M30 58 L42 66 M50 40 L56 54" />}
    </>
  );
}

/** Sleep, one unimpressed look, back to sleep. Starts and ends on the sleeping pose. */
const sideEye = (scene: (s: Scene) => ReactNode) => (i: number) =>
  scene({ i: i === 7 ? 0 : i === 6 ? 7 : 0, glance: i >= 1 && i <= 5 });

function Mug({ x, y, turn }: { x: number; y: number; turn: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <path d="M14 -8 Q28 -8 26 3 Q24 12 13 11" fill="none" stroke={IVORY} strokeWidth="5" />
      <rect x="-16" y="-16" width="32" height="32" rx="8" fill={IVORY} stroke="#8a7fae" strokeWidth="3" />
      <path d="M3 -9 L-6 2 H0 L-3 10 L7 -1 H1 Z" fill={ORANGE} />
    </g>
  );
}

function coffee(i: number): ReactNode {
  const up = [0, 0, 0, 0.5, 1, 1, 1, 0.5, 0, 0, 0, 0][i]!;
  const content = i >= 8 && i <= 10;
  const mug: Point = [round(100 - 2 * up), round(140 - 18 * up)];
  return (
    <>
      <Ground />
      <Spark
        look="chill"
        at={{ dy: -1, sy: content ? 1.02 : 1, lean: round(-3 * up) }}
        face={{ eyes: up === 1 || content ? 'happy' : i === 2 ? 'sleepy' : 'open', mouth: up === 1 ? 'sip' : content ? 'grin' : 'smile' }}
        legs={SEATED}
        arms={[
          { hand: [mug[0] - 21, mug[1] + 6, 24], bend: [28, 140] },
          { hand: [mug[0] + 28, mug[1] + 2, -24], bend: [176, 138] },
        ]}
        held={<Mug x={mug[0]} y={mug[1]} turn={round(-14 * up)} />}
      />
      {up === 0 &&
        [-14, 70].map((x, n) => {
          const rise = (i / 12 + n / 2) % 1;
          return (
            <path
              key={x}
              transform={`translate(${n ? 108 : 92} ${round(120 - rise * 6)})`}
              d={n ? 'M0 0 q8 -6 1 -12' : 'M0 0 q-8 -6 -1 -12'}
              fill="none"
              stroke={IVORY}
              strokeWidth="3"
              strokeLinecap="round"
              opacity={round(1 - rise * 0.6)}
            />
          );
        })}
      {content && <Sparkle x={38} y={60} size={0.7} />}
    </>
  );
}

/** Rare: a hiccup pops a tiny spark out. */
function rareHiccup(i: number): ReactNode {
  const jolt = [0, 0, -10, -4, 0, 0, 0, 0][i]!;
  const after = i >= 2;
  return (
    <>
      <Ground />
      <Spark
        look="chill"
        at={{ dy: jolt, sy: i === 1 ? 0.94 : i === 2 ? 1.08 : 1 }}
        face={{
          eyes: i === 2 || i === 3 ? 'wide' : i >= 6 ? 'happy' : 'open',
          mouth: i === 2 || i === 3 ? 'o' : i >= 6 ? 'grin' : i === 1 ? 'flat' : 'smile',
        }}
        legs={planted([72, 183], [132, 183])}
        arms={[
          { hand: [52, 144 + jolt, 16], bend: [26, 126] },
          { hand: i >= 3 && i <= 5 ? [118, 118, -30] : [152, 144 + jolt, -16], bend: [178, 126] },
        ]}
      />
      {after && i < 7 && (
        <>
          <Sparkle x={70 - (i - 2) * 10} y={82 - (i - 2) * 18} size={1.1 - (i - 2) * 0.12} fill={GLOW} />
          {i < 4 && <Marks d="M60 112 L46 114 M64 122 L54 132" />}
        </>
      )}
    </>
  );
}

/** Rare: a wink and a finger-gun-free double pump. */
function rareWink(i: number): ReactNode {
  const pump = [0, -6, -12, -12, -12, -12, -6, 0][i]!;
  return (
    <>
      <Ground />
      <Spark
        look="excited"
        at={{ lean: pump / 1.5, sy: 1 - pump / 300 }}
        face={{ eyes: i >= 2 && i <= 5 ? 'wink' : 'happy', mouth: i >= 2 && i <= 5 ? 'cheer' : 'grin' }}
        legs={planted([70, 183], [134, 183])}
        arms={[
          { hand: [50, 140, 16], bend: [24, 124] },
          { hand: [164 - pump / 3, 120 + pump * 5, 20], bend: [190, 120] },
        ]}
      />
      {i >= 2 && i <= 5 && <Sparkle x={150} y={46} size={i % 2 ? 1 : 0.7} fill={IVORY} />}
      {i >= 3 && i <= 5 && <Marks d="M46 38 L56 50 M68 26 L74 42" />}
    </>
  );
}

/** Rare: a proud double-bicep flex. */
function rareFlex(i: number): ReactNode {
  const flex = [0, 0.5, 1, 1.08, 1, 1.08, 1, 0.4][i]!;
  return (
    <>
      <Ground />
      <Spark
        look="determined"
        at={{ sx: 1 + flex / 30, sy: 1 - flex / 50 }}
        face={{ eyes: flex >= 1 ? 'proud' : 'fierce', mouth: flex >= 1 ? 'cheer' : 'grit' }}
        legs={planted()}
        arms={[
          { hand: [70 - 46 * flex, 136 - 76 * flex, 12 - 30 * flex], bend: [28 - 22 * flex, 126 - 2 * flex] },
          { hand: [136 + 44 * flex, 136 - 76 * flex, -12 + 30 * flex], bend: [176 + 14 * flex, 126 - 2 * flex] },
        ]}
      />
      {flex >= 1 && (
        <>
          <Sparkle x={46} y={24} size={i % 2 ? 1 : 0.7} />
          <Marks d="M182 30 L192 20 M188 46 L198 42" />
        </>
      )}
    </>
  );
}

const ART: Record<string, (frame: number) => ReactNode> = {
  idle,
  excited,
  determined,
  ember,
  ignition,
  'lift-barbell': liftBarbell,
  'lift-dumbbell': liftDumbbell,
  'lift-kettlebell': liftKettlebell,
  'water-break': waterBreak,
  celebration,
  'record-sneeze': recordSneeze,
  'rest-hammock': (i) => hammock({ i }),
  'rest-coffee': coffee,
  'rest-nap': (i) => nap({ i }),
  'rest-hammock-side-eye': sideEye(hammock),
  'rest-nap-side-eye': sideEye(nap),
  'rare-hiccup': rareHiccup,
  'rare-wink': rareWink,
  'rare-flex': rareFlex,
};

export const ART_IDS = Object.keys(ART);

/** One frame of a clip, in the shared canvas coordinates. */
export function Frame({ clipId, frame }: { clipId: string; frame: number }) {
  const draw = ART[clipId];
  if (!draw) throw new Error(`No frame art for clip "${clipId}"`);
  return (
    <>
      <clipPath id="crack-ignition">
        <path d={STAR} transform="translate(102 90) scale(0.9) translate(-102 -90)" />
      </clipPath>
      {draw(frame)}
    </>
  );
}
