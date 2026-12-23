/* Guided board: full measured reservation, authored prefix/suffix playback and teacher pen. */
let guidedPlans=new WeakMap(),guidedExtensions=new WeakMap(),guidedRecords=new Map(),guidedMarkOps=new WeakSet();
let guidedTip=null,guidedPenScale=1,guidedPenVisible=false;
const guidedEase=t=>t*t*(3-2*t);
function guidedEnabled(episodeId){return semanticEpisode(episodeId)?.program.guidedBoard===true;}
function guidedStepEnabled(step){return guidedEnabled(S?.steps[step-1]?.episodeId);}
function guidedPreparePlans(){
  guidedPlans=new WeakMap();guidedExtensions=new WeakMap();guidedMarkOps=new WeakSet();
  const live=new Map();
  for(const episode of HOST_EPISODES){
    if(!episode.program.guidedBoard)continue;
    for(const st of episode.program.steps)for(const op of st.ops){
      if(op.op==='mark')guidedMarkOps.add(op);
      if(op.op==='equation'){
        const plan={prefixes:[op.latex]};guidedPlans.set(op,plan);live.set(op.id,plan);
      }else if(op.op==='transform'&&typeof op.latex==='string'){
        const before=live.get(op.target),prefix=before?.prefixes.at(-1);
        if(op.kind==='representation'&&prefix&&op.latex.startsWith(prefix)&&op.latex.length>prefix.length){before.prefixes.push(op.latex);guidedExtensions.set(op,before);}
        else{const plan={prefixes:[op.latex]};guidedPlans.set(op,plan);live.set(op.target,plan);}
      }else if(op.op==='transform'&&typeof op.text==='string')live.delete(op.target);
      else if(op.op==='erase'){if(op.all||op.region)live.clear();else for(const id of op.ids??[])live.delete(id);}
    }
  }
}
function guidedBuilder(op,step,source){
  if(!guidedStepEnabled(step))return null;
  if(op.op==='equation')return (op,drawing)=>EXT.guided.equation(op,drawing,guidedPlans.get(source)?.prefixes??[op.latex]);
  if(op.op==='write'&&op.text.includes('\\('))return (op,drawing)=>EXT.guided.inline(op,drawing);
  return null;
}
function guidedUpdateBounds(object){
  const box=EXT.guided.bounds(object.guidedPlan);
  object.bb=box??{x:object.reservedBB.x,y:object.reservedBB.y,w:0,h:0};
}
function guidedInitialize(object,hide){
  const plan=object.guidedPlan;
  object.reservedBB={...object.bb};
  if(plan.kind==='inline')EXT.guided.inlineClip(plan,defs,'guided'+(++clipN));
  EXT.guided.paint(plan,plan.currentLimit);guidedUpdateBounds(object);object.guidedCueBox={...object.bb};
  if(hide){EXT.guided.paint(plan,0);guidedUpdateBounds(object);object.ready=false;}
  else{EXT.guided.finishInline(plan);object.ready=true;}
}
function guidedSetStage(object,op,hide){
  const plan=object.guidedPlan;
  if(!plan||plan.kind!=='equation'||!guidedExtensions.has(op))return false;
  // A suffix may start on the exact frame its prefix ends. The media
  // waiter can run before requestAnimationFrame paints that final frame.
  const pending=guidedRecords.get(object.id);
  if(pending?.object===object&&pending.token===TOKEN&&pending.episodeId===HOST_CLOCK.clock.getState().episodeId&&HOST_CLOCK.clock.nowMs()>=pending.end){
    guidedFinish(object);
    semanticRefresh(new Set([object.id]));
    guidedHidePen();
  }
  const limit=plan.stages.get(op.latex),before=plan.currentLimit;
  if(!(limit>before)||plan.count+1e-6<before)throw new Error('Guided extension requires its previous visible equation prefix');
  object.spec={...object.spec,latex:op.latex};
  object.guidedFrom=before;plan.currentLimit=limit;
  EXT.guided.paint(plan,limit);guidedUpdateBounds(object);object.guidedCueBox={...object.bb};
  if(hide){EXT.guided.paint(plan,before);guidedUpdateBounds(object);object.ready=false;}
  else object.ready=true;
  return true;
}
function guidedFinish(object){const plan=object.guidedPlan;EXT.guided.paint(plan,plan.currentLimit);guidedUpdateBounds(object);EXT.guided.finishInline(plan);object.ready=true;guidedRecords.delete(object.id);}
function guidedBegin(object,timing){
  if(!timing||INSTANT||REDUCED_MOTION){guidedFinish(object);return;}
  const from=object.guidedFrom??0,plan=object.guidedPlan;
  guidedRecords.set(object.id,{object,token:TOKEN,from,to:plan.currentLimit,start:timing.startMs,end:timing.endMs,episodeId:HOST_CLOCK.clock.getState().episodeId});
  guidedTick(HOST_CLOCK.clock.getState(),HOST_CLOCK.clock.nowMs());semanticTick();
}
function guidedTick(state,now){
  for(const record of guidedRecords.values()){
    const {object}=record;
    if(record.token!==TOKEN||!object.g.isConnected){guidedRecords.delete(object.id);continue;}
    if(state.episodeId!==record.episodeId)continue;
    const progress=Math.max(0,Math.min(1,(now-record.start)/Math.max(1,record.end-record.start)));
    const amount=record.from+(record.to-record.from)*progress;
    let point;
    try{point=EXT.guided.paint(object.guidedPlan,amount);guidedUpdateBounds(object);}
    catch(error){guidedRecords.delete(object.id);semanticReport(error);continue;}
    if(progress>=1){guidedFinish(object);semanticRefresh(new Set([object.id]));guidedHidePen();}
    else if(point&&!state.paused){guidedPenScale=Math.max(.68,Math.min(1.05,(object.spec.size||40)/50));pen(point.x,point.y,COLORS[object.spec.color||'ink']);}
  }
}
function guidedHasActive(){return guidedRecords.size>0;}
function guidedClear(){guidedRecords.clear();guidedTip=null;guidedPenVisible=false;guidedPenScale=1;}
// During a precise seek, rebuild only the visible part of an in-flight guided
// drawing or suffix and resume from its original media window, never from zero.
function guidedReplayable(op,step){return guidedStepEnabled(step)&&(op.op==='equation'||op.op==='write'&&op.text.includes('\\(')||guidedExtensions.has(op));}
async function guidedReplay(op,step,index,at,tok){
  if(!at||S.steps[step-1]?.episodeId!==at.episodeId||!guidedReplayable(op,step)){await doOp(op,step,tok);return;}
  const st=S.steps[step-1],window=HOST_CLOCK?.clock.getOpWindow(at.episodeId,st.id,index);
  if(!window||at.time>=window.endMs){await doOp(op,step,tok);return;}
  let object;
  if(op.op==='transform'){
    object=objs.get(op.target);if(!object||!guidedSetStage(object,op,true))throw new Error('Cannot restore guided equation suffix');
  }else{object=build(op,layer,step,true);objs.set(op.id,object);}
  const plan=object.guidedPlan,from=object.guidedFrom??0;
  const progress=Math.max(0,Math.min(1,(at.time-window.startMs)/Math.max(1,window.endMs-window.startMs)));
  EXT.guided.paint(plan,from+(plan.currentLimit-from)*progress);guidedUpdateBounds(object);
  guidedRecords.set(object.id,{object,token:TOKEN,from,to:plan.currentLimit,start:window.startMs,end:window.endMs,episodeId:at.episodeId});
}

