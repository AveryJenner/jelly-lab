// 轴向椭圆截面从尾柄连续过渡到额隆。胸部饱满，额头下方留出吻折。
import { ellipsoid, sphere, smin, smax } from '../geometry/sdf.js';
import { loft } from './shapes.js';

const body = loft([
  [-.952,0,.079,0,1.15], [-.89,0,.086,.047,1.19], [-.77,0,.108,.067,1.27],
  [-.59,0,.141,.105,1.11], [-.36,0,.176,.160,1.02], [-.09,0,.194,.207,.98],
  [.15,0,.193,.223,.94], [.36,0,.181,.207,.94], [.535,0,.166,.177,.94],
  [.64,0,.154,.144,.95], [.708,0,.141,.105,.98], [.757,0,.122,0,1.0],
]);
export const YC = body.center, W = body.width, HT = body.height, HB = body.height;
const beak = loft([
  [.505,0,.096,0,.55], [.625,0,.091,.108,.54], [.745,0,.09,.082,.54],
  [.842,0,.088,.064,.51], [.952,0,.093,.043,.55], [.997,0,.099,0,.60],
]);
export function dolphinBody(x,y,z) {
  return smin(body.field(x,z,y), beak.field(x,z,y), .029);
}

// 前缘连续后掠，后缘向内收，通过展向厚度控制透光。
const dorsal = loft([
  [.291,.008,0,.212,.32], [.384,-.007,0,.144,.31], [.45,-.037,0,.092,.35],
  [.525,-.108,0,.054,.39], [.572,-.174,0,.031,.48], [.604,-.231,0,0,.52],
]);
const pec = loft([
  [.102,.37,.107,.067,.4], [.198,.34,.084,.093,.35], [.295,.273,.060,.075,.32],
  [.366,.196,.044,.045,.34], [.407,.132,.035,0,.36],
]);
const tail = loft([
  [0,-.87,.078,.082,.42], [.077,-.893,.074,.096,.32], [.178,-.939,.065,.087,.27],
  [.271,-1.008,.054,.061,.27], [.335,-1.09,.041,0,.32],
]);
const notch = sphere([-.981,.078,0],.052);
const top = YC(.43) + HT(.43);
const blowA = ellipsoid([.43,top+.004,0],[.014,.013,.03]);
const blowB = ellipsoid([.418,top+.009,0],[.012,.012,.024]);
export function dolphinSDF(x,y,z) {
  const side = Math.abs(z);
  let d = dolphinBody(x,y,z);
  d = smax(d,-smax(blowA(x,y,z),-blowB(x,y,z),.004),.006);
  d = smin(d,dorsal.field(y,x,z),.055);
  d = smin(d,pec.field(side,x,y),.04);
  d = smin(d,smax(tail.field(side,x,y),-notch(x,y,z),.009),.033);
  return smax(d,-y,.023);
}

// 腹侧乳白层与表皮留有透明间隙。
const core = loft([
  [-.644,0,.112,0,.65], [-.42,0,.122,.092,.69], [.04,0,.121,.165,.65],
  [.41,0,.116,.148,.68], [.635,0,.109,.098,.64], [.745,0,.091,0,.58],
]);
export function dolphinCoreSDF(x,y,z) {
  return Math.max(core.field(x,z,y), dolphinSDF(x,y,z)+.027);
}

