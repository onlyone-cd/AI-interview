// 角色贴图只做眼睑、视线和头部姿态动画，口鼻区域保持原始几何与纹理。
// 素材出处见 deploy/avatar-assets.md。
import * as T from "./vendor/three.js";
const { sin,cos,exp,abs,PI }=Math;
const clamp=x=>Math.max(0,Math.min(1,x));
const smooth=x=>clamp(x)**2*(3-2*clamp(x));
const bell=(x,y)=>exp(-x*x-y*y);
function rigPoint(x,y) {
  const skull=1-smooth((y-669)/135);
  // 口鼻区域为刚性面片。中心深度保持一致，外围向侧脸自然过渡。
  const z=skull*122*(1-smooth((Math.hypot((x-448)/175,(y-457)/232)-.78)/.5));
  const eye=x<431?[338,399,430,368]:[468,541,428,504];
  const [left,right,outer,center]=eye;
  const along=(x-left)/(right-left);
  const arc=along>0 && along<1 ? sin(PI*along)**.73 : 0;
  const base=(x<431?433:435)+(outer-(x<431?433:435))*along;
  const top=base-12*arc, bottom=base+9*arc;
  const lid=(y<top?smooth((y-top+27)/27):y>bottom?1-smooth((y-bottom)/18):1);
  const close=lid*(y<top?16*arc:y>bottom?-5*arc:base+4*arc-y);
  const brow=bell((x-center)/44,(y-388)/14);
  const iris=bell((x-(x<431?375:503))/12,(y-428)/10);
  return {x,y,z,skull,close,brow,iris};
}

async function portrait() {
  const picture=new Image();
  picture.src="/host.webp";
  await picture.decode();
  const texture=new T.CanvasTexture(picture);
  texture.colorSpace=T.SRGBColorSpace;
  return texture;
}

export async function createHost(canvas) {
  const texture=await portrait();
  const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:"low-power"});
  const scene=new T.Scene();
  const camera=new T.OrthographicCamera(-400,400,600,-600,1,2000);
  camera.position.z=1000;
  const material=new T.MeshBasicMaterial({map:texture,transparent:true,side:T.DoubleSide,depthWrite:false});
  const weights=[],coords=[],index=[];
  const xs=[0,120,220,266,290,310];
  for(let x=318;x<566;x+=3) xs.push(x);
  xs.push(592,640,677,710,740,785,830,858);
  const rows=[0,88,132,148,185,238,277,317,342,365,378,390,400];
  for(let y=404;y<=454;y+=2) rows.push(y);
  rows.push(462,475,500,525,550,575,600,625,650,669,680,700,720,746,767,782,804,840,920,1050,1280);
  for(const y of rows) for(const x of xs) {
    const n=weights.length, w=xs.length;
    weights.push(rigPoint(x,y));
    coords.push(x/858,1-y/1280);
    if(n>=w && n%w) index.push(n-w-1,n-1,n,n-w-1,n,n-w);
  }
  const geo=new T.BufferGeometry();
  const pos=new T.Float32BufferAttribute(new Float32Array(weights.length*3),3);
  geo.setAttribute("position",pos);
  geo.setAttribute("uv",new T.Float32BufferAttribute(coords,2));
  geo.setIndex(index);
  const mesh=new T.Mesh(geo,material);
  mesh.frustumCulled=false;
  scene.add(mesh);
  function resize() {
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    const height=1420;
    camera.top=0;camera.bottom=-height;
    camera.right=height*w/h/2;camera.left=-camera.right;
    camera.position.y=148;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.65,1120/Math.max(w,h)));
    renderer.setSize(w,h,false);
  }
  const observer=new ResizeObserver(resize);
  observer.observe(canvas);resize();
  const reduce=matchMedia("(prefers-reduced-motion:reduce)");
  let thought=0,listen=0;
  function draw(t,state) {
    const still=reduce.matches;
    thought+=((state==="think"?1:0)-thought)*.1;
    listen+=((state==="listen"?1:0)-listen)*.1;
    const blink=still?0:Math.max(...[1.8,5.54,8.35].map(a=>smooth(1-abs(t%10.8-a)/.126)));
    const nod=listen*Math.max(0,sin(1.44*t))**12;
    const yaw=still?0:.023*sin(.75*t)-.034*thought;
    const pitch=still?0:.062*nod+.038*thought+.008*sin(t*1.7);
    const roll=still?0:.012*sin(.84*t)+.017*listen;
    const breath=still?0:sin(1.51*t)*2.1;
    const gaze=still?0:sin(t*.89)*.85-2.5*thought;
    const sy=sin(yaw),cy=cos(yaw),sp=sin(pitch),cp=cos(pitch),sr=sin(roll),cr=cos(roll);
    for(let i=0;i<weights.length;i++) {
      const p=weights[i], k=p.skull;
      const x=p.x-462+p.iris*gaze;
      const y=p.y-478+blink*p.close-2*listen*p.brow;
      const rx=x*cy+p.z*sy, rz=p.z*cy-x*sy;
      const ry=y*cp+rz*sp;
      pos.setXYZ(i,x+k*(rx*cr-ry*sr-x),-478-y-k*(ry*cr+rx*sr-y)+breath*(1.7-.7*k),p.z+k*(rz*cp-y*sp-p.z));
    }
    pos.needsUpdate=true;
    renderer.render(scene,camera);
  }
  return {draw,dispose(){
    observer.disconnect();
    geo.dispose();
    material.dispose();texture.dispose();renderer.dispose();
  }};
}
