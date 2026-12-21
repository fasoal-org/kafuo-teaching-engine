/* Semantic gestures run on the existing media clock and use the existing teacher pen. */
const SEMANTIC_LEAD_MS=350, SEMANTIC_FADE_MS=280;
const semanticRecords=new Map(), semanticPreflights=new Map(), semanticRestored=new Set();
let semanticFrame=0,semanticPenOwner=null,semanticCameraSettled=true,semanticErrorListener=null;
let semanticResumePending=null,semanticSentenceRun=null;
function semanticCancelContinuation(){semanticResumePending=null;semanticSentenceRun=null;}
function semanticPrepareResume(boundary,sentenceId){
  if(sentenceId===null)return;
  const episodeId=boundary.episode.episodeId,step=S.steps[boundary.stepIndex];
  if(!semanticEnabled(episodeId)||!step)return;
  const restored=new Set(boundary.prefixOpIndices);
  if(!step.ops.some((op,index)=>!restored.has(index)&&HOST_STATE.whiteboardOpSentenceId(step,index,boundary.episode.timeline)===sentenceId))return;
  semanticResumePending={episodeId,sentenceId,token:TOKEN};
}
function semanticPlaySentence(episodeId,sentenceId,reducedMotion){
  if(!semanticEnabled(episodeId))return runSentence(episodeId,sentenceId,reducedMotion);
  const token=TOKEN;
  const matches=entry=>entry?.token===token&&entry.episodeId===episodeId&&entry.sentenceId===sentenceId;
  if(matches(semanticSentenceRun))return semanticSentenceRun.task;
  if(matches(semanticResumePending))semanticResumePending=null;
  else if(semanticResumePending?.token===token&&!paused)semanticResumeAfterSeek();
  const previous=semanticSentenceRun?.token===token?semanticSentenceRun.task:null;
  const run=()=>{if(token!==TOKEN)throw CANCEL;return runSentence(episodeId,sentenceId,reducedMotion);};
  const task=previous?previous.then(run,run):run();
  semanticSentenceRun={episodeId,sentenceId,token,task};
  return task;
}
function semanticResumeAfterSeek(){
  const pending=semanticResumePending,state=HOST_CLOCK?.clock.getState();
  if(!pending||pending.token!==TOKEN||RECONSTRUCTING||paused||state?.episodeId!==pending.episodeId||!state.hasReading)return;
  semanticResumePending=null;
  // The media owner has already resumed. Continue the remaining authored cues
  // on its clock; a host sentence message shares this task instead of replaying.
  void semanticPlaySentence(pending.episodeId,pending.sentenceId,REDUCED_MOTION).catch(error=>{if(error!==CANCEL&&pending.token===TOKEN)semanticReport(error);});
}
const isSemanticOp=op=>op.op==='mark'||op.op==='laser'&&!!op.part;
function semanticEpisode(id){return HOST_EPISODES.find(episode=>episode.episodeId===id);}
function semanticEnabled(id){return semanticEpisode(id)?.program.penGestures===true;}
let semanticWindows=[];
function prepareSemanticWindows(){
  semanticWindows=[];
  for(const episode of HOST_EPISODES){
    if(!episode.program.penGestures)continue;
    const steps=new Map(episode.program.steps.map(step=>[step.id,step]));
    for(const entry of episode.timeline?.entries??[]){const step=steps.get(entry.stepId),op=step?.ops[entry.opIndex];if(op&&isSemanticOp(op))semanticWindows.push({episodeId:episode.episodeId,step,op,opIndex:entry.opIndex,startMs:entry.startMs,endMs:entry.endMs});}
  }
}
function semanticKey(episodeId,stepId,index){return `${episodeId}\0${stepId}\0${index}`;}
function semanticGeometry(op,map=objs,board=$('#board'),ready=true){
  const target=EXT.semantic.resolve(op.op==='laser'?op.part:op.target,map,board,ready);
  const to=op.op==='mark'&&op.style==='arrow'?EXT.semantic.resolve(op.to,map,board,ready):null;
  return {target,to,boxes:[...target.boxes,...(to?.boxes??[])],ids:[...new Set([...target.ids,...(to?.ids??[])])]};
}
function semanticBounds(boxes){const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));return {x,y,w:Math.max(...boxes.map(b=>b.x+b.w))-x,h:Math.max(...boxes.map(b=>b.y+b.h))-y};}
function semanticContext(ids,limit,entry){
  const groups=new Set(ids.map(id=>objs.get(id)?.spec.groupId).filter(Boolean));
  const seen=new Set(),out=[];
  const include=object=>{
    if(!object||object.ready===false||!object.g.isConnected||seen.has(object.id)||out.length>=limit)return;
    const {x,y,w,h}=object.bb;seen.add(object.id);out.push({id:object.id,x,y,w,h});
  };
  // Exact physical targets first, then their visible group. Earlier live steps
  // are additional context only; the host makes the relevance/camera decision.
  ids.forEach(id=>include(objs.get(id)));
  for(const object of objs.values())if(groups.has(object.spec.groupId))include(object);
  const activeStep=S.steps.findIndex(step=>step.episodeId===entry.episodeId&&step.id===entry.step.id)+1;
  const earlier=[...objs.values()].filter(object=>object.step<activeStep).sort((a,b)=>b.step-a.step);
  earlier.forEach(include);
  return out;
}
function semanticPreflight(entry){
  const port=CAMERA_CUE_LISTENER;
  if(!port||CAP||RECONSTRUCTING)return false;
  const key=semanticKey(entry.episodeId,entry.step.id,entry.opIndex);
  if(semanticPreflights.has(key))return true;
  let geometry;try{geometry=semanticGeometry(entry.op);}catch{return false;}
  const boxes=semanticContext(geometry.ids,port.maxBoxes,entry);
  if(!boxes.length)return false;
  const targetBoxes=geometry.boxes.map((b,i)=>({id:`exact_${i}`,x:b.x,y:b.y,w:b.w,h:b.h}));
  semanticPreflights.set(key,{at:HOST_CLOCK?.clock.nowMs()??0});
  port.listener({episodeId:entry.episodeId,stepId:entry.step.id,opIndex:entry.opIndex,height:BOARD_HEIGHT,boxes,phase:'before',targetBoxes});
  return true;
}
function semanticSchedule(){
  const clock=HOST_CLOCK?.clock,state=clock?.getState();
  if(!state?.episodeId||!state.hasReading||RECONSTRUCTING)return;
  const now=clock.nowMs();
  for(const entry of semanticWindows){
    if(entry.episodeId!==state.episodeId)continue;
    const restored=semanticRestored.has(semanticKey(entry.episodeId,entry.step.id,entry.opIndex));
    if(restored&&now>=entry.startMs&&now<entry.endMs){semanticPreflight(entry);continue;}
    if(now<entry.startMs-SEMANTIC_LEAD_MS||now>=entry.startMs)continue;
    semanticPreflight(entry);
  }
}
function semanticVisible(boxes){return boxes.every(b=>b.x>=-1&&b.x+b.w<=1601&&b.y>=VIEW_BAND.top-1&&b.y+b.h<=VIEW_BAND.top+VIEW_BAND.height+1);}
function semanticRequireView(entry,geometry){
  if(!semanticVisible(geometry.boxes)||!semanticCameraSettled)throw new Error('Exact whiteboard target was not in the settled camera view before its gesture');
  if(CAMERA_CUE_LISTENER&&!semanticPreflights.has(semanticKey(entry.episodeId,entry.step.id,entry.opIndex)))throw new Error('Exact whiteboard target was not available for camera preflight in time');
}
function semanticReport(error){
  const message=error instanceof Error?error.message:String(error);
  if(semanticErrorListener)semanticErrorListener(message);else console.error(message);
}
function semanticRemove(record){record.g.remove();semanticRecords.delete(record.op.id);if(semanticPenOwner===record.op.id){hidePen();semanticPenOwner=null;}}
function semanticClear(){
  // The previous layer is deliberately retained during reconstruction. Only
  // forget the old handles here; resetBoard owns removal of the current layer.
  semanticRecords.clear();semanticPreflights.clear();semanticRestored.clear();semanticPenOwner=null;semanticCancelContinuation();
  if(semanticFrame)cancelAnimationFrame(semanticFrame);semanticFrame=0;
}
function semanticInkBounds(group){const box=group.getBBox();return {x:box.x-2,y:box.y-2,w:box.width+4,h:box.height+4};}
function semanticPreviewBox(op,geometry,parent){
  const group=mk('g',{},parent);
  // guided-board:begin
  if(guidedMarkOps.has(op)){try{const paths=EXT.semantic.paths(op,geometry.target,geometry.to??undefined);guidedVaryMarkPaths(op,paths);for(const path of paths)mk('path',{d:path.d,fill:'none',stroke:COLORS.red,'stroke-width':4,...(path.transform?{transform:path.transform}:{})},group);return semanticInkBounds(group);}finally{group.remove();}}
  // guided-board:end
  try{for(const path of EXT.semantic.paths(op,geometry.target,geometry.to??undefined))mk('path',{d:path.d,fill:'none',stroke:COLORS.red,'stroke-width':4,...(path.transform?{transform:path.transform}:{})},group);return semanticInkBounds(group);}
  finally{group.remove();}
}
function semanticBuild(record,geometry){
  const paths=EXT.semantic.paths(record.op,geometry.target,geometry.to??undefined);
  // guided-board:begin
  guidedVaryMarkPaths(record.op,paths);
  // guided-board:end
  if(!paths.length)throw new Error('Exact whiteboard gesture has no measured path');
  record.g.replaceChildren();
  record.paths=paths.map(data=>{
    const el=mk('path',{d:data.d,fill:'none',stroke:COLORS.red,'stroke-width':4,'stroke-linecap':'round','stroke-linejoin':'round',...(data.transform?{transform:data.transform}:{})},record.g);
    const length=el.getTotalLength();if(!(length>0))throw new Error('Exact whiteboard gesture has an empty path');
    return {el,length};
  });
  record.ids=geometry.ids;record.box=semanticInkBounds(record.g);
}
function semanticStrokeDuration(window){const span=Math.max(1,window.endMs-window.startMs);return Math.min(span*.85,Math.max(180,span*.75));}
function semanticPaint(record,progress,opacity,movePen){
  const total=record.paths.reduce((sum,path)=>sum+path.length,0),gaps=Math.max(0,record.paths.length-1);
  // Allocate small visible pen lifts between strokes, with a smooth but monotonic
  // speed profile on each actual measured path. The final stroke finishes early,
  // leaving the mark in place through its teaching window before temporary fade.
  const lift=gaps?Math.min(24,total*.15/gaps):0;
  let passed=(total+lift*gaps)*progress;
  record.g.dataset.markProgress=String(progress);record.g.style.opacity=String(record.suspended?0:opacity);
  let penPoint=null;
  // guided-board:begin
  let pathIndex=0;
  // guided-board:end
  for(const path of record.paths){
    const linear=Math.max(0,Math.min(1,passed/path.length));
    const eased=linear*linear*(3-2*linear), amount=path.length*eased;
    path.el.setAttribute('stroke-dasharray',String(path.length+2));
    path.el.setAttribute('stroke-dashoffset',String(path.length+2-amount));
    if(linear>=1){path.el.removeAttribute('stroke-dasharray');path.el.removeAttribute('stroke-dashoffset');}
    if(passed>=0&&passed<path.length){
      const root=$('#board').getScreenCTM(),matrix=path.el.getScreenCTM(),point=path.el.getPointAtLength(amount);
      if(root&&matrix)penPoint=new DOMPoint(point.x,point.y).matrixTransform(root.inverse().multiply(matrix));
    }
    // guided-board:begin
    if(!penPoint&&passed>=path.length&&passed<path.length+lift)penPoint=guidedTransfer(record,pathIndex,passed-path.length,lift);pathIndex++;
    // guided-board:end
    passed-=path.length+lift;
  }
  // guided-board:begin
  if(guidedEnabled(record.episodeId))guidedPenScale=Math.max(.65,Math.min(1.05,Math.sqrt(Math.max(8,Math.min(record.box.w,record.box.h))/40)));
  // guided-board:end
  if(movePen&&!record.suspended&&progress<1&&penPoint){pen(penPoint.x,penPoint.y,COLORS.red);semanticPenOwner=record.op.id;}
  else if(semanticPenOwner===record.op.id){hidePen();semanticPenOwner=null;}
}

