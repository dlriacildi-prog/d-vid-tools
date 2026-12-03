'use strict';
// D Vid Tools v0.2 editor. Project model matches INTERFACES.md (schema "dvid.project/0.1").
import { DVidEngine } from './engine/lib/dvid-engine.js';

const $=id=>document.getElementById(id);
const cv=$('cv'),ctx=cv.getContext('2d');
const W=720,H=1280,FPS=30,IMG_DUR=3;
const P={schema:'dvid.project/0.1',width:W,height:H,fps:FPS,clips:[]}; // clips: {id,kind,name,src(blob url),sourceDuration,in,out}
let sel=-1,playhead=0,playing=false,seq=0,exporting=false;
const media=new Map(); // clip id -> HTMLVideoElement|HTMLImageElement
const vid=document.createElement('video');vid.playsInline=true;vid.preload='auto';vid.muted=true;
let curSrc=null;

const dur=c=>c.out-c.in, total=()=>P.clips.reduce((a,c)=>a+dur(c),0);
const fmt=t=>{t=Math.max(0,t);return Math.floor(t/60)+':'+(t%60).toFixed(1).padStart(4,'0')};
function locate(t){let acc=0;for(let i=0;i<P.clips.length;i++){const d=dur(P.clips[i]);if(t<acc+d||i===P.clips.length-1)return{i,local:Math.min(Math.max(t-acc,0),d),start:acc};acc+=d}return null}

// ---- engine adapter: prefer DVidEngine.probe/thumbnail when available; keep a <video> stub for preview elements ----
const Engine={
 async probe(file){
  const url=URL.createObjectURL(file);
  if(file.type.startsWith('image/')){const im=new Image();im.src=url;await im.decode();return{kind:'image',url,width:im.naturalWidth,height:im.naturalHeight,duration:IMG_DUR,el:im}}
  // Keep a <video> element for on-timeline preview even when the engine probes the file.
  const v=document.createElement('video');v.preload='auto';v.muted=true;v.playsInline=true;v.src=url;
  const videoReady=new Promise((res,rej)=>{v.onloadedmetadata=res;v.onerror=()=>rej(new Error('Cannot read '+file.name))});
  if(DVidEngine?.probe){
   try{
    const p=await DVidEngine.probe(file);
    // Still wait briefly for <video> so preview works; if it fails, preview may be blank but export can still use the engine.
    await Promise.race([videoReady,new Promise(r=>setTimeout(r,1500))]).catch(()=>{});
    const duration=Number.isFinite(p.duration)&&p.duration>0?p.duration:(Number.isFinite(v.duration)?v.duration:IMG_DUR);
    return{kind:p.kind||'video',url,width:p.width||v.videoWidth,height:p.height||v.videoHeight,duration,el:v,engineProbe:p};
   }catch(err){ /* fall through to <video> metadata */ }
  }
  await videoReady;
  if(!isFinite(v.duration)){v.currentTime=1e9;await new Promise(r=>v.onseeked=r);v.currentTime=0}
  return{kind:'video',url,width:v.videoWidth,height:v.videoHeight,duration:v.duration,el:v};
 },
 async thumbnail(el,t,src){
  if(DVidEngine?.thumbnail&&src){
   try{const u=await DVidEngine.thumbnail(src,t,{width:96,height:96,format:'dataURL'});if(typeof u==='string')return u}catch(_){/* stub */}
  }
  if(el instanceof HTMLVideoElement){await seek(el,t)}
  const c=document.createElement('canvas');c.width=96;c.height=96;const g=c.getContext('2d');drawFit(g,el,96,96);return c.toDataURL('image/jpeg',.6)}
};
function seek(v,t){return new Promise(res=>{if(Math.abs(v.currentTime-t)<.001&&v.readyState>=2)return res();const f=()=>{v.removeEventListener('seeked',f);res()};v.addEventListener('seeked',f);v.currentTime=t;setTimeout(res,1500)})}
function drawFit(g,el,w,h){const sw=el.videoWidth||el.naturalWidth,sh=el.videoHeight||el.naturalHeight;g.fillStyle='#000';g.fillRect(0,0,w,h);if(!sw)return;const s=Math.min(w/sw,h/sh),dw=sw*s,dh=sh*s;g.drawImage(el,(w-dw)/2,(h-dh)/2,dw,dh)}

// ---- import ----
$('file').addEventListener('change',async e=>{
 const files=[...e.target.files];e.target.value='';
 for(const f of files){try{status('Importing '+f.name+'…');const p=await Engine.probe(f);
  const id='c'+(++seq);media.set(id,p.el);
  const c={id,kind:p.kind,name:f.name,src:p.url,sourceDuration:p.duration,in:0,out:p.duration,thumb:''};
  P.clips.push(c);Engine.thumbnail(p.el,Math.min(.1,p.duration/2),c.src).then(u=>{c.thumb=u;renderTL()}).catch(()=>{});
  if(sel<0)sel=0;
 }catch(err){status(String(err.message||err))}}
 status('');refresh();show(playhead);
});
function status(s){$('status').textContent=s}

