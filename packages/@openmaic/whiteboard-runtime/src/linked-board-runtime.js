/* Linked board: the size of the delivered placement, stable branch colour, marks over several
   exact parts and the student's trace. It wraps the guided board functions and adds no ink of
   its own to the lesson: colour and trace are presentation. */
Object.assign(COLORS,{ink:'#182f35',blue:'#235cc0',red:'#c2352b',green:'#07775f',gray:'#536b6b'});
// Colour is never the only difference: each branch also has its own line under a merged part.
const LINKED_RESULT={name:'green',color:COLORS.green,dash:''};
const LINKED_BRANCHES=[
  {name:'blue',color:COLORS.blue,dash:''},
  {name:'orange',color:'#b94a1a',dash:'9 6'},
  {name:'purple',color:'#7a4fa3',dash:'2 6'},
  {name:'teal',color:'#0f7286',dash:'14 5 3 5'},
];
/** Branches are named `a` to `z`, then `aa`. From the fifth on, a colour comes back with a line of its own. */
function linkedToneFor(name){
  if(name==='result')return LINKED_RESULT;
  const index=[...name].reduce((sum,letter)=>sum*26+letter.charCodeAt(0)-96,0)-1;
  const own=LINKED_BRANCHES[index%LINKED_BRANCHES.length],round=Math.floor(index/LINKED_BRANCHES.length);
  return round?{...own,dash:'16 5'+' 3 5'.repeat(round+1)}:own;
}
let linkedOps=new WeakMap(),linkedBranches=false,linkedMoment=null;
const linkedLinks=new Map(),linkedToneItems=new Map(),linkedWindows=new Map();
const linkedKey=({episodeId,id,version})=>`${episodeId}\0${version}\0${id}`;

/** The same count as the DSL: each new content of an id is its next version. */
function linkedVersions(program,visit){
  const versions=new Map();
  for(const step of program.steps)for(const op of step.ops){
    if(op.op==='mark'||op.op==='erase')continue;
    const id=op.op==='transform'
      ? typeof op.latex==='string'||typeof op.text==='string'?op.target:undefined
      : typeof op.id==='string'?op.id:undefined;
    if(id===undefined)continue;
    const version=(versions.get(id)??0)+1;versions.set(id,version);visit(op,id,version);
  }
}
const linkedPreparePlans=guidedPreparePlans;
guidedPreparePlans=function(){
  linkedPreparePlans();
  linkedOps=new WeakMap();linkedLinks.clear();linkedToneItems.clear();linkedWindows.clear();linkedBranches=false;linkedSelection=null;linkedShown=null;
  let view=null;
  for(const {episodeId,program} of HOST_EPISODES){
    linkedVersions(program,(op,id,version)=>linkedOps.set(op,{episodeId,id,version}));
    for(const link of program.boardLinks?.links??[])linkedLinks.set(linkedKey({episodeId,...link}),link);
    for(const item of program.boardView?.tones??[]){
      const key=linkedKey({episodeId,...item});
      linkedToneItems.set(key,[...(linkedToneItems.get(key)??[]),item]);
      if(item.tone!=='result')linkedBranches=true;
    }
    for(const item of program.boardView?.windows??[])linkedWindows.set(linkedKey({episodeId,...item}),item);
    view=program.boardView??view;
  }
  BOARD_WIDTH=view?.width??1600;BASE_BOARD_HEIGHT=view?.height??900;
  linkedPrepareTimes();linkedPrepareTables();
};
setView=function(top,height){
  VIEW_BAND={top,height};
  $('#board').setAttribute('viewBox',`0 ${top} ${BOARD_WIDTH} ${height}`);
};

/* ───────── what is past ─────────
   Every recording has a clock of its own that starts at zero, and the entries of all of them are
   here. So the order of the sentences says first what is past, and a time only within one
   recording. */
const linkedSentences=new Map();
/** The sentence the board stands at. Null is before the first one. */
let linkedNow=null;
const LINKED_LATE_MS=250;
function linkedPrepareTimes(){
  linkedSentences.clear();
  // `first` and `next` count the sentences with work of their own, before and after this one.
  let order=0,run=0,count=0;
  for(const {episodeId,program,timeline} of HOST_EPISODES){
    const spans=new Map();
    for(const {sentenceId,startMs,endMs} of timeline?.entries??[]){
      const own=spans.get(sentenceId);
      spans.set(sentenceId,own?{from:Math.min(own.from,startMs),to:Math.max(own.to,endMs)}:{from:startMs,to:endMs});
    }
    linkedSentences.set(episodeId+'\0',{order:order++,run:++run,first:count,next:count});
    let last=0;
    for(const {sentences} of program.steps)for(const {id} of sentences){
      const own=spans.get(id);
      // Its times go back to the start: this sentence is on the next recording.
      if(own){if(own.from<last)run++;last=own.to;}
      linkedSentences.set(episodeId+'\0'+id,{order:order++,run,first:count,next:own?++count:count});
    }
  }
  for(const entry of semanticWindows)entry.sentenceId=HOST_STATE.whiteboardOpSentenceId(entry.step,entry.opIndex,semanticEpisode(entry.episodeId).timeline);
}
/** The moment the board shows, or the one it is being rebuilt for. */
function linkedAt(){
  // Before the first reading of the clock everything up to the shown sentence is over.
  const before=linkedNow&&{...linkedNow,time:-Infinity};
  if(RECONSTRUCTING)return linkedMoment??before;
  const episodeId=HOST_CLOCK?.clock.getState().episodeId;
  if(!episodeId)return before;
  return {episodeId,sentenceId:linkedNow?.episodeId===episodeId?linkedNow.sentenceId:null,time:HOST_CLOCK.clock.nowMs()};
}
/** How long ago something started: Infinity when its sentence is over, -Infinity when it is still to come. */
function linkedElapsed({episodeId,sentenceId,startMs,endMs},at){
  const now=linkedSentences.get(at.episodeId+'\0'+(at.sentenceId??'')),own=linkedSentences.get(episodeId+'\0'+sentenceId);
  const elapsed=at.time-startMs,span=endMs-startMs;
  if(!now||!own||own.order===now.order)return elapsed;
  // Right after its sentence the last gesture still gives the view back.
  if(own.order<now.order)return own.run===now.run&&own.first===now.first-1&&span>0&&elapsed>=span&&elapsed<span+SEMANTIC_LEAD_MS?elapsed:Infinity;
  // The view turns to the next sentence just before it. The clock can pass its start a moment
  // before the host names it, never by much.
  return own.run===now.run&&own.first===now.next&&elapsed<=LINKED_LATE_MS?Math.min(elapsed,0):-Infinity;
}
const linkedSchedule=semanticSchedule;
semanticSchedule=function(){
  const at=linkedAt(),all=semanticWindows;
  if(at)semanticWindows=all.filter(entry=>Number.isFinite(linkedElapsed(entry,at)));
  try{linkedSchedule();}finally{semanticWindows=all;}
};

/* ───────── an equation that is wider than its room ─────────
   Only that equation moves, inside its own room. Where it stands follows from the media clock
   alone: the end being written stays in view, and a mark or the laser brings its part into view
   first. The student can move it while the lesson is still. */