// The real teacher pen keeps its nib on measured ink. Its body follows a
// gently changing orientation/size; transfers are eased, and variations are
// deterministic functions of path/position rather than another model call.
function guidedPenProfile(){return guidedEnabled(HOST_CLOCK?.clock.getState()?.episodeId);}
function guidedPenDraw(x,y,col){
  const node=$('#pen'),body=node.querySelector('g');
  const previous=guidedTip,dx=previous?x-previous.x:0,dy=previous?y-previous.y:0;
  const heading=Math.hypot(dx,dy)>.6?Math.atan2(dy,dx):previous?.heading??0;
  const angle=-35+12*Math.sin(heading)+1.5*Math.sin(x*.031+y*.017);
  const factor=guidedPenScale*(1+.025*Math.sin(x*.043-y*.027));
  node.style.display='';node.style.opacity='1';node.setAttribute('transform',`translate(${x},${y}) scale(${factor})`);
  if(body)body.setAttribute('transform',`rotate(${angle})`);
  node.querySelectorAll('rect,circle').forEach(element=>element.setAttribute('fill',col));
  guidedTip={x,y,heading,at:HOST_CLOCK?.clock.nowMs()??0};guidedPenVisible=true;
}
function guidedHidePen(){const node=$('#pen');node.style.display='none';guidedPenVisible=false;}
function guidedResetPen(){const node=$('#pen'),body=node.querySelector('g');if(body)body.setAttribute('transform','rotate(-35)');node.style.opacity='';guidedPenScale=1;}
function guidedPathPoint(path,distance){const point=path.el.getPointAtLength(distance),root=$('#board').getScreenCTM(),matrix=path.el.getScreenCTM();return root&&matrix?new DOMPoint(point.x,point.y).matrixTransform(root.inverse().multiply(matrix)):null;}
function guidedMarkApproach(record,elapsed){
  if(!guidedEnabled(record.episodeId)||!record.paths.length)return {progress:elapsed,approach:null};
  const start=guidedPathPoint(record.paths[0],0);if(!start)return {progress:elapsed,approach:null};
  if(!record.guidedApproach){
    const prior=guidedTip,now=HOST_CLOCK?.clock.nowMs()??0,near=prior&&now-prior.at<900&&Math.hypot(prior.x-start.x,prior.y-start.y)<170;
    record.guidedApproach=near?{x:prior.x,y:prior.y}:{x:Math.max(8,Math.min(1592,start.x+22)),y:Math.max(VIEW_BAND.top+8,Math.min(VIEW_BAND.top+VIEW_BAND.height-8,start.y-10))};
  }
  const lead=Math.min(.17,Math.max(.09,65/semanticStrokeDuration(record.window)));
  if(elapsed>=lead)return {progress:(elapsed-lead)/(1-lead),approach:null};
  const t=guidedEase(elapsed/lead),from=record.guidedApproach;
  return {progress:0,approach:{x:from.x+(start.x-from.x)*t,y:from.y+(start.y-from.y)*t-4*Math.sin(Math.PI*t)}};
}
function guidedTransfer(record,index,amount,lift){
  if(!guidedEnabled(record.episodeId)||lift<=0||index>=record.paths.length-1||amount<0||amount>lift)return null;
  const a=guidedPathPoint(record.paths[index],record.paths[index].length),b=guidedPathPoint(record.paths[index+1],0);
  if(!a||!b||Math.hypot(a.x-b.x,a.y-b.y)>170)return null;
  const t=guidedEase(amount/lift);return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t-6*Math.sin(Math.PI*t)};
}

function guidedVaryMarkPaths(op,paths){
  if(!guidedMarkOps.has(op)||op.style==='trace'||op.style==='box'||op.style==='circle')return;
  let seed=0;for(const char of op.id)seed=(seed*33+char.charCodeAt(0))>>>0;
  for(const [index,path] of paths.entries()){
    if(path.transform)continue;
    let match=/^M ([^ ]+) ([^ ]+) H ([^ ]+)$/.exec(path.d);
    if(match)match=[match[0],match[1],match[2],match[3],match[2]];
    else match=/^M ([^ ]+) ([^ ]+) L ([^ ]+) ([^ ]+)$/.exec(path.d);
    if(!match)continue;
    const [x,y,u,v]=match.slice(1).map(Number),length=Math.hypot(u-x,v-y);
    if(!Number.isFinite(length)||length<16)continue;
    const bend=Math.min(1.4,length*.018)*(((seed+index*17)%101)/50-1);
    const control={x:(x+u)/2-(v-y)/length*bend,y:(y+v)/2+(u-x)/length*bend};
    path.d=`M ${x} ${y} Q ${control.x} ${control.y} ${u} ${v}`;
  }
}