// ---- timeline UI ----
function renderTL(){
 const tl=$('timeline');tl.innerHTML='';
 P.clips.forEach((c,i)=>{const d=document.createElement('div');d.className='clip'+(i===sel?' sel':'');d.draggable=true;d.dataset.i=i;
  d.style.width=Math.max(56,dur(c)*28)+'px';d.innerHTML=(c.thumb?`<img alt="" src="${c.thumb}">`:'')+`<span>${i+1}. ${dur(c).toFixed(1)}s</span>`;
  d.onclick=()=>{sel=i;playhead=P.clips.slice(0,i).reduce((a,x)=>a+dur(x),0);refresh();show(playhead)};
  d.ondragstart=ev=>{ev.dataTransfer.setData('text/plain',i);d.classList.add('drag')};d.ondragend=()=>d.classList.remove('drag');
  d.ondragover=ev=>ev.preventDefault();d.ondrop=ev=>{ev.preventDefault();move(+ev.dataTransfer.getData('text/plain'),i)};
  tl.appendChild(d)});
 const c=P.clips[sel];$('trim').hidden=!c;
 if(c){const a=$('tin'),b=$('tout');a.max=b.max=c.sourceDuration;a.value=c.in;b.value=c.out;$('tinv').textContent=c.in.toFixed(2);$('toutv').textContent=c.out.toFixed(2)}
}
function refresh(){renderTL();const T=total();$('scrub').max=T;$('scrub').value=playhead;$('time').textContent=fmt(playhead)+' / '+fmt(T);$('empty').style.display=P.clips.length?'none':'flex';
 $('export').disabled=!T||exporting;['split','left','right','del'].forEach(k=>$(k).disabled=sel<0)}
function move(from,to){if(from===to||from<0||to<0||to>=P.clips.length)return;const [c]=P.clips.splice(from,1);P.clips.splice(to,0,c);sel=to;refresh()}
$('left').onclick=()=>move(sel,sel-1);$('right').onclick=()=>move(sel,sel+1);
$('del').onclick=()=>{if(sel<0)return;const src=P.clips[sel].src;P.clips.splice(sel,1);sel=Math.min(sel,P.clips.length-1);playhead=Math.min(playhead,total());
 if(DVidEngine?.release&&!P.clips.some(c=>c.src===src))DVidEngine.release(src);
 refresh();show(playhead)};
const MIN=.1;
function trimChange(){const c=P.clips[sel];if(!c)return;let a=+$('tin').value,b=+$('tout').value;
 if(document.activeElement===$('tin'))a=Math.min(a,b-MIN);else b=Math.max(b,a+MIN);c.in=Math.max(0,a);c.out=Math.min(c.sourceDuration,b);playhead=Math.min(playhead,total());refresh();show(playhead)}
$('tin').oninput=trimChange;$('tout').oninput=trimChange;
$('split').onclick=()=>{
 const L=locate(playhead);if(!L)return;const c=P.clips[L.i];const at=c.in+L.local;if(at-c.in<MIN||c.out-at<MIN){status('Move playhead inside the clip to split');return}
 const id='c'+(++seq);media.set(id,media.get(c.id));
 const d={...c,id,in:at};c.out=at;P.clips.splice(L.i+1,0,d);sel=L.i;status('');refresh()};

// ---- preview ----
async function show(t){const L=locate(t);if(!L){ctx.fillStyle='#000';ctx.fillRect(0,0,W,H);return}
 const c=P.clips[L.i];
 if(c.kind==='image'){drawFit(ctx,media.get(c.id),W,H);return}
 if(curSrc!==c.src){curSrc=c.src;vid.src=c.src;await new Promise(r=>vid.onloadedmetadata=r)}
 await seek(vid,c.in+L.local);drawFit(ctx,vid,W,H)}