let linkedPenShift=0;
/** From the object's own units to the board. */
const linkedShift=object=>(object.dx||0)-(object.pan||0);
function linkedOpenWindow(object,range){
  const found=range&&object.guidedPlan?.kind==='equation'&&linkedWindows.get(linkedKey(range));
  if(!found)return;
  if(!object.slide){
    const clip=mk('clipPath',{id:'linked-window'+(++clipN),clipPathUnits:'userSpaceOnUse'},defs);
    object.windowEdge=mk('rect',{y:-100000,height:300000},clip);
    object.slide=mk('g',{},mk('g',{'clip-path':`url(#${clip.id})`,'data-linked-window':object.id},object.g));
    object.slide.append(object.guidedPlan.owner,...(object.linkedTones??[]).flatMap(({lines})=>lines));
    object.pan=0;
  }
  object.window={left:found.left-(object.dx||0),width:found.width};
  object.windowEdge.setAttribute('x',object.window.left-3);
  object.windowEdge.setAttribute('width',found.width+6);
}
/** The part of a box that shows in the window, or null. */
function linkedClip(object,box){
  const left=object.window.left+(object.dx||0),x=Math.max(box.x,left),end=Math.min(box.x+box.w,left+object.window.width);
  return end-x>2?{...box,x,w:end-x}:null;
}
/** What shows of the boxes of these objects. */
function linkedSeen(ids,boxes,map=objs){
  const rooms=ids.map(id=>map.get(id)).filter(object=>object?.window);
  if(!rooms.length)return boxes;
  return boxes.flatMap(box=>{
    const own=ids.length===1?rooms[0]:rooms.find(object=>{
      const ink=object.table?linkedPieceInk(object):EXT.guided.bounds(object.guidedPlan),x=box.x+box.w/2,y=box.y+box.h/2;
      return ink&&x>=ink.x-2&&x<=ink.x+ink.w+2&&y>=ink.y-2&&y<=ink.y+ink.h+2;
    });
    const seen=own?linkedClip(own,box):box;
    return seen?[seen]:[];
  });
}
/** The same for one part. A part out of its room now keeps a place at that edge: for the keyboard, not for a touch. */
function linkedPlace(ids,ink,boxes=linkedSeen(ids,ink),map=objs){
  if(boxes.length||!ink.length)return {ink,boxes,away:false};
  const object=ids.map(id=>map.get(id)).find(item=>item?.window),all=EXT.linked.union(ink),w=12;
  const left=object.window.left+(object.dx||0);
  return {ink,away:true,boxes:[{...all,w,x:all.x<left?left:left+object.window.width-w}]};
}
/** Where the visible ink starts and ends, with the symbol being written, in the object's units. */
function linkedReach(object){
  const plan=object.guidedPlan,shift=linkedShift(object),ink=EXT.guided.bounds(plan);
  if(!ink)return null;
  let to=ink.x+ink.w-shift,offset=0;
  for(const atom of plan.atoms){
    const total=atom.offsets.length-1;
    if(plan.count>offset&&plan.count<offset+total){
      const [box]=linkedNodeBoxes([atom.element]);
      if(box)to=Math.max(to,to+(box.x+box.w-shift-to)*(plan.count-offset)/total);
      break;
    }
    offset+=total;
  }
  return {from:ink.x-shift,to};
}
/** How far the equation can move, and so never past its own visible ink. */
function linkedPanRange(object){
  const reach=linkedReach(object),{left,width}=object.window;
  return reach?[Math.min(0,reach.from-left),Math.max(0,reach.to-left-width)]:[0,0];
}
/** The nearest place that shows [from, to]. A part wider than the room is followed along it. */
function linkedFocus(object,[from,to],pan,progress=0){
  const {left,width}=object.window,[low,high]=linkedPanRange(object);
  if(from>=left+pan-1&&to<=left+pan+width+1)return pan;
  const next=to-from<=width?(from+to)/2-left-width/2:from-left+(to-from-width)*progress;
  return Math.max(low,Math.min(high,next));
}
/** From where to where these boxes stand in the object's own units. */
function linkedSpan(object,boxes){
  const shift=linkedShift(object);
  return boxes.length?[Math.min(...boxes.map(box=>box.x))-shift,Math.max(...boxes.map(box=>box.x+box.w))-shift]:null;
}
function linkedSelectors(op){
  if(op.op==='laser')return [op.part];
  if(op.style==='brace')return op.targets;
  if(op.style==='distribution')return [op.target,...op.destinations];
  return op.style==='arrow'?[op.target,op.to]:[op.target];
}
/** The ink of this object that a gesture names. */
function linkedNamed(op,object){
  return linkedSpan(object,linkedSelectors(op).flatMap(target=>{
    const ids=target.members??[target.id];
    if(!ids.includes(object.id))return [];
    try{return EXT.semantic.resolve(ids.length===1?target:{id:object.id},objs,$('#board'),false).boxes;}catch{return [];}
  }));
}
function linkedPanNow(object){
  if(object.tracePan!=null)return object.tracePan;
  if(object.userPan!=null)return object.userPan;
  let pan=linkedPanRange(object)[1];
  const at=linkedAt();
  if(!at||objs.get(object.id)!==object)return pan;
  for(const entry of semanticWindows){
    const span=entry.endMs-entry.startMs,lead=REDUCED_MOTION?0:SEMANTIC_LEAD_MS,since=linkedElapsed(entry,at);
    if(!(since>=-lead&&since<span+lead))continue;
    const named=linkedNamed(entry.op,object);
    if(!named)continue;
    const near=since<0?(since+lead)/lead:since<span?1:1-(since-span)/lead;
    const progress=Math.max(0,Math.min(1,since/semanticStrokeDuration(entry)));
    pan+=(linkedFocus(object,named,pan,progress)-pan)*guidedEase(near);
  }
  return pan;
}
function linkedSlide(object){
  const pan=linkedPanNow(object);
  if(Math.abs(pan-object.pan)<.05)return false;
  object.pan=pan;object.slide.setAttribute('transform',`translate(${-pan} 0)`);
  return true;
}
/** Marks on moved ink move with it. A line to it from other work is drawn to what shows. */
function linkedFollow(moved){
  const state=HOST_CLOCK?.clock.getState();
  for(const record of semanticRecords.values()){
    if(!record.ids.some(id=>moved(objs.get(id))))continue;
    if(record.room&&moved(record.room)){linkedCarry(record);continue;}
    try{semanticBuild(record,semanticGeometry(record.op,objs,$('#board'),false));}catch{record.outside=true;}
    const at=RECONSTRUCTING?record.restoreAt:null;
    semanticPaintAt(record,at?.time??(RECONSTRUCTING?Infinity:HOST_CLOCK?.clock.nowMs()??Infinity),at?.episodeId??(RECONSTRUCTING?null:state?.episodeId),false);
  }
}
function linkedCarry(record){
  const {room}=record,by=linkedShift(room)-record.roomShift;
  for(const {el,own} of record.paths)el.setAttribute('transform',`translate(${by} 0)${own?' '+own:''}`);
  // Beside the column that stays, a mark ends with its room.
  const side=room.table?.item.room.side,before=side==='left'?0:8,after=side==='right'?0:8;
  record.roomEdge.setAttribute('x',room.window.left+(room.dx||0)-before);record.roomEdge.setAttribute('width',room.window.width+before+after);
  const box=semanticInkBounds(record.g);
  record.box=linkedClip(room,box)??box;
}
const linkedBounds=guidedUpdateBounds;
guidedUpdateBounds=function(object){
  linkedPenShift=0;linkedPenPiece=object.table?object:null;
  if(object.table){linkedBounds(object);linkedPlacePiece(object);return;}
  const before=object.pan,moved=object.window&&linkedSlide(object);
  linkedBounds(object);
  if(!object.window)return;
  object.bb=linkedClip(object,object.bb)??{...object.bb,w:Math.min(object.bb.w,object.window.width)};
  if(!moved)return;
  linkedPenShift=object.pan-before;
  if(objs.get(object.id)===object)linkedFollow(item=>item===object);
};
/** Put every such equation and table where this moment wants it. */
function linkedSettle(){
  let moved=linkedSlideTables();
  for(const object of objs.values())if(object.window&&!object.table){const before=object.pan;guidedUpdateBounds(object);moved||=before!==object.pan;}
  linkedPenShift=0;
  if(moved&&(linkedSelection||linkedShown))linkedDrawTrace();
}
/** Is something bringing its part into view, or giving the view back? */
function linkedSliding(){
  const at=linkedAt();
  if(!at||!HOST_CLOCK||HOST_CLOCK.clock.getState().paused||![...objs.values()].some(object=>object.window))return false;
  const near=entry=>{const since=linkedElapsed(entry,at);return since>=-SEMANTIC_LEAD_MS&&since<entry.endMs-entry.startMs+SEMANTIC_LEAD_MS;};
  // A table also moves for a cell that is written, and nothing else would wake the page for that.
  const comes=moment=>{const since=linkedElapsed(moment,at);return since<0&&since>-Infinity;};
  return semanticWindows.some(near)||linkedRoomTables().some(({moments})=>moments.some(comes));
}
const linkedTick=semanticTick;
semanticTick=function(){
  if(!RECONSTRUCTING)linkedSettle();
  linkedTick();
  if(!semanticFrame&&!RECONSTRUCTING&&linkedSliding())semanticFrame=requestAnimationFrame(semanticTick);
};
const linkedStart=semanticStart;
semanticStart=function(...args){linkedSettle();return linkedStart(...args);};
const linkedReplay=semanticReplay;
semanticReplay=function(...args){linkedSettle();return linkedReplay(...args);};
/** The lesson goes on, so its own view does too. */
function linkedLetGo(){
  for(const object of [...objs.values(),...linkedRoomTables()])object.userPan=object.tracePan=null;
}
const linkedPlay=semanticPlaySentence;
semanticPlaySentence=function(episodeId,sentenceId,...rest){
  linkedNow={episodeId,sentenceId};
  linkedLetGo();linkedSettle();
  return linkedPlay(episodeId,sentenceId,...rest);
};
const linkedResume=semanticResumeAfterSeek;
semanticResumeAfterSeek=function(){if(!paused&&!RECONSTRUCTING){linkedLetGo();linkedSettle();}linkedResume();};
const linkedEffects=paintNativeEffects;
paintNativeEffects=function(){
  const at=linkedAt();
  // The same milliseconds come again in the next recording. This gesture does not.
  if(at)for(const [kind,effect] of nativeEffects)if(effect.sentenceId&&linkedElapsed(effect,at)===Infinity)nativeEffects.delete(kind);
  linkedEffects();
  const part=nativeEffects.get('laser')?.part;
  if(!part||!(part.members??[part.id]).some(id=>objs.get(id)?.window))return;
  // The student moved the pointed part out of its room: no dot on what stands beside it.
  try{if(semanticGeometry({op:'laser',part}).outside)$('#native-laser').setAttribute('visibility','hidden');}catch{/* The original call has reported it. */}
};

/* ───────── a table that is wider than the board ─────────
   Its ink is ordinary ink: a frame, lines and cells. It moves inside its own room, where the
   column that names its rows stays, or it stands in parts that show some of its ink once more.
   Which column shows follows from the cells that are written and named, and from the clock. */
