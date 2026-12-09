// Pale ruffled mantle, a pair of club-like rhinophores and a six-leaf gill rosette.
import { ellipsoid, orientedEllipsoid, smin, smax, roundCone } from '../geometry/sdf.js';
import { smoothstep } from '../math.js';
import { loft } from './shapes.js';
import { material } from './palette.js';

const spine = x => .12*Math.sin(x*3.03+.54)-.08*x;
const body = loft([
  [-.928,0,.167,0,.82],[-.86,0,.165,.17,.78],[-.71,0,.177,.27,.755],
  [-.43,0,.178,.296,.755],[-.09,0,.173,.296,.78],[.24,0,.166,.265,.78],
  [.53,0,.154,.215,.77],[.72,0,.119,.149,.81],[.91,0,.079,.067,.85],[1.01,0,.072,0,.85]
]);
// A single smooth sheet with a rounded leading edge. Limit the height
// warp at the two poles so the rim always has a well-defined thickness.
const hood=ellipsoid([0,0,0],[.944,.111,.408]);
function margin(x,z) {
  const a=x-.033*Math.exp(-z*z/.006)*smoothstep(.78,.98,-x);
  const u=(a+.052)/.944;
  const v=Math.sqrt(Math.max(.0001,1-u*u));
  const wave=Math.sin(11.7*x+1.5+z*2.4);
  const side=.984-.235*x+.032*Math.cos(6*x)+.077*wave;
  const q=z/side;
  const edge=Math.abs(q)/(.408*Math.max(.55,v));
  const lift=(.071*Math.sin(11.7*x+.93+z*2.25)+.037*Math.sin(5.9*x-2.4*z)+.045)
      *smoothstep(.34,1.17,edge);
  const y=.201-.035*x+lift;
  return {x:a+.052,y,z:q,lip:Math.sqrt(u*u+(q/.408)**2)};
}
function mantleSDF(x,y,z){
  const m=margin(x,z);
  return hood(m.x,(y-m.y)/(1-.19*x),m.z);
}
const feelers=[-1,1].map(side=>{
  const root=[-.654,.321,.156*side];
  const stem=roundCone(root,[-.71,.49,.215*side],.040,.028);
  const club=ellipsoid([0,0,0],[.039,.109,.038]);
  return (x,y,z)=>{
    const h=y-.536;
    const width=1-.28*smoothstep(.003,.1,h);
    return smin(stem(x,y,z),club((x+.716+.48*h+.65*h*h)/width,h,(z-side*(.232+.49*h))/width)*width,.014);
  };
});
const gills=[];
for(let i=0;i<6;i++){
  const a=2*Math.PI*i/6+.3,dx=.144*Math.cos(a)+.138,dz=.127*Math.sin(a),dy=.205+.025*Math.cos(a);
  const len=Math.hypot(dx,dy,dz),h=Math.hypot(dx,dz);
  const along=[dx/len,dy/len,dz/len],across=[-dz/h,0,dx/h],up=[-dx*dy/(h*len),h/len,-dz*dy/(h*len)];
  const c=[.606+.57*dx,.295+.57*dy,.57*dz];
  // Curl each gill tip back toward the rosette and narrow it slightly.
  const petal=orientedEllipsoid(c,[.047,.033,.565*len],across,up,along);
  const leaf=(x,y,z)=>{
    const bend=.044*smoothstep(.38,.566,y);
    return petal(x+bend*Math.cos(a),y,z+bend*Math.sin(a));
  };
  gills.push(leaf);
}
const base=ellipsoid([.602,.286,0],[.109,.125,.103]);
function plume(x,y,z){
  let d=base(x,y,z);
  for(const leaf of gills)d=smin(d,leaf(x,y,z),.013);
  return d;
}
export function nudiSDF(x,y,w){
  const z=w-spine(x);
  let d=smin(body.field(x,z,y),mantleSDF(x,y,z),.089);
  if(y>.201&&x<-.34) for(const f of feelers)d=smin(d,f(x,y,z),.038);
  if(y>.132&&x>.25)d=smin(d,plume(x,y,z),.038);
  return smax(d,-y,.024);
}
// Pigment masks follow the rest surface even when the mesh is later deformed.
function pigment(points){
  const masks=new Float32Array(4*points.length/3);
  for(let i=0,j=0;i<points.length;i+=3,j+=4){
    const x=points[i],y=points[i+1],z=points[i+2]-spine(x);
    const m=margin(x,z);
    const lip=smoothstep(.66,1.015,m.lip);
    const top=smoothstep(.09,.24,y);
    const reach=x<0?Math.min(feelers[0](x,y,z),feelers[1](x,y,z)):plume(x,y,z);
    const gold=(1-smoothstep(.003,.016,reach))*smoothstep(x<0?.415:.339,x<0?.45:.378,y);
    const violet=(1-smoothstep(.01,.071,reach))*top;
    masks[j]=Math.max(lip*(1-smoothstep(.022,.078,mantleSDF(x,y,z))),1-smoothstep(.018,.188,y));
    masks[j+1]=gold;
    masks[j+2]=violet;
    masks[j+3]=z;
  }
  return masks;
}
export default {
  key: 'nudi', label: 'Nudibranch', number: '050', modelId: 5,
  title: 'Nudibranch Jelly',
  description: 'A milky rim curls around a spotted back. Send a ripple from the golden feelers to the gills.',
  inside: {
    Shape: 'A curved foot meets a broad, wavy mantle. Two tapered feelers and six gill leaves grow from the same surface.',
    Colour: 'The pale rim and white spots follow the soft body as it stretches. The feelers and gills have golden tips.',
    Interaction: 'Ripple sends a single wave along the back. The ruffled edges rise in turn and settle under gravity.',
  },
  camera: { az: -.55, el: 1.04, fill: .59 },
  defaults: { firmness: .42, damping: .35, glow: .40 }, showGlow: true,
  palettes: [
    { name: 'Lavender', swatch: ['#a58ae8','#8961db'], ...material({
      // 让薄边透出背景光，厚背部靠选择性吸收保留冷紫色。
      shell:'#c5bdff', scatter:'#9e99ff', ref:.74, scatterK:.125, neutral:.023, ior:1.41,
      core:'#9882ff', coreAbs:[1.38,1.93,.08], coreK:.46, dark:'#8967ed', light:'#dceaff', sucker:'#ffbe05'
    }) },
    { name: 'Rose', swatch: ['#ffdce5','#e995af'], ...material({
      shell:'#ffc4d5', scatter:'#ffc4da', ref:.37, scatterK:.56, neutral:.09,
      core:'#f3b1cc', coreAbs:[3.5,6,4.8], coreK:5, dark:'#ee91aa', light:'#fff3f8', sucker:'#ffbd54'
    }) },
    { name: 'Lagoon', swatch: ['#ccf2ff','#66bdda'], ...material({
      shell:'#94ddeb', scatter:'#a1e6ff', ref:.37, scatterK:.56, neutral:.09,
      core:'#97d3f5', coreAbs:[6.2,4.8,3.5], coreK:5, dark:'#77b3dc', light:'#edffff', sucker:'#ffd467'
    }) },
  ],
  actions: [{ id: 'ripple', label: 'Ripple', primary: true }],
  readoutLabels: ['MASS','VOLUME','LENGTH','WIDTH'],
  build() {
    return {
      main: {
        // Keep the sample grid clear of tangent crossings at the tips.
        sdf: nudiSDF, bmin: [-1.05645,0,-.65865], bmax: [1.08,.702,.66],
        renderStep: .007, cell: .073,
        // Support both narrow rhinophores and the gill crown against gravity.
        stiffFn: (x,y) => 1.5 + 2.8*smoothstep(.26,.44,y),
        coreSdf: (x,y,z) => body.field(x,z-spine(x),y)+.065, coreStep: .014,
        shellAttr: pigment,
        bubbles: { seed:201, count:16, rmin:.002, rmax:.006, depth:.035 },
      },
      trackers: {
        head: [-.963,.235,spine(-.963)], tail: [1.01,.072,spine(1.01)],
        left: [-.04,.223,spine(-.04)-.4], right: [-.04,.223,spine(-.04)+.4],
      },
    };
  },

  createController(app) {
    const { world } = app, body = world.bodies[0];
    const rest = world.rest, target = rest.slice();
    let phase = -1;
    function clear() {
      phase = -1;
      world.restQFrom(rest, body.t0, body.t1);
    }
    return {
      action(id) {
        if (id === 'ripple' && phase < 0) phase = 0;
      },
      update(dt) {
        if (phase < 0) return false;
        phase += dt / 1.5;
        if (phase >= 1) { clear(); return true; }
        // The whole cross-section rises together, preserving its thickness.
        const centre = -1.83 + 3.66*phase;
        for (let i = 0; i < rest.length; i += 3) {
          const x = rest[i], side = rest[i+2] - spine(x);
          const d = Math.min(1, Math.abs(x-centre+.34*side)/.58);
          target[i+1] = rest[i+1] + (.125 + .46*side*side)*(.5+.5*Math.cos(Math.PI*d));
        }
        world.restQFrom(target, body.t0, body.t1);
        return true;
      },
      reset: clear,
      readouts() {
        // Track the living endpoints instead of measuring the coarse lattice.
        const span = (a,b) => {
          const p = app.track(a), q = app.track(b);
          return (Math.hypot(...p.map((x,i)=>x-q[i]))*app.unitCm).toFixed(1);
        };
        return [
          {v: Math.round(app.massGrams).toLocaleString('en-US').replace(/,/g,' '), u:'g'},
          {v: (app.volumeRatio()*100).toFixed(1), u:'%'},
          {v: span('head','tail'), u:'cm'},
          {v: span('left','right'), u:'cm'},
        ];
      },
    };
  },
};