$('scrub').oninput=e=>{playhead=+e.target.value;sel=locate(playhead)?.i??sel;$('time').textContent=fmt(playhead)+' / '+fmt(total());renderTL();show(playhead)};
$('play').onclick=()=>playing?stop():start();
async function start(){if(!total())return;if(playhead>=total()-.05)playhead=0;playing=true;$('play').textContent='❚❚';
 let last=performance.now(),lastSrc=null;
 const tick=async()=>{if(!playing)return;const now=performance.now();playhead+=(now-last)/1000;last=now;
  if(playhead>=total()){playhead=total();stop();refresh();return}
  const L=locate(playhead),c=P.clips[L.i];
  if(c.kind==='video'){
   if(lastSrc!==c.id+':'+L.i||curSrc!==c.src){await show(playhead);lastSrc=c.id+':'+L.i;vid.play().catch(()=>{})}
   else if(Math.abs(vid.currentTime-(c.in+L.local))>.4)vid.currentTime=c.in+L.local;
   drawFit(ctx,vid,W,H)}
  else{vid.pause();drawFit(ctx,media.get(c.id),W,H);lastSrc=c.id+':'+L.i}
  if(sel!==L.i){sel=L.i;renderTL()}
  $('scrub').value=playhead;$('time').textContent=fmt(playhead)+' / '+fmt(total());requestAnimationFrame(tick)};
 requestAnimationFrame(tick)}
function stop(){playing=false;vid.pause();$('play').textContent='▶'}

// ---- export progress bar + codec label ----
let lastCodec=null,exportBlob=null,exportUrl=null;
function codecLabel(d){
 if(!d)return '';
 const v={h264:'H.264',vp9:'VP9',av1:'AV1'}[d.videoCodec]||d.videoCodec||'';
 const a={aac:'AAC',opus:'Opus'}[d.audioCodec]||d.audioCodec||'';
 const c=(d.container||'').toUpperCase();
 const bits=[c, [v,a].filter(Boolean).join(' + ')].filter(Boolean);
 return bits.join(' · ')+(d.codecFallback?' (engine fallback)':'');
}
function setProgress(f,detail){
 const wrap=$('progwrap'),bar=$('progbar');
 if(detail&&(detail.videoCodec||detail.container)) lastCodec={container:detail.container,videoCodec:detail.videoCodec,audioCodec:detail.audioCodec,codecFallback:!!detail.codecFallback};
 if(f==null){wrap.hidden=true;bar.style.width='0';return}
 wrap.hidden=false;bar.style.width=(Math.max(0,Math.min(1,f))*100)+'%';
 const phase=detail&&detail.phase?detail.phase+' ':'';
 const used=lastCodec? ' '+codecLabel(lastCodec):'';
 status('Exporting '+phase+Math.round(f*100)+'%'+used);
}

// Free the previous result (OPFS File is invalid after cleanupExports).
async function finishExport(reason){
 if(exportUrl){try{URL.revokeObjectURL(exportUrl)}catch(_){}}
 exportUrl=null;exportBlob=null;
 $('result').hidden=true;$('codec').textContent='';
 if(DVidEngine?.cleanupExports){
  try{window.__lastCleanup={reason,count:await DVidEngine.cleanupExports()}}catch(e){window.__lastCleanup={reason,error:String(e&&e.message||e)}}
 }
}

// ---- MediaRecorder last resort. Used only when the engine throws (E_ENCODE_UNSUPPORTED or any other render failure). ----
async function renderWithMediaRecorder(project,onProgress){
 const types=['video/mp4;codecs=avc1,mp4a.40.2','video/mp4','video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'];
 const mime=types.find(t=>window.MediaRecorder&&MediaRecorder.isTypeSupported(t))||'';
 const ac=new (window.AudioContext||window.webkitAudioContext)();const dest=ac.createMediaStreamDestination();
 const ev=document.createElement('video');ev.playsInline=true;ev.preload='auto';ev.crossOrigin='anonymous';
 const srcNode=ac.createMediaElementSource(ev);srcNode.connect(dest);
 const stream=cv.captureStream(FPS);dest.stream.getAudioTracks().forEach(t=>stream.addTrack(t));
 const rec=new MediaRecorder(stream,mime?{mimeType:mime,videoBitsPerSecond:6e6}:{});const chunks=[];
 rec.ondataavailable=e=>e.data.size&&chunks.push(e.data);const done=new Promise(r=>rec.onstop=r);
 const T=project.clips.reduce((a,c)=>a+(c.out-c.in),0);let acc=0;
 await ac.resume();rec.start(500);
 for(const c of project.clips){const d=c.out-c.in;
  if(c.kind==='image'){const im=media.get(c.id);const t0=performance.now();
   while((performance.now()-t0)/1000<d){drawFit(ctx,im,W,H);onProgress((acc+(performance.now()-t0)/1000)/T);await new Promise(r=>requestAnimationFrame(r))}}
  else{ev.src=c.src;await new Promise(r=>ev.onloadedmetadata=r);await seek(ev,c.in);
   await ev.play();
   await new Promise(res=>{const step=()=>{drawFit(ctx,ev,W,H);onProgress((acc+Math.max(0,ev.currentTime-c.in))/T);
     if(ev.currentTime>=c.out-.03||ev.ended){ev.pause();res()}else requestAnimationFrame(step)};step()})}
  acc+=d}
 await new Promise(r=>setTimeout(r,60));rec.stop();await done;ac.close();
 const type=rec.mimeType||mime||'video/webm';return new Blob(chunks,{type})}