const linkedTables=new Map();
const linkedRoomTables=()=>[...new Set(linkedTables.values())].filter(({item})=>item.room);
/**
 * The columns a selector names, without the first one, which always shows. A whole row or the
 * whole table names none. Words that are looked for in several cells name the cell they are in.
 */
function linkedColumnsOf(table,target,wordsOf){
  const {id,members,column,text,math}=target,ids=members??[id];
  const moves=c=>c!==undefined&&(c!==0||table.item.room?.scrollFirst);
  if(ids.includes(table.item.id))return moves(column)?[column]:[];
  const cells=ids.map(own=>table.cells.get(own)).filter(Boolean);
  if((text!==undefined||math!==undefined)&&cells.length>1){
    let left=target.occurrence??1;
    for(const cell of cells){
      left-=EXT.semantic.count(wordsOf(cell.id)??'',target);
      if(left<=0)return moves(cell.column)?[cell.column]:[];
    }
  }
  return [...new Set(cells.map(cell=>cell.column))].filter(moves);
}
function linkedPrepareTables(){
  linkedTables.clear();
  const prepared=[];
  HOST_EPISODES.forEach(({episodeId,program},from)=>{
    for(const item of program.boardView?.tables??[]){
      const table={item,from,cells:new Map(item.cells.map(cell=>[cell.id,cell])),repeats:new Map(),moments:[],pan:0,userPan:null,tracePan:null};
      for(const {id,dx,dy} of item.repeats??[])table.repeats.set(id,[...(table.repeats.get(id)??[]),{dx,dy}]);
      if(item.room){
        const {left,width,side,scrollFirst}=item.room,own=scrollFirst?0:item.columns[0].width,rest=item.columns.slice(scrollFirst?0:1);
        const fixed=side==='right'?left+width-own:left,moving=side==='right'?left:left+own,wide=width-own;
        // At rest the first column and its neighbours show. The table never moves past its own ends.
        const low=Math.min(0,...rest.map(column=>column.left-moving)),high=Math.max(0,...rest.map(column=>column.left+column.width-moving-wide));
        Object.assign(table,{fixed:{left:fixed,width:own},moving:{left:moving,width:wide},range:[low,high]});
      }
      for(const id of [item.id,...item.lines,...table.cells.keys()])linkedTables.set(episodeId+'\0'+id,table);
      prepared.push(table);
    }
  });
  // What the lesson writes in a cell or names of a table, in teaching order.
  const words=new Map(),wordsOf=id=>words.get(id);
  HOST_EPISODES.forEach((episode,index)=>{
    const {episodeId,program,timeline}=episode;
    const windows=new Map((timeline?.entries??[]).map(entry=>[entry.stepId+'\0'+entry.opIndex,entry]));
    for(const step of program.steps)step.ops.forEach((op,opIndex)=>{
      const sentenceId=HOST_STATE.whiteboardOpSentenceId(step,opIndex,timeline);
      if(op.op==='write')words.set(op.id,op.text);
      else if(op.op==='transform'&&(op.text??op.latex)!==undefined)words.set(op.target,op.text??`\\(${op.latex}\\)`);
      for(const table of prepared){
        const {item,cells,from}=table;
        if(index<from||!item.room)continue;
        // The cells of a complete table are written with it. One with a cue of its own comes later.
        const cue=JSON.stringify([sentenceId,op.cue?.text,op.cue?.occurrence]);
        if(index===from&&op.id===item.id)table.cue=cue;
        const named=op.op==='write'?[index===from&&cells.has(op.id)&&cue!==table.cue?{id:op.id}:null]
          : op.op==='transform'?[op.kind!=='geometric'&&cells.has(op.target)?{id:op.target}:null]
          : op.op==='mark'||op.op==='laser'&&op.part?linkedSelectors(op)
          : op.op==='laser'||op.op==='spotlight'?[{id:op.target}]:[];
        const columns=named.filter(Boolean).map(target=>linkedColumnsOf(table,target,wordsOf)).filter(list=>list.length);
        if(!columns.length)continue;
        const {startMs,endMs}=windows.get(step.id+'\0'+opIndex)??{startMs:0,endMs:0};
        table.moments.push({episodeId,sentenceId,startMs,endMs,columns});
      }
    });
  });
}
/** Where the table stands so that these columns show. The first list counts when not all fit. */
function linkedTableFocus({item,moving,range:[low,high]},lists,pan){
  const spanOf=columns=>{
    const own=columns.map(index=>item.columns[index]).filter(Boolean);
    return own.length?[Math.min(...own.map(({left})=>left)),Math.max(...own.map(({left,width})=>left+width))]:null;
  };
  const fits=span=>span&&span[1]-span[0]<=moving.width+1;
  const shown=[lists.flat(),lists[0],[lists[0][0]]].map(spanOf).find(fits)??spanOf([lists[0][0]]);
  if(!shown)return pan;
  const [from,to]=shown,left=moving.left+pan,right=left+moving.width;
  if(from>=left-1&&to<=right+1)return pan;
  // A column wider than its room is read from the side where the rows start.
  const next=to-from<=moving.width?(from+to)/2-moving.left-moving.width/2:item.room.side==='right'?to-moving.left-moving.width:from-moving.left;
  return Math.max(low,Math.min(high,next));
}
function linkedTablePan(table){
  if(table.tracePan!=null)return table.tracePan;
  if(table.userPan!=null)return table.userPan;
  let pan=0;
  const at=linkedAt(),lead=REDUCED_MOTION?0:SEMANTIC_LEAD_MS;
  if(at)for(const moment of table.moments){
    const since=linkedElapsed(moment,at);
    if(!(since>=-lead))continue;
    pan+=(linkedTableFocus(table,moment.columns,pan)-pan)*(since<0?guidedEase((since+lead)/lead):1);
  }
  return pan;
}
/** The board a piece is built for. The evidence builds the whole lesson once more, out of view. */
let linkedMap=objs;
const linkedModels=new WeakMap();
/** The table of a new piece. On another board than the shown one it stands where that board needs it. */
function linkedTableOf(id,episodeId){
  // A later scene can write new words in a cell of an earlier one.
  const table=linkedTables.get(episodeId+'\0'+id)??linkedMap.get(id)?.table;
  if(!table||linkedMap===objs||table.model)return table;
  const models=linkedModels.get(linkedMap)??new Map();linkedModels.set(linkedMap,models);
  if(!models.has(table))models.set(table,{...table,pan:0,model:true});
  return models.get(table);
}
/** Takes a new piece of a table into its room. The first column never moves, so it needs none. */
function linkedJoin(object,episodeId){
  const table=linkedTableOf(object.id,episodeId);
  if(!table)return;
  object.table=table;
  // Ink that comes after the table was moved already has the moved place.
  object.base=object.id===table.item.id?0:linkedMap.get(table.item.id)?.dx||0;
  object.natural={...object.bb};
  const cell=table.cells.get(object.id),copies=table.repeats.get(object.id);
  if(copies&&!table.model){
    const end=object.natural.y+object.natural.h+Math.max(...copies.map(({dy})=>dy))+3;
    if(RECONSTRUCTING)RECONSTRUCTING.height=Math.max(RECONSTRUCTING.height,end);else BOARD_HEIGHT=Math.max(BOARD_HEIGHT,end);
  }
  if(!table.item.room||(!table.item.room.scrollFirst&&cell?.column===0))return;
  const inside=({left,width},before,after)=>{
    const clip=mk('clipPath',{id:'linked-table'+(++clipN),clipPathUnits:'userSpaceOnUse'},defs);
    mk('rect',{x:left+object.base-before,y:-100000,width:width+before+after,height:300000},clip);
    return mk('g',{'clip-path':`url(#${clip.id})`},object.g);
  };
  const right=table.item.room.side==='right',core=mk('g',{id:'linked-core'+(++clipN)});
  core.append(...object.g.childNodes);
  object.pane=mk('g',{'data-linked-table':table.item.id},inside(table.moving,right?3:0,right?0:3));
  object.pane.append(core);
  // The frame and the lines also stand still, over the column that stays.
  if(!cell&&table.fixed.width)mk('use',{href:'#'+core.id},inside(table.fixed,3,3));
  object.slide=core;
  object.window={left:table.moving.left+object.base,width:table.moving.width};
  // The first piece says where the table stands. The others join it there.
  if(!table.model&&!linkedInRoom(table).length)table.pan=linkedTablePan(table);
  linkedPlacePiece(object);
}
const linkedInRoom=table=>[...objs.values()].filter(object=>object.table===table);
/** The whole ink of a piece where it stands now, also what its room does not show. */
function linkedPieceInk(object){
  const box=object.guidedPlan&&EXT.guided.bounds(object.guidedPlan)||object.natural;
  return {...box,x:box.x+linkedShift(object),y:box.y+(object.dy||0)};
}
/** What shows of a frame or a line, or of a cell. Null when its room does not show it. */
function linkedPieceBox(object){
  const {table}=object,ink=linkedPieceInk(object);
  if(!object.window)return ink;
  if(table.cells.has(object.id))return linkedClip(object,ink);
  const off=object.base+(object.dx||0),still={...ink,x:ink.x+object.pan},{left,width}=table.fixed;
  const x=Math.max(still.x,left+off-3),end=Math.min(still.x+still.w,left+off+width+3);
  const parts=[linkedClip(object,{...ink,x:ink.x-1,w:ink.w+2}),width&&end-x>=0?{...ink,x,w:end-x}:null].filter(Boolean);
  return parts.length?EXT.linked.union(parts):null;
}
function linkedPlacePiece(object){
  if(object.pane){object.pan=object.table.pan;object.pane.setAttribute('transform',`translate(${-object.pan} 0)`);}
  const ink=linkedPieceInk(object);
  let box=linkedPieceBox(object);
  if(!box){const {left,width}=object.window,edge=left+(object.dx||0);box={...ink,w:12,x:ink.x<edge?edge:edge+width-12};}
  object.bb=box;
  if(object.guidedCueBox&&object.ready)object.guidedCueBox={...box};
}
function linkedSlideTables(){
  let moved=false;
  for(const table of linkedRoomTables()){
    const pan=linkedTablePan(table);
    if(Math.abs(pan-table.pan)<.05)continue;
    table.pan=pan;moved=true;
    for(const object of linkedInRoom(table))linkedPlacePiece(object);
    linkedFollow(object=>object?.table===table);
  }
  return moved;
}
/**
 * Rows and columns of a table, from its own measures. In parts a row has one box in each. The
 * share of the frame in a selector is that of the main board, where the columns can be others.
 */
