// Upper mantle and continuous web, with eight soft points along the rim.
import { ellipsoid, smin, smax } from '../geometry/sdf.js';
import { smoothstep } from '../math.js';
import { surfacePoint } from './shapes.js';
import { MAT, uvSphere } from './common.js';
import { material } from './palette.js';

const head = ellipsoid([0,.347,-.026], [.467,.459,.438]);
const cheek = ellipsoid([0,.238,.025], [.497,.261,.473]);
const wing = ellipsoid([0,0,0],[.125,.083,.117]);
function ear(x,y,z) {
  const u = Math.abs(x)-.353, v = y-.633;
  const t = .74*u+.67*v;
  // The fin fans out from the head and rounds over at the tip.
  const taper = 1-.27*smoothstep(-.07,.135,t);
  return wing(t,(-.67*u+.74*v+.024*smoothstep(.01,.14,t))/taper,(z-.105+.22*u)/taper)*taper;
}
export function dumboSDF(x,y,z) {
  const r = Math.sqrt(x*x+z*z);
  const wave = .5+.5*Math.cos(8*Math.atan2(x,z));
  const lobe = wave*(1.45-.45*wave);
  const outer = .623+.165*lobe + .012*z;
  // A thick, pillow-like base blends into the soft triangular tips.
  const t = smoothstep(.27,.70,r);
  const lift = .018*(1-wave)*smoothstep(.38,.59,r)+.006*lobe*smoothstep(.61,.72,r);
  const ry = .152-.075*t+.021*lobe;
  const q = (y-.042-lift)/ry;
  const rim = (Math.hypot((r-.31)/(outer-.31),q)-1)*ry;
  const body = smin(head(x,y,z),cheek(x,y,z),.139);
  const skirt = smin(body,r < .24 ? Math.max(r-.33,y-.18,-y-.04) : rim,.118);
  const d = y>.34 ? smin(skirt,ear(x,y,z),.052) : skirt;
  return smax(d,-y,.032);
}
function eyes() {
  return [-1,1].map(side=>{
    const sp=surfacePoint(dumboSDF,[.292*side,.391,0],[0,0,1]);
    const c=sp.p.map((v,i)=>v+.003*sp.n[i]);
    return {name:'eye',kind:'opaque',matId:MAT.EYE_DARK,...uvSphere(c,.064,40,28,[1,1.02,1])};
  });
}
export default {
  key: 'dumbo', label: 'Dumbo', number: '049', modelId: 4,
  title: 'Dumbo Jelly',
  description: 'Eight little arms share one soft web. Pull a tip or give Dumbo a little hiccup.',
  inside: {
    Shape: 'Small ear fins and a domed mantle flow into a single web with eight rounded tips.',
    Colour: 'The translucent dome fades to a creamy rim along the arms.',
    Interaction: 'Hiccup makes Dumbo dip and spring up. Watch the soft rim flutter as the head settles.',
  },
  camera: { az: .113, el: .24, fill: .50 },
  defaults: { firmness: .42, damping: .35, glow: .40 }, showGlow: true,
  palettes: [
    { name: 'Butter', swatch: ['#ffe39a','#efae55'], ...material({
      shell:'#ffdf83', scatter:'#ffe39a', ref:.62, scatterK:.46, neutral:.13,
      dark:'#ffbc53', light:'#fff5d7'
    }) },
    { name: 'Apricot', swatch: ['#ffe2c8','#f29a79'], ...material({
      shell:'#ffb496', scatter:'#ffceae', ref:.64, scatterK:.46, neutral:.13,
      dark:'#ed8666', light:'#fff1d8'
    }) },
    { name: 'Mint', swatch: ['#cefaeb','#76cbbd'], ...material({
      shell:'#9ae7d5', scatter:'#bfeada', ref:.65, scatterK:.46, neutral:.13,
      dark:'#66c6b8', light:'#edfff4'
    }) },
  ],
  actions: [{ id: 'hiccup', label: 'Hiccup', primary: true }],
  readoutLabels: ['MASS','VOLUME','HEIGHT','WIDTH'],
  build() {
    return {
      main: {
        sdf: dumboSDF, bmin: [-.825,0,-.825], bmax: [.825,.87,.825],
        renderStep: .0105, cell: .090, threshold: .001,
        // Support the small tips while keeping the centre easy to pull.
        stiffFn: (x,y,z) => 1.65 + .7*smoothstep(.35,.59,Math.hypot(x,z)),
        bubbles: { seed:217, count:20, rmin:.002, rmax:.007, depth:.026,
          accept: (x,y,z) => z<.21 || y>.52 || y<.16 },
      },
      parts: eyes,
      trackers: {
        top: [0,.806,-.026], base: [0,0,0],
        left: [-.788,.048,0], right: [.788,.048,0],
      },
    };
  },

  createController(app) {
    const { world } = app, body = world.bodies[0];
    const rest = world.rest, target = rest.slice();
    // 左右两侧的腕缘轮流跟动。只需在建模时算一次权重。
    const left = new Float32Array(rest.length / 3);
    const right = new Float32Array(left.length);
    for (let i = 0; i < rest.length; i += 3) {
      const x = rest[i], z = rest[i+2];
      const rim = smoothstep(.465, .79, Math.hypot(x, z));
      left[i/3] = rim * smoothstep(-.12, .65, -x + .35*z);
      right[i/3] = rim * smoothstep(-.12, .65, x + .35*z);
    }

    let elapsed = -1, side = -1;
    const duration = .66;
    function relax() {
      elapsed = -1;
      world.restQFrom(rest, body.t0, body.t1);
    }

    return {
      action(id) {
        // 连点时让当前动作自然完成，避免从半途跳回起点或累积冲量。
        if (id !== 'hiccup' || elapsed >= 0) return;
        side = -side;
        elapsed = 0;
      },
      update(dt) {
        if (elapsed < 0) return false;
        elapsed += dt;
        if (elapsed >= duration) {
          relax();
          return true;
        }

        // 短促弹起后放慢回落，腕边在脑袋回落时才轻轻扬起。
        const t = elapsed;
        const dip = smoothstep(0, .17, t) - smoothstep(.17, .285, t);
        const pop = smoothstep(.17, .285, t) - smoothstep(.285, .49, t);
        const tilt = smoothstep(.17, .34, t) - smoothstep(.34, .54, t);
        const flutter = smoothstep(.365, .50, t) - smoothstep(.50, duration, t);
        const fringe = side > 0 ? right : left;

        // 纵向压缩时向两侧摊开，横向按平方根反比补偿体积。
        // 在静止形状上施力，抓取、旋转和余振继续由物理求解器处理。
        const height = 1 - .123*dip + .143*pop;
        const width = 1 / Math.sqrt(height);
        for (let i = 0; i < rest.length; i += 3) {
          const y = rest[i+1];
          target[i] = rest[i]*width + side*.20*tilt*y*y;
          target[i+1] = y*height + .16*flutter*fringe[i/3];
          target[i+2] = rest[i+2]*width;
        }
        world.restQFrom(target, body.t0, body.t1);
        return true;
      },
      reset() {
        side = -1;
        relax();
      },
      readouts() {
        const bottom = app.track('base'), top = app.track('top');
        const a = app.track('left'), b = app.track('right');
        return [
          {v: Math.round(app.massGrams).toLocaleString('en-US').replace(/,/g,' '), u:'g'},
          {v: (app.volumeRatio()*100).toFixed(1), u:'%'},
          {v: (Math.abs(top[1]-bottom[1])*app.unitCm).toFixed(1), u:'cm'},
          {v: (Math.hypot(...a.map((x,i)=>x-b[i]))*app.unitCm).toFixed(1), u:'cm'},
        ];
      },
    };
  },
};