// Primary path: DVidEngine.renderProject (engine picks H.264/AAC, then VP9/Opus, then AV1/Opus).
async function renderProject(project,onProgress){
 const force=!!(window.__dvid&&window.__dvid.forceFallback);
 lastCodec=null;
 window.__lastExportPath=null;window.__lastExportFallbackReason=null;window.__lastExportEngineError=null;
 if(!force&&DVidEngine?.renderProject){
  try{
   const blob=await DVidEngine.renderProject(project,onProgress);
   window.__lastExportPath='engine';
   return blob;
  }catch(err){
   window.__lastExportFallbackReason=String(err&&err.message||err);
   window.__lastExportEngineError=err&&(err.code||err.editorCode)||'';
  }
 }
 window.__lastExportPath='mediarecorder';
 return renderWithMediaRecorder(project,onProgress);
}

$('export').onclick=async()=>{if(exporting||!total())return;stop();exporting=true;refresh();
 if(exportBlob||exportUrl) await finishExport('replace');
 $('result').hidden=true;setProgress(0);
 try{const blob=await renderProject(P,setProgress);
  const ext=blob.type.includes('mp4')?'mp4':blob.type.includes('webm')?'webm':'mp4';
  if(exportUrl){try{URL.revokeObjectURL(exportUrl)}catch(_){}}
  exportBlob=blob;exportUrl=URL.createObjectURL(blob);
  $('rv').src=exportUrl;$('dl').href=exportUrl;$('dl').download='d-vid-tools-export.'+ext;$('result').hidden=false;
  const label=window.__lastExportPath==='engine'?codecLabel(lastCodec)||'Media Engine':'MediaRecorder fallback';
  $('codec').textContent=label;
  window.__lastExport={size:blob.size,type:blob.type,ext,path:window.__lastExportPath,
    container:lastCodec&&lastCodec.container||null,videoCodec:lastCodec&&lastCodec.videoCodec||null,
    audioCodec:lastCodec&&lastCodec.audioCodec||null,codecFallback:!!(lastCodec&&lastCodec.codecFallback),
    codecLabel:label,fallbackReason:window.__lastExportFallbackReason||null,
    engineError:window.__lastExportEngineError||null,isFile:typeof File!=='undefined'&&blob instanceof File};
  const via=window.__lastExportPath==='engine'?' (Media Engine)':' (fallback)';
  status('Done: '+(blob.size/1e6).toFixed(2)+' MB '+ext+(label? ' · '+label:'')+via)}
 catch(err){status('Export failed: '+(err.message||err))}
 setProgress(null);exporting=false;refresh();show(playhead)};

// After Save: copy off OPFS so cleanupExports cannot break the download, then free engine temp files.
$('dl').addEventListener('click',async ev=>{
 if(!exportBlob)return;
 ev.preventDefault();
 const name=$('dl').download||'d-vid-tools-export.mp4';
 const copy=new Blob([await exportBlob.arrayBuffer()],{type:exportBlob.type||'video/mp4'});
 const url=URL.createObjectURL(copy);
 const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
 if(exportUrl){try{URL.revokeObjectURL(exportUrl)}catch(_){}}
 exportUrl=url;exportBlob=copy;$('rv').src=url;$('dl').href=url;
 if(DVidEngine?.cleanupExports){
  try{window.__lastCleanup={reason:'save',count:await DVidEngine.cleanupExports()}}catch(e){window.__lastCleanup={reason:'save',error:String(e&&e.message||e)}}
 }
});
$('discard').addEventListener('click',()=>finishExport('discard'));

window.__dvid={P,refresh,forceFallback:false,caps:null,capsPromise:null,engine:DVidEngine};
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
const aboutBtn=$('aboutBtn'),aboutMenu=$('aboutMenu');
if(aboutBtn&&aboutMenu){
 aboutBtn.onclick=()=>{const open=aboutMenu.hidden;aboutMenu.hidden=!open;aboutBtn.setAttribute('aria-expanded',String(open))};
 document.addEventListener('click',e=>{if(!aboutMenu.hidden&&!aboutMenu.contains(e.target)&&e.target!==aboutBtn){aboutMenu.hidden=true;aboutBtn.setAttribute('aria-expanded','false')}});
}

refresh();show(0);

// Probe device once in the background (capabilities can take ~0.4–1.5 s).
window.__dvid.capsPromise=DVidEngine.capabilities().then(c=>{window.__dvid.caps=c;return c}).catch(err=>{window.__dvid.capsError=String(err&&err.message||err);return null});