function linkedTableCells(object,{row,column}){
  const {item,pan}=object.table,{x,y,w,h}=object.spec,dx=object.dx||0,dy=object.dy||0;
  const rows=Math.round(h/item.rowHeight),down=(row??0)*item.rowHeight,high=row===undefined?h:item.rowHeight;
  if(row!==undefined&&row>=rows||column!==undefined&&!item.columns[column])throw new Error('Exact whiteboard target unavailable: logical table cell is missing');
  if(column!==undefined){
    const {left,top,width}=item.columns[column],still=!item.room||(!item.room.scrollFirst&&column===0);
    const box={x:left+dx-(still?0:pan),y:top+down+dy,w:width,h:high};
    return {boxes:[box],seen:still?[box]:[linkedClip(object,box)].filter(Boolean),still};
  }
  const boxes=item.room?[{x:item.room.left+dx,y:y+down+dy,w:item.room.width,h:high}]
    : [...new Set(item.columns.map(({top})=>top))].map(top=>({x:x+dx,y:top+down+dy,w,h:high}));
  return {boxes,seen:boxes,still:true};
}
/** The frame or a line, as it shows now. The frame of a table in parts stands around each of them. */
function linkedPieceMark(object){
  const {item}=object.table,box=linkedPieceBox(object);
  const boxes=!box?[]:item.room||object.id!==item.id?[box]
    : [...new Set(item.columns.map(({top})=>top))].map(top=>({...box,y:box.y+top-object.spec.y}));
  const traces=boxes.map(({x,y,w,h})=>({d:object.id===item.id?`M ${x} ${y} H ${x+w} V ${y+h} H ${x} Z`:`M ${x} ${y} L ${w>h?x+w:x} ${w>h?y:y+h}`}));
  return {boxes:boxes.length?boxes:[linkedPieceInk(object)],traces,seen:boxes,ids:[object.id]};
}
/** One selector on the board as it stands: all of its ink, and what shows of it. */
function linkedResolve(target,map=objs,board=$('#board'),ready=true){
  const ids=target.members??[target.id],all=ids.map(id=>map.get(id));
  if(!all.some(object=>object?.table)){
    const found=EXT.semantic.resolve(target,map,board,ready);
    return {...found,seen:linkedSeen(found.ids,found.boxes,map)};
  }
  const [first]=all,piece=object=>object?.table&&!object.table.cells.has(object.id);
  if(all.some(object=>piece(object)&&(ready&&object.ready===false||!object.g.isConnected)))throw new Error('Exact whiteboard target unavailable: the table is not visible');
  const exact=target.text!==undefined||target.math!==undefined;
  if(!exact&&ids.length===1&&first.table.item.id===first.id&&(target.row!==undefined||target.column!==undefined))return {...linkedTableCells(first,target),traces:[],ids};
  // Every piece by itself. The ink of a column that is out of view can lie under the one that stays.
  if(!Object.keys(target).some(key=>key!=='id'&&key!=='members')){
    const each=all.map((object,i)=>{
      if(piece(object))return linkedPieceMark(object);
      const found=EXT.semantic.resolve({id:ids[i]},map,board,ready);
      return {...found,seen:linkedSeen([ids[i]],found.boxes,map)};
    });
    return {ids,boxes:each.flatMap(({boxes})=>boxes),traces:each.flatMap(({traces})=>traces),seen:each.flatMap(({seen})=>seen)};
  }
  const tables=[...new Set(all.map(object=>object?.table))].filter(table=>table?.pan&&ids.length>1);
  const panes=tables.flatMap(table=>[...map.values()].filter(object=>object.table===table&&object.pane));
  const place=still=>{for(const {pane,pan} of panes)pane.setAttribute('transform',`translate(${still?0:-pan} 0)`);};
  // At rest no cell lies on another one, so each box is of the cell it stands in.
  place(true);
  let found;try{found=EXT.semantic.resolve(target,map,board,ready);}finally{place(false);}
  if(!panes.length)return {...found,seen:linkedSeen(found.ids,found.boxes,map)};
  const inside=({x,y,w,h},box)=>box.x+box.w/2>=x-2&&box.x+box.w/2<=x+w+2&&box.y+box.h/2>=y-2&&box.y+box.h/2<=y+h+2;
  const placed=found.boxes.map(box=>{
    const own=all.find(object=>{if(!object?.table)return false;const ink=linkedPieceInk(object);return inside({...ink,x:ink.x+(object.pan||0)},box);});
    const now=own?.window?{...box,x:box.x-own.pan}:box;
    return {box:now,seen:own?.window?linkedClip(own,now):now};
  });
  return {...found,boxes:placed.map(({box})=>box),seen:placed.flatMap(({seen})=>seen??[])};
}
/** Shows ink of a table once more over its later parts. It is a picture and never a target. */
function linkedRepeat(object){
  const offsets=object.table?.repeats.get(object.id);
  object.copies?.remove();object.copies=null;
  if(!offsets||object.ready===false)return;
  const ink=[...object.g.childNodes],copies=mk('g',{'aria-hidden':'true','pointer-events':'none'});
  for(const {dx,dy} of offsets)mk('g',{transform:`translate(${dx} ${dy})`},copies).append(...ink.map(node=>node.cloneNode(true)));
  for(const node of copies.querySelectorAll('*'))for(const {name} of [...node.attributes])
    if(name==='id'||name.startsWith('data-')&&name!=='data-wb-italic')node.removeAttribute(name);
  copies.setAttribute('data-linked-repeat',object.id);
  object.g.append(copies);object.copies=copies;
}
/** On a board that is only measured, a gesture finds its table where the lesson shows it. */
function linkedModelView(op,map){
  for(const table of new Set([...map.values()].map(object=>object.table))){
    if(!table?.model||!table.item.room)continue;
    const lists=linkedSelectors(op).map(target=>linkedColumnsOf(table,target,id=>map.get(id)?.spec.text)).filter(list=>list.length);
    if(!lists.length)continue;
    table.pan=linkedTableFocus(table,lists,table.pan);
    for(const object of map.values())if(object.table===table)linkedPlacePiece(object);
  }
}
/** The pen of a line or a cell that is written goes with it, and rests while its room hides it. */
let linkedWriting=null;
const linkedDriver=window.__wb.setClockDriver;
window.__wb.setClockDriver=(clock,scale,estimate)=>linkedDriver(clock,(window,...rest)=>({...scale(window,...rest),piece:window.piece}),estimate);
const linkedAnim=anim;
anim=function(ms,fn,tok,timing){
  // Several pieces can be drawn at once, so the pen asks which one moves it now.
  const piece=timing?.piece;
  return linkedAnim(ms,piece?k=>{linkedWriting=piece;try{fn(k);}finally{linkedWriting=null;}}:fn,tok,timing);
};
function linkedTablePen(object,x,y,color){
  const at=x+linkedShift(object),{room}=object.table.item,off=object.base+(object.dx||0);
  if(room&&(at<room.left+off-4||at>room.left+off+room.width+4))hidePen();else linkedPen(at,y+(object.dy||0),color);
}

