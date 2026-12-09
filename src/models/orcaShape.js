// 虎鲸的额头、钝吻与背部共用连续截面。
import { ellipsoid, curvedFin, sphere, smin, smax } from '../geometry/sdf.js';
import { loft } from './shapes.js';
import { smoothstep } from '../math.js';

const body = loft([
  [-1.044,0,.082,0,1.0], [-.956,0,.104,.064,1.18], [-.80,0,.153,.094,1.23],
  [-.61,0,.193,.15,1.05], [-.39,0,.218,.222,.965], [-.12,0,.226,.280,.91],
  [.165,0,.219,.291,.89], [.405,0,.206,.271,.88], [.63,0,.186,.232,.868],
  [.785,0,.163,.186,.83], [.90,0,.133,.139,.845], [.98,0,.122,.078,.785],
  [1.006,0,.123,0,.71],
]);
export const YC = body.center, W = body.width, HT = body.height, HB = body.height;
export const orcaTrunk = (x,y,z) => body.field(x,z,y);
export const CORNER_X = .66;
export const mouthY = x => .108 + .011 * smoothstep(.99,CORNER_X,x);
// 圆形嘴角保留足够的采样宽度，避免狭缝尖端只剩零散的三角面。
export const GAP = x => .012 + .008 * smoothstep(.703,.766,x);
const cavity = ellipsoid([.819,.114,0],[.132,.033,.093]);
export function mouthCut(x,y,z) {
  return Math.min(Math.hypot(Math.min(0,x-.702),y-mouthY(x))-GAP(x),cavity(x,y,z));
}

// 背鳍后缘略凹，前缘带弧度；宽胸鳍由根部逐渐展开为圆头桨形。
const dorsal = loft([
  [.32,-.025,0,.23,.38], [.45,-.034,0,.178,.48], [.535,-.05,0,.139,.56],
  [.666,-.081,0,.102,.59], [.782,-.121,0,.075,.63], [.875,-.168,0,.047,.68],
  [.919,-.201,0,.024,.62], [.928,-.209,0,0,.62],
]);
const pec = loft([
  [.12,.45,.14,.077,.42], [.229,.428,.101,.122,.34], [.352,.367,.065,.127,.27],
  [.458,.295,.045,.115,.25], [.537,.243,.038,.076,.29], [.581,.204,.034,0,.33],
]);
export const FLUKE_Y = .084;
const fluke = loft([
  [0,-.978,.084,.1,.40], [.096,-1.006,.079,.119,.31], [.202,-1.061,.07,.11,.27],
  [.328,-1.142,.053,.076,.235], [.403,-1.233,.044,0,.28],
]);
const notch = sphere([-1.105,FLUKE_Y,0],.056);
const blow = ellipsoid([.5,YC(.5)+HT(.5)+.005,0],[.014,.012,.03]);
export function orcaSDF(x,y,z) {
  const side = Math.abs(z);
  let d = smax(orcaTrunk(x,y,z),-blow(x,y,z),.008);
  d = smax(d,-mouthCut(x,y,z),.005);
  d = smin(d,dorsal.field(y,x,z),.068);
  d = smin(d,pec.field(side,x,y),.048);
  d = smin(d,smax(fluke.field(side,x,y),-notch(x,y,z),.014),.04);
  return smax(d,-y,.028);
}
export function orcaLabel(x,y,z) {
  if (x < CORNER_X - .01) return 0;
  return y > mouthY(x) ? 1 : 2;
}
const core = loft([
  [-.67,0,.152,0,.65], [-.41,0,.145,.13,.65], [.025,0,.138,.193,.62],
  [.37,0,.137,.166,.6], [.637,0,.132,0,.56],
]);
export function orcaCoreSDF(x,y,z) {
  return Math.max(core.field(x,z,y),orcaSDF(x,y,z)+.035);
}


// 小鱼模板（喂食道具）：身体 + 叉形尾鳍 + 小背鳍
const fishBody = ellipsoid([0.0, 0.07, 0], [0.095, 0.042, 0.03]);
const fishTailU = curvedFin([-0.08, 0.07, 0], [1, 0, 0], [0, 1, 0], [[0, 0], [-0.05, 0.035], [-0.07, 0.05]], [0.012, 0.016, 0.008], [0.008, 0.006, 0.004]);
const fishTailD = curvedFin([-0.08, 0.07, 0], [1, 0, 0], [0, -1, 0], [[0, 0], [-0.05, 0.035], [-0.07, 0.05]], [0.012, 0.016, 0.008], [0.008, 0.006, 0.004]);
export function fishSDF(x, y, z) {
  let d = smin(fishBody(x, y, z), Math.min(fishTailU(x, y, z), fishTailD(x, y, z)), 0.02);
  return smax(d, 0.004 - y, 0.004);
}