function semanticFadeDuration(window){return Math.min(SEMANTIC_FADE_MS,(window.endMs-window.startMs)*.12);}
function semanticOpacity(window,now){const duration=semanticFadeDuration(window);return duration>0?Math.max(0,Math.min(1,(window.endMs-now)/duration)):1;}
function semanticPaintAt(record,now,activeEpisode,movePen){
  const {window,op}=record;
  if(op.persistence==='temporary'&&(activeEpisode!==record.episodeId||now>=window.endMs)){semanticRemove(record);return;}
  const progress=activeEpisode!==record.episodeId?1:Math.max(0,Math.min(1,(now-window.startMs)/semanticStrokeDuration(window)));
  const visibleProgress=REDUCED_MOTION?1:progress;
  const opacity=op.persistence==='temporary'?semanticOpacity(window,now):1;
  // guided-board:begin
  if(guidedEnabled(record.episodeId)&&!REDUCED_MOTION){
    const motion=guidedMarkApproach(record,visibleProgress),live=movePen&&activeEpisode===record.episodeId;
    semanticPaint(record,motion.progress,opacity,live&&!motion.approach);
    if(live&&motion.approach){pen(motion.approach.x,motion.approach.y,COLORS.red);semanticPenOwner=record.op.id;}
    return;
  }
  // guided-board:end
  semanticPaint(record,visibleProgress,opacity,movePen&&!REDUCED_MOTION&&activeEpisode===record.episodeId);
}
function semanticTick(){
  if(semanticFrame)cancelAnimationFrame(semanticFrame);semanticFrame=0;
  const clock=HOST_CLOCK?.clock,state=clock?.getState();if(!state?.episodeId||RECONSTRUCTING)return;
    // guided-board:begin
  guidedTick(state,clock.nowMs());
  // guided-board:end
  const now=clock.nowMs();semanticSchedule();
  for(const record of semanticRecords.values())semanticPaintAt(record,now,state.episodeId,true);
  if(!state.paused&&([...semanticRecords.values()].some(record=>record.episodeId===state.episodeId&&record.window.endMs>now)||semanticWindows.some(entry=>entry.episodeId===state.episodeId&&entry.startMs>now)))semanticFrame=requestAnimationFrame(semanticTick);
  // guided-board:begin
  if(!state.paused&&!semanticFrame&&guidedHasActive())semanticFrame=requestAnimationFrame(semanticTick);
  // guided-board:end
}
function semanticMake(op,episodeId,step,window,geometry){
  if(semanticRecords.has(op.id)||objs.has(op.id))throw new Error('Duplicate semantic mark id: '+op.id);
  const g=mk('g',{'data-semantic-mark':op.id,'data-id':op.id,'data-mark-style':op.style,'pointer-events':'none'},layer);
  const record={op,episodeId,step,window,g,paths:[],ids:[],box:null};
  try{semanticBuild(record,geometry);}catch(error){g.remove();throw error;}
  semanticRecords.set(op.id,record);return record;
}
function semanticLaser(op,episodeId,window){
  nativeEffects.delete('laser');nativeEffects.set('laser',{episodeId,target:op.target,part:op.part,...window});paintNativeEffects();
}
function semanticStart(op,loc,st,index){
  const episodeId=loc.episode.episodeId,window=HOST_CLOCK?.clock.getOpWindow(episodeId,st.id,index);
  if(!window||window.endMs<=window.startMs)throw new Error('Exact whiteboard gesture has no usable media window');
  if(!semanticEnabled(episodeId))throw new Error('Semantic gesture has no approved runtime profile');
  const geometry=semanticGeometry(op);
  semanticRequireView({episodeId,step:st,opIndex:index},geometry);
  if(op.op==='laser'){semanticLaser(op,episodeId,window);return;}
  const record=semanticMake(op,episodeId,loc.stepIndex+1,window,geometry);
  semanticPaintAt(record,HOST_CLOCK.clock.nowMs(),episodeId,true);semanticTick();
}
function semanticReplay(op,step,index,at){
  const st=S.steps[step-1],episodeId=st.episodeId,window=HOST_CLOCK?.clock.getOpWindow(episodeId,st.id,index);
  const current=at?.episodeId===episodeId,time=current?at.time:Infinity;
  if(current&&window&&time>=window.startMs&&time<window.endMs)semanticRestored.add(semanticKey(episodeId,st.id,index));
  if(op.op==='laser'){
    if(current&&window&&time>=window.startMs&&time<window.endMs)semanticLaser(op,episodeId,window);return;
  }
  if(op.persistence==='temporary'&&(!current||!window||time>=window.endMs))return;
  const geometry=semanticGeometry(op),record=semanticMake(op,episodeId,step,window??{startMs:0,endMs:1},geometry);record.restoreAt=at;
  const progress=current&&window?Math.max(0,Math.min(1,(time-window.startMs)/semanticStrokeDuration(window))):1;
  const opacity=current&&window&&op.persistence==='temporary'?semanticOpacity(window,time):1;
  // guided-board:begin
  if(guidedEnabled(episodeId)&&!REDUCED_MOTION){semanticPaint(record,guidedMarkApproach(record,progress).progress,opacity,false);return;}
  // guided-board:end
  semanticPaint(record,REDUCED_MOTION?1:progress,opacity,false);
}
function semanticRefresh(changed){
  for(const record of semanticRecords.values()){
    if(!record.ids.some(id=>changed.has(id)))continue;
    try{semanticBuild(record,semanticGeometry(record.op,objs,$('#board'),false));record.suspended=record.ids.some(id=>objs.get(id)?.ready===false);const state=HOST_CLOCK?.clock.getState();const at=RECONSTRUCTING?record.restoreAt:null;semanticPaintAt(record,at?.time??(RECONSTRUCTING?Infinity:HOST_CLOCK?.clock.nowMs()??Infinity),at?.episodeId??(RECONSTRUCTING?null:state?.episodeId),false);}
    catch(error){if(record.op.persistence==='persistent')throw error;semanticRemove(record);}
  }
}
function semanticValidateMutation(id,replacement){
  const prospective=new Map(objs);prospective.set(id,replacement);
  for(const record of semanticRecords.values())if(record.op.persistence==='persistent'&&record.ids.includes(id))semanticGeometry(record.op,prospective,$('#board'),false);
}
function semanticErase(op,objects){
  const erased=new Set(objects.map(object=>object.id));
  const explicit=new Set(op.ids??[]);
  const contained=record=>op.region&&record.box.x+record.box.w/2>=op.region.x&&record.box.x+record.box.w/2<=op.region.x+op.region.w&&record.box.y+record.box.h/2>=op.region.y&&record.box.y+record.box.h/2<=op.region.y+op.region.h;
  for(const record of semanticRecords.values()){
    if(!op.all&&!explicit.has(record.op.id)&&record.op.persistence==='persistent'&&record.ids.some(id=>erased.has(id)))throw new Error('Persistent mark '+record.op.id+' must be explicitly erased before losing its exact target');
  }
  for(const record of semanticRecords.values())if(op.all||explicit.has(record.op.id)||contained(record)||record.ids.some(id=>erased.has(id)))semanticRemove(record);
}
function semanticState(){return [...semanticRecords.values()].map(record=>({id:record.op.id,type:'mark',bbox:[record.box.x,record.box.y,record.box.w,record.box.h].map(Math.round),color:'red',step:record.step}));}