/* ───────── content versions and their colour ───────── */
let linkedSourceOp=null;
function linkedAttach(object,source){
  const reference=source&&linkedOps.get(source),plan=object.guidedPlan;
  object.linked=reference?[{...reference,from:0,to:plan?.currentLimit??0}]:[];
  object.linkedTones=[];
  linkedOpenWindow(object,object.linked[0]);
  if(reference)linkedJoin(object,reference.episodeId);
}
const linkedBuild=build;
build=function(op,parent,step,hide,boardObjects=objs,source=op){
  const before=[linkedSourceOp,linkedMap];linkedSourceOp=source;linkedMap=boardObjects;
  try{
    const object=linkedBuild(op,parent,step,hide,boardObjects,source);
    if(!object.guidedPlan){linkedAttach(object,source);linkedTone(object,object.linked[0]);linkedShowTones(object);linkedRepeat(object);}
    return object;
  }finally{[linkedSourceOp,linkedMap]=before;}
};
function linkedRows(boxes){
  const rows=[];
  for(const box of [...boxes].sort((a,b)=>a.y-b.y||a.x-b.x)){
    const row=rows.find(item=>Math.min(item.y+item.h,box.y+box.h)-Math.max(item.y,box.y)>Math.min(item.h,box.h)*.35);
    if(row)Object.assign(row,EXT.linked.union([row,box]));else rows.push({x:box.x,y:box.y,w:box.w,h:box.h});
  }
  return rows;
}
function linkedNodeBoxes(nodes){
  const inverse=$('#board').getScreenCTM().inverse();
  return nodes.map(node=>{
    const rect=node.getBoundingClientRect();
    const a=new DOMPoint(rect.left,rect.top).matrixTransform(inverse),b=new DOMPoint(rect.right,rect.bottom).matrixTransform(inverse);
    return {x:a.x,y:a.y,w:b.x-a.x,h:b.y-a.y};
  }).filter(box=>box.w>0&&box.h>0);
}
/** Colour one content version. The caller has painted it in full, so its parts can be found. */
function linkedTone(object,range){
  const plan=object.guidedPlan;
  for(const item of (range&&linkedToneItems.get(linkedKey(range)))??[]){
    const tone=linkedToneFor(item.tone);
    const part=item.part&&(item.part.math!==undefined||item.part.text!==undefined)?item.part:null;
    if(!part&&range.from===0){
      if(plan)plan.owner.firstElementChild.style.color=tone.color;
      for(const text of object.texts)if(text.tagName.toLowerCase()==='text')text.setAttribute('fill',tone.color);
      for(const stroke of object.strokes){
        stroke.el.setAttribute('stroke',tone.color);stroke.col=tone.color;
        for(const head of stroke.heads)head.setAttribute('stroke',tone.color);
      }
      object.linkedTones.push({range,tone,box:null,lines:[]});
      continue;
    }
    let nodes=[],boxes=[];
    try{
      if(!part)nodes=EXT.guided.range(plan,range.from,range.to).elements;
      else if(part.math!==undefined)nodes=EXT.semantic.nodes(part,object);
      else boxes=EXT.semantic.resolve(part,new Map([[object.id,object]]),object.g.ownerSVGElement,false).boxes;
    }catch{continue;}
    for(const node of nodes)node.style.color=tone.color;
    if(nodes.length&&object.g.ownerSVGElement===$('#board'))boxes=linkedNodeBoxes(nodes);
    const rows=linkedRows(boxes),dx=linkedShift(object),dy=object.dy||0;
    // Handwriting has a tall line box. Its line stays clear of the vowel marks one line below.
    const under=row=>row.y+(nodes.length?row.h+2:row.h*.86);
    const lines=rows.map(row=>mk('path',{
      d:`M ${row.x-dx} ${under(row)-dy} H ${row.x+row.w-dx}`,fill:'none',stroke:tone.color,
      'stroke-width':2.6,'stroke-linecap':'round',visibility:'hidden','data-linked-tone':item.tone,
      ...(tone.dash?{'stroke-dasharray':tone.dash}:{}),
    },object.slide??object.g));
    if(rows.length)object.linkedTones.push({range,tone,box:EXT.linked.union(rows),dx,dy,lines});
  }
}
/** A line appears with its own part, never before it. */
function linkedShowTones(object){
  const plan=object.guidedPlan;
  for(const {range,lines} of object.linkedTones??[]){
    const shown=plan?.kind==='equation'?plan.count+1e-6>=range.to:object.ready!==false;
    for(const line of lines)line.setAttribute('visibility',shown?'visible':'hidden');
  }
}
const linkedInitialize=guidedInitialize;
guidedInitialize=function(object,hide){
  const plan=object.guidedPlan;
  linkedAttach(object,linkedSourceOp);
  EXT.guided.paint(plan,plan.currentLimit);
  linkedTone(object,object.linked[0]);
  linkedInitialize(object,hide);
  linkedShowTones(object);linkedRepeat(object);
  linkedPenPiece=null;
};
const linkedSetStage=guidedSetStage;
guidedSetStage=function(object,op,hide){
  const plan=object.guidedPlan;
  if(!linkedSetStage(object,op,hide))return false;
  const reference=linkedOps.get(op),count=plan.count;
  if(reference){
    linkedOpenWindow(object,reference);
    if(object.window){EXT.guided.paint(plan,plan.currentLimit);guidedUpdateBounds(object);object.guidedCueBox={...object.bb};}
    // A pending earlier stage was finished inside the call, so its end is this start.
    const range={...reference,from:object.guidedFrom??0,to:plan.currentLimit};
    object.linked.push(range);
    EXT.guided.paint(plan,plan.currentLimit);
    linkedTone(object,range);
    EXT.guided.paint(plan,count);
    if(object.window)guidedUpdateBounds(object);
  }
  linkedShowTones(object);
  return true;
};
const linkedFinish=guidedFinish;
guidedFinish=function(object){linkedFinish(object);linkedShowTones(object);linkedRepeat(object);};
const linkedReveal=reveal;
reveal=async function(object,tok,timing){
  if(object.pane)linkedSettle();
  await linkedReveal(object,tok,timing&&object.table?{...timing,piece:object}:timing);
  linkedShowTones(object);linkedRepeat(object);
};
function linkedToneOf(id,box){
  const object=objs.get(id),x=box.x+box.w/2,y=box.y+box.h/2;
  let found=null;
  for(const item of object?.linkedTones??[]){
    if(!item.box){found=item.tone;continue;}
    const dx=linkedShift(object)-item.dx,dy=(object.dy||0)-item.dy,{box:own}=item;
    if(x>=own.x+dx-2&&x<=own.x+own.w+dx+2&&y>=own.y+dy-2&&y<=own.y+own.h+dy+2)found=item.tone;
  }
  return found;
}

/* ───────── marks ───────── */
/**
 * Every other piece of ink a line should go around, in board units. A mark inside one moving
 * equation or table goes with it, so what stands above or below its room counts along all of it.
 * A line to a cell of one of `tables` has to cross the lines of that table.
 */
function linkedInkBoxes(map,own,room=null,tables=new Set()){
  // The rest of a line stays in the way when only a part of that line is meant.
  const rest=(box,item)=>{
    const w=Math.min(box.x+box.w,item.x+item.w)-Math.max(box.x,item.x),h=Math.min(box.y+box.h,item.y+item.h)-Math.max(box.y,item.y);
    if(w<=0||h<box.h*.4)return [box];
    return [{...box,w:item.x-box.x},{...box,x:item.x+item.w,w:box.x+box.w-item.x-item.w}].filter(part=>part.w>4);
  };
  const out=[],across=room&&linkedAcross(room);
  for(const object of map.values()){
    if(object.table){
      const {table}=object,cell=table.cells.has(object.id);
      if(!cell&&(tables.has(table)||room?.table===table))continue;
      const ink=linkedTableInk(object),along=room?.table===table;
      // The other cells of its own table move with the mark. The first column hides it.
      if(along){if(object.window)out.push(...ink);continue;}
      const seen=object.window&&cell?ink.flatMap(box=>linkedClip(object,box)??[]):ink;
      const all=[...seen,...(table.repeats.get(object.id)??[]).flatMap(({dx,dy})=>seen.map(box=>({...box,x:box.x+dx,y:box.y+dy})))];
      out.push(...(room?all.filter(box=>linkedClip(room,box)).map(box=>({...box,x:across.x,w:across.w})):all));
      continue;
    }
    const dx=object.dx||0,dy=object.dy||0,ink=[];
    if(object.guidedPlan)ink.push(...EXT.guided.ink(object.guidedPlan));
    else if(object.op==='image')ink.push({...object.bb});
    else{
      for(const text of object.texts){const b=text._bb;if(b)ink.push({x:b.x+dx,y:b.y+b.height*.15+dy,w:b.width,h:b.height*.7});}
      for(const stroke of object.strokes)for(let i=0;i<stroke.pts.length;i+=3)ink.push({x:stroke.pts[i].x-3+dx,y:stroke.pts[i].y-3+dy,w:6,h:6});
    }
    if(object===room){out.push(...ink);continue;}
    const seen=linkedSeen([object.id],ink,map);
    out.push(...(room?seen.filter(box=>linkedClip(room,box)).map(box=>({...box,x:across.x,w:across.w})):seen));
  }
  return own.reduce((boxes,item)=>boxes.flatMap(box=>rest(box,item)),out.filter(box=>box.w>0&&box.h>0));
}
/** Small boxes along the ink of a piece of a table. A frame and a line also stand over the column that stays. */
function linkedTableInk(object){
  const dy=object.dy||0,shift=linkedShift(object),{table}=object;
  if(object.guidedPlan)return EXT.guided.ink(object.guidedPlan).map(box=>({...box,x:box.x+shift,y:box.y+dy}));
  if(table.cells.has(object.id))return object.texts.flatMap(({_bb:b})=>b?[{x:b.x+shift,y:b.y+b.height*.15+dy,w:b.width,h:b.height*.7}]:[]);
  const points=object.strokes.flatMap(({pts})=>pts.filter((_,i)=>i%3===0)).map(({x,y})=>({x:x-3,y:y-3+dy,w:6,h:6}));
  if(!object.window)return points.map(box=>({...box,x:box.x+shift}));
  const {left,width}=table.fixed,dx=object.dx||0;
  return points.flatMap(box=>[
    ...(width&&box.x+6>=left+object.base&&box.x<=left+object.base+width?[{...box,x:box.x+dx}]:[]),
    ...(linkedClip(object,{...box,x:box.x+shift-1,w:8})?[{...box,x:box.x+shift}]:[]),
  ]);
}
/** All that moves in one room, from its first to its last ink. */
function linkedAcross(room){
  if(!room.table)return EXT.linked.union(EXT.guided.ink(room.guidedPlan));
  const own=room.table.item.columns.slice(room.table.item.room.scrollFirst?0:1),x=Math.min(...own.map(({left})=>left));
  return {x:x+room.base+linkedShift(room),y:0,w:Math.max(...own.map(({left,width})=>left+width))-x,h:0};
}
semanticGeometry=function(op,map=objs,board=$('#board'),ready=true){
  if(map!==objs)linkedModelView(op,map);
  const found=linkedSelectors(op).map(target=>linkedResolve(target,map,board,ready));
  const ids=[...new Set(found.flatMap(target=>target.ids))];
  // A row, a frame and a column that stays are marked as they show. They have no room to go along.
  const single=ids.length===1?map.get(ids[0]):null;
  const goes=single?.window&&(!single.table||single.table.cells.has(single.id)||found.every(target=>target.still===false));
  const room=goes?single:null;
  const tables=new Set(ids.map(id=>map.get(id)?.table).filter(Boolean));
  const seen=found.map(target=>({...target,boxes:target.seen}));
  const outside=room?seen.every(target=>!target.boxes.length):seen.some(target=>!target.boxes.length);
  // A mark inside one moving equation is measured whole, and its room clips it. A line to
  // other work goes to the part that shows.
  const all=room||outside?found:seen;
  // A column out of view can lie off the board. The edge of its room stands for it.
  const edge=target=>target.ids.some(id=>map.get(id)?.table)?linkedPlace(target.ids,target.boxes,target.seen,map).boxes:target.boxes;
  const extra={boxes:outside?found.flatMap(edge):seen.flatMap(target=>target.boxes),ids,room,outside};
  // A wrapped write has one ink box per line. Frame the whole sentence once so the
  // padding of adjacent frames cannot cross the letters. Keep exact parts and camera boxes.
  if(op.op==='mark'&&op.style==='box'&&single?.op==='write'&&!op.target.text&&!op.target.math&&all[0].boxes.length>1){
    return {target:{...all[0],boxes:[EXT.linked.union(all[0].boxes)]},to:null,...extra};
  }
  if(op.op!=='mark'||!['brace','distribution','arrow'].includes(op.style))return {target:all[0],to:null,...extra};
  const measured=()=>{
    const parts=all.map(target=>EXT.linked.union(target.boxes)),ink=linkedInkBoxes(map,parts,room,tables);
    // Inside a moving equation the way never depends on where that equation stands now.
    const by=room?linkedAcross(room).x-40:0;
    const at=box=>({...box,x:box.x-by});
    return {by,at,width:room?Infinity:BOARD_WIDTH,parts:parts.map(at),other:ink.map(at)};
  };
  const linkedPaths=()=>{
    const {by,at,width,parts:[first,...rest],other}=measured();
    let way;
    if(op.style==='brace')way=EXT.linked.brace([first,...rest],other,width);
    else if(op.style==='distribution')way=EXT.linked.distribution(first,rest,other,width);
    else{
      const [target,to]=all.map(item=>({...item,boxes:item.boxes.map(at)}));
      let straight=null;try{straight=EXT.semantic.paths(op,target,to);}catch{/* Parts that meet have no straight line. */}
      way=EXT.linked.arrow(straight,first,rest[0],other,width);
    }
    return by?way.paths.map(path=>({...path,transform:`translate(${by} 0)`})):way.paths;
  };
  const clear=paths=>{const {width,parts,other}=measured();return EXT.linked.clear(paths,[...other,...parts],width);};
  const target=op.style==='arrow'?{...all[0],linkedPaths}:{boxes:all.flatMap(item=>item.boxes),traces:[],ids,linkedPaths};
  return {target,to:op.style==='arrow'?all[1]:null,...extra,clear};
};
/** The teacher's lines that touch other work now. The planner asks before it accepts a board. */
window.__wb.blockedMarks=()=>[...semanticRecords.values()].filter(record=>{
  if(record.outside||!['brace','distribution','arrow'].includes(record.op.style))return false;
  return !semanticGeometry(record.op,objs,$('#board'),false).clear(record.paths.map(({el})=>({d:el.getAttribute('d')})));
}).map(({op})=>op.id);
semanticVisible=function(boxes){
  return boxes.every(b=>b.x>=-1&&b.x+b.w<=BOARD_WIDTH+1&&b.y>=VIEW_BAND.top-1&&b.y+b.h<=VIEW_BAND.top+VIEW_BAND.height+1);
};
const linkedSemanticBuild=semanticBuild;
semanticBuild=function(record,geometry){
  linkedSemanticBuild(record,geometry);
  record.room=geometry.room;record.outside=geometry.outside&&!geometry.room;
  if(record.room){
    if(!record.roomEdge?.isConnected){
      const clip=mk('clipPath',{id:'linked-mark'+(++clipN),clipPathUnits:'userSpaceOnUse'},defs);
      record.roomEdge=mk('rect',{y:-100000,height:300000},clip);
      record.g.setAttribute('clip-path',`url(#${clip.id})`);
    }
    record.roomShift=linkedShift(record.room);
    for(const path of record.paths)path.own=path.el.getAttribute('transform');
    linkedCarry(record);
  }
  // Red stays for a real cancellation. A mark on one branch has that branch's colour.
  const tones=new Set(geometry.boxes.map(box=>geometry.ids.map(id=>linkedToneOf(id,box)).find(Boolean)??null));
  const own=tones.size===1?[...tones][0]:null;
  record.linkedTone=record.op.style==='cancel'
    ? {name:'red',color:COLORS.red}
    : own??(linkedBranches?{name:'ink',color:COLORS.ink}:{name:'blue',color:COLORS.blue});
  for(const {el} of record.paths)el.setAttribute('stroke',record.linkedTone.color);
};
const linkedSemanticPaint=semanticPaint;
semanticPaint=function(record,progress,opacity,movePen){linkedSemanticPaint(record,progress,record.outside?0:opacity,movePen&&!record.outside);};
let linkedPenColor=null;
/** The piece of a table that is written symbol by symbol now, and whether the media clock moves the pen. */
let linkedPenPiece=null,linkedGesture=false;
const linkedPen=pen;
pen=function(x,y,color){
  const piece=linkedGesture?linkedPenPiece:linkedWriting;
  if(piece)linkedTablePen(piece,x,y,linkedPenColor??color);
  else linkedPen(x-linkedPenShift,y,linkedPenColor??color);
};
const linkedPaintAt=semanticPaintAt;
semanticPaintAt=function(record,now,activeEpisode,movePen){
  linkedPenColor=record.linkedTone?.color??null;linkedPenPiece=null;linkedGesture=true;
  // A mark of an earlier recording is drawn and over, whatever this recording's clock says.
  const {episodeId,window}=record,at=window.sentenceId&&activeEpisode===episodeId&&!RECONSTRUCTING?linkedAt():null;
  if(at&&linkedElapsed({episodeId,...window},at)===Infinity)now=Infinity;
  try{linkedPaintAt(record,now,activeEpisode,movePen);}finally{linkedPenColor=null;linkedGesture=false;}
};
const linkedGuidedTick=guidedTick;
guidedTick=function(state,now){
  const writing=[...guidedRecords.values()].filter(record=>record.episodeId===state.episodeId);
  const object=writing.length===1?writing[0].object:null,range=object?.linked?.at(-1);
  linkedPenColor=object?.linkedTones?.find(item=>item.range===range&&(!item.box||range.from>0))?.tone.color??null;
  linkedGesture=true;
  try{linkedGuidedTick(state,now);}finally{linkedPenColor=null;linkedPenPiece=null;linkedPenShift=0;linkedGesture=false;}
};
const linkedApproach=guidedMarkApproach;
guidedMarkApproach=function(record,elapsed){
  const known=record.guidedApproach,motion=linkedApproach(record,elapsed),start=record.guidedApproach;
  if(known||!start||start.x<=BOARD_WIDTH-8)return motion;
  start.x=BOARD_WIDTH-8;
  return linkedApproach(record,elapsed);
};
const linkedState=semanticState;
semanticState=function(){
  return linkedState().map(item=>({...item,color:semanticRecords.get(item.id)?.linkedTone?.name??item.color}));
};

/* ───────── the student's trace: which earlier work a visible part came from ───────── */
let linkedSelection=null,linkedShown=null,linkedLook=null;
function linkedText(object){
  const spans=[...object.g.querySelectorAll('[data-wb-inline-kind]')];
  const symbols=root=>[...root.querySelectorAll('math')].map(math=>EXT.semantic.text(math)).join(' ');
  if(spans.length)return spans.map(span=>span.dataset.wbInlineKind==='math'?symbols(span):span.textContent).join('');
  if(object.guidedPlan)return symbols(object.g);
  if(object.op==='write')return object.spec.text;
  return object.texts.map(text=>text.textContent).join(' ');
}
/** The words of the named cells of a table. */
function linkedCells(object,{row,column}){
  if(row===undefined&&column===undefined)return null;
  if(object.table?.item.id===object.id)return object.table.item.cells
    .filter(cell=>(row===undefined||cell.row===row)&&(column===undefined||cell.column===column)&&objs.get(cell.id)?.ready!==false&&objs.has(cell.id))
    .sort((a,b)=>a.row-b.row||a.column-b.column).map(({id})=>linkedText(objs.get(id))).join(' ');
  if(object.op!=='table')return null;
  return [...object.g.querySelectorAll('text[data-wb-cell-row]')].filter(cell=>
    (row===undefined||Number(cell.dataset.wbCellRow)===row)&&(column===undefined||Number(cell.dataset.wbCellCol)===column),
  ).map(cell=>cell.textContent).join(' ');
}
const linkedLabel=text=>String(text??'').replace(/\s+/gu,' ').trim().slice(0,160);
/** The visible ink of one content version, or nothing while it is still being written. */
function linkedPart(object,range){
  if(!object.g.isConnected)return {boxes:[],text:''};
  if(object.guidedPlan?.kind==='equation'){
    const {boxes,elements}=EXT.guided.range(object.guidedPlan,range.from,range.to);
    if(!boxes.length)return {boxes,text:''};
    const math=object.g.querySelector('math');
    return {boxes,text:EXT.semantic.text(math,leaf=>elements.some(node=>node===leaf||node.contains(leaf)||leaf.contains(node)))};
  }
  if(object.ready===false)return {boxes:[],text:''};
  return {boxes:linkedResolve({id:object.id}).boxes,text:linkedText(object)};
}
function linkedItems(){
  const out=[];
  for(const object of objs.values())for(const range of object.linked??[]){
    const link=linkedLinks.get(linkedKey(range));
    if(!link)continue;
    let part;try{part=linkedPart(object,range);}catch{continue;}
    if(part.boxes.length)out.push({range,link,object,...linkedPlace([object.id],part.boxes),label:linkedLabel(part.text)});
  }
  return out;
}
function linkedPublic({range,boxes,label}){
  const box=EXT.linked.union(boxes);
  return {episodeId:range.episodeId,id:range.id,version:range.version,label,x:box.x,y:box.y,w:box.w,h:box.h};
}
/** The part under a point. Two equally plausible parts are both returned: the student picks. */
function linkedHit(items,x,y,reach){
  const near=items.filter(({away})=>!away).map(item=>{
    const box=EXT.linked.union(item.boxes);
    // A touch on ink that a table shows once more means the ink itself.
    const places=[{dx:0,dy:0},...(item.object.table?.repeats.get(item.object.id)??[])];
    const distance=Math.min(...places.map(({dx,dy})=>Math.hypot(Math.max(box.x+dx-x,0,x-box.x-dx-box.w),Math.max(box.y+dy-y,0,y-box.y-dy-box.h))));
    return {item,distance,area:box.w*box.h};
  }).filter(({distance})=>distance<=reach).sort((a,b)=>a.distance-b.distance||a.area-b.area);
  if(near.length<2)return near.map(({item})=>item);
  const [first,second]=near;
  if(first.distance===0){
    if(second.distance>0||first.area<=second.area*.6)return [first.item];
    return near.filter(({distance,area})=>distance===0&&area<first.area/.6).map(({item})=>item);
  }
  const slack=Math.max(6,reach*.3);
  return near.filter(({distance})=>distance-first.distance<=slack).map(({item})=>item);
}
/** One line can be written in several parts. This is the version that wrote the named part. */
function linkedWrittenBy(target,version,episodeId){
  const object=objs.get(target.id),plan=object?.guidedPlan;
  if(plan?.kind!=='equation'||target.math===undefined||target.members||version<2)return version;
  const nodes=EXT.semantic.nodes(target,object);
  const by=object.linked.filter(range=>range.episodeId===episodeId&&range.version<=version
    &&EXT.guided.range(plan,range.from,range.to).elements.some(own=>nodes.some(node=>node.contains(own)||own.contains(node))));
  return by.at(-1)?.version??version;
}
const linkedPlaceOf=target=>{const {ids,boxes,seen}=linkedResolve(target);return linkedPlace(ids,boxes,seen);};
function linkedSource({target:stored,versions},episodeId){
  // A part named without a count was the only one of its line. A line grows at its end, so an
  // equal part that came later is never the first.
  const target=stored.math===undefined&&stored.text===undefined?stored:{...stored,occurrence:stored.occurrence??1};
  const ids=target.members??[target.id];
  const live=ids.every((id,i)=>{
    const object=objs.get(id);
    if(!object||object.ready===false)return false;
    if(versions[i]===0)return object.linked?.at(-1)?.episodeId!==episodeId;
    return !!object.linked?.some(range=>range.episodeId===episodeId&&range.version===versions[i]);
  });
  let selector=target.text;
  // linked-board-2:begin
  // An authored slice can outlive its object. Follow the episode that supplied the link.
  if(semanticEpisode(episodeId)?.program.boardRevision===2&&target.math!==undefined){
    const data=document.documentElement.dataset;
    data.wbTraceRevision='2';
    try{selector=EXT.semantic.latex(target.math,document);}catch{selector='';}
    finally{delete data.wbTraceRevision;}
  }else
  // linked-board-2:end
  if(target.math!==undefined)try{selector=EXT.semantic.latex(target.math,document);}catch{selector='';}
  const none={id:target.id,ids,target,version:versions[0],label:linkedLabel(selector),live:false,ink:[],boxes:[],away:false};
  if(!live)return none;
  const exact=Object.keys(target).some(key=>key!=='id');
  try{
    if(exact)return {...none,live:true,version:linkedWrittenBy(target,versions[0],episodeId),...linkedPlaceOf(target),label:linkedLabel(selector??linkedCells(objs.get(ids[0]),target)??ids.map(id=>linkedText(objs.get(id))).join(' '))};
    const object=objs.get(target.id),range=object.linked.find(item=>item.version===versions[0]&&item.episodeId===episodeId);
    // An equation can have grown since. Its source is the work as it was then.
    const part=linkedPart(object,{from:0,to:range?.to??object.linked.at(-1)?.to??0});
    return part.boxes.length?{...none,live:true,...linkedPlace(ids,part.boxes),label:linkedLabel(part.text)}:none;
  }catch{return none;}
}
/** What the student asked about, as the board shows it now. */
function linkedTraced(){
  if(linkedShown){
    // The same exact part the trace names, on the board as it was.
    const {episodeId,source}=linkedShown,shown=linkedSource(source,episodeId);
    return shown.live&&shown.boxes.length?{shown:{...shown,range:{episodeId,id:shown.id,version:shown.version}}}:null;
  }
  const item=linkedSelection&&linkedItems().find(({range})=>linkedKey(range)===linkedSelection);
  return item?{item,sources:item.link.sources.map(source=>linkedSource(source,item.range.episodeId))}:null;
}
/** Bring it into the rooms it stands in. What does not fit together shows the asked part first. */
function linkedAim(){
  const found=linkedTraced();
  const parts=!found?[]:found.shown?[found.shown]:[{ids:[found.item.object.id],ink:found.item.ink},...found.sources];
  // The source the student chose comes first.
  if(found?.sources?.[linkedLook])parts.unshift(found.sources[linkedLook]);
  for(const table of linkedRoomTables()){
    const lists=parts.filter(({ink})=>ink.length).map(({ids,target})=>linkedColumnsOf(table,target??{id:ids[0]},id=>objs.get(id)?.spec.text)).filter(list=>list.length);
    table.tracePan=lists.length?linkedTableFocus(table,lists,table.pan):null;
  }
  for(const object of objs.values()){
    if(!object.window||object.table)continue;
    const spans=parts.filter(({ids})=>ids.includes(object.id)).map(({ids,ink})=>
      linkedSpan(object,ids.length===1?ink:linkedPart(object,{from:0,to:object.guidedPlan.currentLimit}).boxes)).filter(Boolean);
    const all=[Math.min(...spans.map(span=>span[0])),Math.max(...spans.map(span=>span[1]))];
    object.tracePan=spans.length?linkedFocus(object,all[1]-all[0]<=object.window.width?all:spans[0],object.pan):null;
  }
  linkedSettle();
}
function linkedDrawTrace(){
  const layer=$('#linked-trace');layer.replaceChildren();
  const found=RECONSTRUCTING?null:linkedTraced();
  if(!found)return null;
  const named=found.shown??found.item,box=EXT.linked.union(named.boxes);
  const tone=(named.ids??[named.object.id]).map(id=>linkedToneOf(id,box)).find(Boolean)??LINKED_BRANCHES[0];
  const around=({boxes,away},style)=>{if(!away)for(const {x,y,w,h} of linkedRows(boxes))mk('rect',{x:x-7,y:y-5,width:w+14,height:h+10,rx:9,fill:tone.color,stroke:tone.color,'stroke-width':3,...style},layer);};
  // A solid frame is where the work came from. A dashed frame is what it became.
  const from={'fill-opacity':.13,'data-trace':'source'};
  if(found.shown){around(found.shown,from);return found;}
  const {item,sources}=found;
  for(const source of sources)around(source,from);
  around(item,{'fill-opacity':.07,'stroke-dasharray':'9 6','data-trace':'result'});
  for(const source of sources){
    if(!source.boxes.length||source.away||item.away)continue;
    const start=EXT.linked.union(source.boxes),tables=new Set([item.object.id,...source.ids].map(id=>objs.get(id)?.table).filter(Boolean));
    const {paths:[line,head],clear}=EXT.linked.route(start,box,linkedInkBoxes(objs,[start,box],null,tables),BOARD_WIDTH);
    // Without a free way the two frames say it. A line over other work would not.
    if(!clear)continue;
    const style={fill:'none',stroke:tone.color,'stroke-width':3.4,'stroke-linecap':'round','stroke-linejoin':'round'};
    mk('path',{d:line.d,...style,'stroke-dasharray':'2 9','data-trace':'path'},layer);
    mk('path',{d:head.d,...style},layer);
  }
  return found;
}
/** Nothing is drawn now. A recording that ended by itself sends no pause, so its last moment counts too. */
function linkedStill(){
  const state=HOST_CLOCK?.clock.getState();
  if(!state?.hasReading||paused)return true;
  // Only of this recording. The others have clocks of their own.
  const at=linkedAt(),runOf=id=>linkedSentences.get(state.episodeId+'\0'+(id??''))?.run,run=runOf(at?.sentenceId);
  const ends=S.steps.filter(st=>st.episodeId===state.episodeId).flatMap(st=>st.ops.map((_,index)=>HOST_CLOCK.clock.getOpWindow(st.episodeId,st.id,index))).filter(window=>window&&runOf(window.sentenceId)===run).map(({endMs})=>endMs);
  return state.episodeTimeMs>Math.max(0,...ends)+SEMANTIC_LEAD_MS;
}
const linkedRoomAt=({x,y})=>[...objs.values()].find(item=>item.window&&!item.table&&x>=item.window.left+(item.dx||0)-12&&x<=item.window.left+(item.dx||0)+item.window.width+12&&y>=item.bb.y-24&&y<=item.bb.y+item.bb.h+24)
  // A table is moved from anywhere on it, also from the column that stays.
  ??linkedRoomTables().find(({item})=>{const frame=objs.get(item.id);return frame?.window&&x>=frame.bb.x-12&&x<=frame.bb.x+frame.bb.w+12&&y>=frame.bb.y-24&&y<=frame.bb.y+frame.bb.h+24;});
/** The student moves one equation or table along its own room, while the lesson is still. */
function linkedPanBy({x,y,dx}){
  const object=linkedStill()&&linkedRoomAt({x,y});
  if(!object)return;
  const [low,high]=object.range??linkedPanRange(object);
  object.tracePan=null;object.userPan=Math.max(low,Math.min(high,object.pan+dx));
  linkedSettle();
}
// Usually the host has the touches and asks with `pan`. On a board with a widget they come here.
let linkedDrag=null;
$('#board').addEventListener('pointerdown',event=>{
  const at=new DOMPoint(event.clientX,event.clientY).matrixTransform($('#board').getScreenCTM().inverse());
  linkedDrag=linkedRoomAt(at)&&{id:event.pointerId,x:at.x,y:at.y,from:event.clientX,top:event.clientY,on:false};
});
addEventListener('pointermove',event=>{
  const drag=linkedDrag;
  if(!drag||event.pointerId!==drag.id)return;
  const dx=drag.from-event.clientX;
  if(!drag.on){
    const dy=event.clientY-drag.top;
    if(Math.hypot(dx,dy)<=6)return;
    if(Math.abs(dx)<=Math.abs(dy)){linkedDrag=null;return;}
    drag.on=true;
  }
  drag.from=event.clientX;
  linkedPanBy({x:drag.x,y:drag.y,dx:dx/$('#board').getScreenCTM().a});
});
for(const name of ['pointerup','pointercancel'])addEventListener(name,event=>{if(linkedDrag?.id===event.pointerId)linkedDrag=null;});
function linkedTrace(request){
  if(request.action==='pan'){linkedPanBy(request);return {items:linkedItems().map(linkedPublic)};}
  if(request.action==='look'){
    if(linkedSelection===linkedKey(request)){linkedLook=request.index;linkedAim();linkedDrawTrace();}
    return {items:linkedItems().map(linkedPublic)};
  }
  linkedShown=linkedLook=null;
  if(request.action==='clear'){linkedSelection=null;linkedAim();linkedDrawTrace();return {items:[]};}
  if(request.action==='show'){
    linkedSelection=null;linkedShown={episodeId:request.episodeId,source:request.source};
    linkedAim();
    const shown=linkedDrawTrace()?.shown;
    // An earlier episode's work has no version here, so it is framed and not named.
    return {items:shown?.range.version?[linkedPublic(shown)]:[]};
  }
  const items=linkedItems();
  if(request.action==='list')return {items:items.map(linkedPublic)};
  const found=request.action==='select'
    ? items.filter(({range})=>linkedKey(range)===linkedKey(request))
    : linkedHit(items,request.x,request.y,request.reach);
  if(found.length!==1){linkedSelection=null;linkedAim();linkedDrawTrace();return {items:found.map(linkedPublic)};}
  linkedSelection=linkedKey(found[0].range);
  linkedAim();
  const drawn=linkedDrawTrace();
  if(!drawn)return {items:[]};
  const {item,sources}=drawn;
  const shown=linkedPublic(item);
  // A source that is still on the board says where, so the host can bring it into view.
  return {items:[shown],selection:{...shown,sources:sources.map(({id,version,label,live,boxes})=>({
    id,version,label,live,...(live&&boxes.length?EXT.linked.union(boxes):{}),
  }))}};
}
const linkedRefresh=semanticRefresh;
semanticRefresh=function(changed){
  // A moved piece of a table takes its box along. Its room goes with it.
  for(const id of changed){const object=objs.get(id);if(object?.table)linkedPlacePiece(object);}
  linkedRefresh(changed);
  if(linkedSelection||linkedShown)linkedDrawTrace();
};
// A sentence that is cut off by a jump switches the instant drawing off when it ends. That can be
// in the middle of the rebuild, and the next piece would then wait for a clock that stands still.
const linkedDoOp=doOp;
doOp=function(...args){if(RECONSTRUCTING)INSTANT=true;return linkedDoOp(...args);};
const linkedReconstruct=reconstructPrefix;
reconstructPrefix=async function(boundary,keepPrevious,preciseAt=null){
  linkedMoment=preciseAt;linkedWriting=null;
  linkedNow={episodeId:boundary.episode.episodeId,sentenceId:S.steps[boundary.stepIndex]?.sentences?.[boundary.sentenceIndex]?.id??null};
  for(const table of linkedRoomTables())table.userPan=table.tracePan=null;
  try{await linkedReconstruct(boundary,keepPrevious,preciseAt);}finally{linkedMoment=null;INSTANT=false;}
  linkedAim();linkedDrawTrace();
};
window.__wb.setView=setView;
// linked-board-2:begin
/* ───────── the pen on words that run from the right ───────── */
// Its body lies right of the nib, on what was just written. There it is mirrored about the nib, so
// the words stay in sight. The words decide, not the last symbol: a number or a formula inside them
// never turns the pen over. Each stroke asks again, so a new line, a cell or a seek starts clean.
// A seek rebuilds predecessor ink while another episode owns the clock. Classify
// each write under its author's revision and language, even on a mixed board.
const linked2Build=build;
build=function(op,parent,step,...rest){
  const program=semanticEpisode(S?.steps[step-1]?.episodeId)?.program;
  const revised=program?.boardRevision===2;
  const data=document.documentElement.dataset,prior=data.wbItemRows;
  const arabic=revised&&/^ar(?:-|$)/i.test(program.lang);
  data.wbItemRows=arabic?(op.op==='write'&&EXT.itemRows(op.text)?'item':'rtl'):'';
  try{
    const object=linked2Build(op,parent,step,...rest);
    if(revised)object.g.setAttribute('data-wb-revision','2');
    return object;
  }finally{
    if(prior===undefined)delete data.wbItemRows;else data.wbItemRows=prior;
  }
};
let linked2Leftward=false;
const linked2Reveal=revealBoardRuns;
revealBoardRuns=function(text,k){linked2Leftward=text.getAttribute('direction')==='rtl';return linked2Reveal(text,k);};
const linked2Paint=EXT.guided.paint;
EXT.guided.paint=function(plan,count){
  const point=linked2Paint(plan,count);
  linked2Leftward=!!point&&plan.kind==='inline'&&plan.owner.firstElementChild?.dataset.wbInlineDirection==='rtl';
  return point;
};
const linked2Pen=guidedPenDraw;
guidedPenDraw=function(x,y,color){
  linked2Pen(x,y,color);
  const node=$('#pen');
  if(linked2Leftward&&semanticEpisode(HOST_CLOCK?.clock.getState()?.episodeId)?.program.boardRevision===2)node.setAttribute('transform',node.getAttribute('transform').replace(/scale\(([^)]+)\)/,'scale(-$1 $1)'));
  linked2Leftward=false;
};
// linked-board-2:end
