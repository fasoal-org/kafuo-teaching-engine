import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { getRuntimeDocument } from '../scripts/build-document.mjs';
import { parseWhiteboardHostMessage, parseWhiteboardRuntimeMessage, type WhiteboardBridgeEpisode, type WhiteboardBridgeOp, type WhiteboardBridgeMark } from '../src/host-protocol';

const envelope={channel:'kafuo-whiteboard',v:1};
const cue=(sentenceId='marks')=>({sentenceId,text:'هنا'});
const mark=(id:string,target:WhiteboardBridgeMark['target'],style:WhiteboardBridgeMark['style']='underline'):WhiteboardBridgeMark=>({op:'mark',id,target,style,persistence:'persistent',cue:cue()});
const write:WhiteboardBridgeOp={op:'write',id:'arabic',text:'سِتَّة 6 وَسِتَّة 6',x:700,y:90,size:42,anchor:'middle',cue:cue('ink')};
const equation:WhiteboardBridgeOp={op:'equation',id:'eq',latex:'f(6)=6^2+\\frac{6}{2}+\\sqrt{6}+24',x:200,y:220,size:52,anchor:'start',cue:cue('ink')};
const table:WhiteboardBridgeOp={op:'table',id:'table',rows:[['اسم','قيمة'],['س','6']],x:120,y:370,size:38,cue:cue('ink')};
const path:WhiteboardBridgeOp={op:'path',id:'curve',d:'M100 580 Q200 470 300 580',cue:cue('ink')};
const ops:WhiteboardBridgeOp[]=[write,equation,table,path,
 mark('mathSecond',{id:'eq',math:'6',occurrence:2},'double_underline'),
 mark('arabicSecond',{id:'arabic',text:'ستة',occurrence:2},'circle'),
 mark('rtlCell',{id:'table',row:1,column:0},'box'),
 mark('trace',{id:'curve'},'trace'),
 {op:'transform',target:'eq',kind:'geometric',dx:100,dy:0,cue:cue('move')},
 {op:'erase',ids:['mathSecond'],cue:cue('erase')},
];
const starts=[0,50,100,150,1000,1600,2200,2800,3500,4200];
const ends=[120,170,220,270,1400,2000,2600,3200,3900,4500];
const episode:WhiteboardBridgeEpisode={episodeId:'ep',program:{episodeId:'ep',title:'Offline fixture',lang:'ar-SA',penGestures:true,steps:[{id:'step',title:'Test',say:'هنا',sentences:['ink','marks','move','erase'].map(id=>({id,text:'هنا'})),ops}]},timeline:{entries:ops.map((op,opIndex)=>({kind:'op',stepId:'step',opIndex,sentenceId:op.cue!.sentenceId,startMs:starts[opIndex]!,endMs:ends[opIndex]!}))}};
function load(episodes:WhiteboardBridgeEpisode[]){return parseWhiteboardHostMessage({...envelope,kind:'load',episodes});}

describe('semantic mark bridge and renderer',()=>{
  it('validates strict saved semantic selectors and preserves engine-only metadata',()=>{
    expect(load([episode])).toMatchObject({episodes:[{program:{penGestures:true,steps:[{ops}]}}]});
    const invalid=(operation:unknown)=>load([{...episode,program:{...episode.program,steps:[{...episode.program.steps[0]!,ops:[operation] as WhiteboardBridgeOp[]}]}}]);
    expect(invalid({...mark('x',{id:'eq',math:'6'}),to:{id:'eq'}})).toBeNull();
    expect(invalid({...mark('x',{id:'eq'},'cancel')})).toBeNull();
    expect(invalid({...mark('x',{id:'eq'},'cancel'),sourceStep:'book-step'})).not.toBeNull();
    expect(invalid({...mark('x',{id:'eq',math:'6',occurrence:0})})).toBeNull();
    expect(invalid({...mark('x',{id:'eq',math:'6',text:'6'})})).toBeNull();
    expect(invalid({...mark('x',{id:'page',region:'missing'})})).toBeNull();
    expect(invalid({...mark('x',{id:'page',region:'R',area:{x:.1,y:.2,w:.3,h:.4},path:[{x:.1,y:.2},{x:.4,y:.6}]},'trace')})).not.toBeNull();
    expect(invalid({...mark('x',{id:'page',region:'R',area:{x:.9,y:.2,w:.3,h:.4}})})).toBeNull();
    expect(invalid({...mark('x',{id:'table',members:['a','a'],row:0})})).toBeNull();
    expect(invalid({...mark('x',{id:'eq',math:'6'}),pixels:99})).toBeNull();
    expect(invalid({op:'laser',target:'eq',part:{id:'other',math:'6'},cue:cue()})).toBeNull();
    expect(invalid({op:'laser',target:'eq',part:{id:'eq',math:'6'},cue:cue()})).not.toBeNull();
  });

  it('accepts completed persistent marks without cues and a precise seek while retaining strict active marks',()=>{
    const previous={...episode,episodeId:'previous',program:{...episode.program,episodeId:'previous',steps:[{...episode.program.steps[0]!,ops:[write,{...mark('persist',{id:'arabic'}),cue:undefined}]}]},timeline:undefined};
    expect(load([previous,episode])).not.toBeNull();
    expect(load([previous])).toBeNull();
    expect(load([{...previous,program:{...previous.program,steps:[{...previous.program.steps[0]!,ops:[{...mark('temp',{id:'arabic'}),cue:undefined,persistence:'temporary'}]}]}},episode])).toBeNull();
    expect(parseWhiteboardHostMessage({...envelope,kind:'seek',episodeId:'ep',sentenceId:'marks',episodeTimeMs:1200})).toMatchObject({episodeTimeMs:1200});
    expect(parseWhiteboardHostMessage({...envelope,kind:'seek',episodeId:'ep',sentenceId:'marks',episodeTimeMs:-1})).toBeNull();
  });

  it('validates precise preflight camera measurements and historical cues',()=>{
    const common={...envelope,kind:'camera-cue',episodeId:'ep',stepId:'step',opIndex:3,requestId:'scope',height:1600,boxes:[{id:'eq',x:100,y:200,w:300,h:50}]};
    expect(parseWhiteboardRuntimeMessage(common)).toEqual(common);
    expect(parseWhiteboardRuntimeMessage({...common,phase:'after'})).toMatchObject({phase:'after'});
    expect(parseWhiteboardRuntimeMessage({...common,phase:'before',targetBoxes:[{id:'exact_0',x:120,y:210,w:20,h:30}]})).toMatchObject({phase:'before',targetBoxes:[{id:'exact_0',x:120,y:210,w:20,h:30}]});
    expect(parseWhiteboardRuntimeMessage({...common,phase:'before'})).toBeNull();
    expect(parseWhiteboardRuntimeMessage({...common,phase:'after',targetBoxes:[]})).toBeNull();
  });

  it.runIf(process.env.WHITEBOARD_MARKS_BROWSER==='1')('restores partial exact MathML strokes, follows transforms, Arabic graphemes, logical RTL cells and real SVG paths',async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try{
      const page=await browser.newPage({viewport:{width:1600,height:900}});
      await page.setContent(getRuntimeDocument('semantic-marks',true,true,true).html);
      await page.evaluate(async (fixture)=>{const runtime=(window as never as {__wb:any}).__wb;await runtime.loadEpisodes([fixture]);runtime.setPaused(true);await runtime.seekTo(fixture.episodeId,'marks',1200);},episode);
      const first=await page.evaluate(()=>({progress:Number(document.querySelector<SVGGElement>('[data-semantic-mark="mathSecond"]')?.dataset.markProgress),paths:[...document.querySelectorAll<SVGPathElement>('[data-semantic-mark="mathSecond"] path')].map(el=>el.getAttribute('d')),future:document.querySelectorAll('[data-semantic-mark="arabicSecond"]').length}));
      expect(first.progress).toBeCloseTo(2/3,1);expect(first.paths).toHaveLength(2);expect(first.future).toBe(0);
      await page.evaluate(async()=>{await (window as never as {__wb:any}).__wb.seekTo('ep','move',4000);});
      const result=await page.evaluate(()=>{
        const runtime=(window as never as {__wb:any}).__wb;
        const group=(id:string)=>document.querySelector<SVGGElement>(`[data-semantic-mark="${id}"]`)!;
        const paths=[...group('mathSecond').querySelectorAll<SVGPathElement>('path')].map(el=>el.getAttribute('d'));
        const eq=document.querySelector('[data-id="eq"]')!;const math=[...eq.querySelectorAll('mn')].filter(node=>node.textContent==='6')[1]!;
        const actual=math.getBoundingClientRect();const root=document.querySelector<SVGSVGElement>('#board')!.getScreenCTM()!.inverse();const target=new DOMPoint(actual.x,actual.y).matrixTransform(root);
        const cell=document.querySelector<SVGTextElement>('[data-id="table"] text[data-wb-cell-row="1"][data-wb-cell-col="0"]')!;
        const trace=group('trace').querySelector('path')!;
        return {paths,arabic:group('arabicSecond').querySelectorAll('path').length,cellX:Number(cell.dataset.wbCellX),cellWidth:Number(cell.dataset.wbCellW),cellMark:group('rtlCell').querySelector('path')?.getAttribute('d'),trace:trace.getAttribute('d'),path:document.querySelector('[data-id="curve"] path')?.getAttribute('d'),targetX:target.x,state:runtime.getState()};
      });
      expect(result.arabic).toBeGreaterThan(0);expect(result.trace).toBe(result.path);
      expect(result.cellMark).toContain(String(result.cellX-7));expect(result.cellWidth).toBeGreaterThan(0);
      const start=Number(result.paths[0]!.split(' ')[1]);expect(start).toBeCloseTo(result.targetX-7,0);
      await page.evaluate(async()=>{await (window as never as {__wb:any}).__wb.seekTo('ep','erase',4600);});
      expect(await page.locator('[data-semantic-mark="mathSecond"]').count()).toBe(0);
      expect(await page.locator('[data-semantic-mark="trace"]').count()).toBe(1);
    }finally{await browser.close();}
  },30000);
  it.runIf(process.env.WHITEBOARD_MARKS_BROWSER==='1')('preflights an exact late-board target before live pen motion, freezes on pause, fades by window end, and restores camera after a far seek',async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try{
      const page=await browser.newPage({viewport:{width:1600,height:900}});
      await page.route('**/*',route=>route.abort());
      await page.setContent(getRuntimeDocument('semantic-marks',true,true,true).html);
      const target:WhiteboardBridgeOp={op:'equation',id:'late',latex:'6+24',x:300,y:1400,size:56,anchor:'start',cue:cue('ink')};
      const drawing:WhiteboardBridgeOp={...mark('late-mark',{id:'late',math:'6'},'double_underline'),persistence:'temporary'};
      const missing:WhiteboardBridgeOp=mark('missing',{id:'late',math:'2'});
      const fixture:WhiteboardBridgeEpisode={episodeId:'late',program:{episodeId:'late',title:'Offline camera fixture',lang:'ar-SA',penGestures:true,steps:[{id:'step',title:'Test',say:'هنا',sentences:[{id:'ink',text:'هنا'},{id:'marks',text:'هنا'}],ops:[target,drawing,missing]}]},timeline:{entries:[{kind:'op',stepId:'step',opIndex:0,sentenceId:'ink',startMs:0,endMs:250},{kind:'op',stepId:'step',opIndex:1,sentenceId:'marks',startMs:1000,endMs:1500},{kind:'op',stepId:'step',opIndex:2,sentenceId:'marks',startMs:1750,endMs:2050}]}};
      const live=await page.evaluate(async fixture=>{
        const runtime=(window as never as {__wb:any}).__wb;
        const events:{phase:string;wall:number;boxes:any[]}[]=[],errors:string[]=[];
        runtime.setSemanticErrorListener((error:string)=>errors.push(error));
        await runtime.loadEpisodes([fixture]);runtime.setPaused(true);await runtime.seekTo('late','marks',500);runtime.setView(0,500);
        runtime.setCameraCueListener((event:any)=>{events.push({phase:event.phase,wall:performance.now(),boxes:event.targetBoxes});if(event.phase==='before')runtime.setCameraView(Math.max(0,event.targetBoxes[0].y-100),500,false,()=>{});},128);
        runtime.setPaused(false);runtime.syncClock('late',500);
        const playing=runtime.playSentence('late','marks',false);
        const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
        let active:SVGGElement|null=null;
        const deadline=performance.now()+2000;
        while(!(active=document.querySelector<SVGGElement>('[data-semantic-mark="late-mark"]'))&&performance.now()<deadline)await wait(15);
        if(!active)throw new Error('camera did not precede the exact mark: '+errors.join(','));
        const firstWall=performance.now();await wait(80);runtime.setPaused(true);
        const progress=Number(active.dataset.markProgress);await wait(120);const paused=Number(active.dataset.markProgress);
        const penVisible=Array.from(active.querySelectorAll('path')).some(path=>path.hasAttribute('stroke-dashoffset'));
        runtime.setSpeed(1.5);runtime.setPaused(false);await playing;await wait(250);
        return {events,errors,firstWall,progress,paused,penVisible,temporaryGone:!document.querySelector('[data-semantic-mark="late-mark"]'),missingGone:!document.querySelector('[data-semantic-mark="missing"]'),view:runtime.view};
      },fixture);
      expect(live.events[0]?.phase).toBe('before');expect(live.events[0]?.wall).toBeLessThan(live.firstWall);
      expect(live.events[0]?.boxes[0].y).toBeGreaterThan(1300);
      expect(live.progress).toBeGreaterThan(0);expect(live.progress).toBeLessThan(1);expect(live.paused).toBeCloseTo(live.progress,8);
      expect(live.penVisible).toBe(true);expect(live.temporaryGone).toBe(true);expect(live.missingGone).toBe(true);
      expect(live.errors).toHaveLength(1);expect(live.errors[0]).toContain('occurrence');
      const restored=await page.evaluate(async()=>{const runtime=(window as never as {__wb:any}).__wb;runtime.setPaused(true);runtime.setCameraCueListener(null,128);await runtime.seekTo('late','marks',1200);runtime.setView(0,500);const events:any[]=[];runtime.setCameraCueListener((event:any)=>{events.push(event);if(event.phase==='before')runtime.setCameraView(event.targetBoxes[0].y-100,500,false,()=>{});},128);return {events,view:runtime.view,progress:Number(document.querySelector<SVGGElement>('[data-semantic-mark="late-mark"]')?.dataset.markProgress)};});
      expect(restored.events[0]?.phase).toBe('before');expect(restored.view.top).toBeGreaterThan(1000);expect(restored.progress).toBeGreaterThan(0);expect(restored.progress).toBeLessThan(1);
    }finally{await browser.close();}
  },30000);

  it.runIf(process.env.WHITEBOARD_MARKS_BROWSER==='1')('measures progressive cell and approved image-region paths, whole figure enclosure, arrows and persistent evidence without temporary ink',async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try{
      const page=await browser.newPage({viewport:{width:1600,height:900}});
      await page.route('**/*',route=>route.abort());
      await page.setContent(getRuntimeDocument('semantic-marks',true,true,true).html);
      const ink:WhiteboardBridgeOp[]=[
        {op:'rect',id:'frame',x:100,y:100,w:240,h:120,cue:cue('ink')},
        {op:'write',id:'value',text:'6',x:160,y:120,size:32,anchor:'middle',cue:cue('ink')},
        {op:'line',id:'leg1',x1:520,y1:100,x2:620,y2:100,cue:cue('ink')},
        {op:'line',id:'leg2',x1:620,y1:100,x2:620,y2:200,cue:cue('ink')},
        {op:'image',id:'image',src:'approved-raster',x:800,y:100,w:200,h:200,cue:cue('ink')},
        {op:'equation',id:'formula',latex:'\\frac{6}{2}+\\sqrt{6}+x^2',x:200,y:350,size:50,anchor:'start',cue:cue('ink')},
        mark('frameCell',{id:'logicalTable',members:['frame'],row:0,column:1,area:{x:0,y:0,w:.5,h:.5}},'box'),
        mark('cellText',{id:'logicalTable',members:['value'],row:0,column:1,text:'6'},'underline'),
        mark('wholeAngle',{id:'anglePart',members:['leg1','leg2']},'circle'),
        mark('approvedTrace',{id:'image',region:'edge',area:{x:.2,y:.2,w:.6,h:.6},path:[{x:.25,y:.25},{x:.75,y:.75}]},'trace'),
        {...mark('fraction',{id:'formula',math:'\\frac{6}{2}'},'cancel'),sourceStep:'verified-book-step'},
        {...mark('arrow',{id:'value',text:'6'},'arrow'),to:{id:'formula',math:'\\sqrt{6}'}},
        {...mark('temp',{id:'formula',math:'x^2'},'box'),persistence:'temporary'},
      ];
      const fixture:WhiteboardBridgeEpisode={episodeId:'blocks',program:{episodeId:'blocks',title:'Offline figure and image fixture',lang:'ar-SA',penGestures:true,steps:[{id:'step',title:'Test',say:'هنا',sentences:[{id:'ink',text:'هنا'},{id:'marks',text:'هنا'}],ops:ink}]},timeline:{entries:ink.map((op,opIndex)=>({kind:'op',stepId:'step',opIndex,sentenceId:op.cue!.sentenceId,startMs:opIndex*400,endMs:opIndex*400+300}))}};
      const observed=await page.evaluate(async({fixture,base64})=>{const runtime=(window as never as {__wb:any}).__wb;runtime.setRasterResolver(()=>({mime:'image/png',bytes:Uint8Array.from(atob(base64),c=>c.charCodeAt(0))}));await runtime.loadEpisodes([fixture]);runtime.setPaused(true);await runtime.seekTo('blocks','marks',fixture.timeline!.entries.at(-1)!.endMs+1);
        const group=(id:string)=>document.querySelector<SVGGElement>(`[data-semantic-mark="${id}"]`)!;
        return {trace:group('approvedTrace').querySelector('path')?.getAttribute('d'),anglePaths:group('wholeAngle').querySelectorAll('path').length,arrowPaths:group('arrow').querySelectorAll('path').length,cancel:group('fraction').querySelectorAll('path').length,cell:group('frameCell').querySelector('path')?.getAttribute('d'),temporary:document.querySelector('[data-semantic-mark="temp"]')!==null,evidence:runtime.collectEvidence('blocks')};
      },{fixture,base64:'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAYAAAB/qH1jAAAAEklEQVR4nGNIm3nmPzJmQBcAAHOJFlHqDeChAAAAAElFTkSuQmCC'});
      expect(observed.trace).toBe('M 850 175 L 950 225');
      expect(observed.anglePaths).toBe(1);expect(observed.arrowPaths).toBe(2);expect(observed.cancel).toBe(1);expect(observed.cell).toContain('M 93 93');expect(observed.temporary).toBe(false);
      expect(observed.evidence.lint.hard.filter((entry:any)=>entry.code==='EXACT_MARK_TARGET')).toEqual([]);
      const snapshot=observed.evidence.snapshots[0].state.objects;expect(snapshot.some((op:any)=>op.id==='temp')).toBe(false);expect(snapshot.find((op:any)=>op.id==='wholeAngle')).toMatchObject({type:'mark'});
    }finally{await browser.close();}
  },30000);

  it.runIf(process.env.WHITEBOARD_MARKS_BROWSER==='1')('resumes the remaining same-sentence cues after a partial seek without a new sentence message and deduplicates web resume plus sentence',async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try{
      const page=await browser.newPage({viewport:{width:1600,height:900}});
      await page.route('**/*',route=>route.abort());
      await page.setContent(getRuntimeDocument('semantic-marks',true,true,true).html);
      const earlier:WhiteboardBridgeOp={op:'write',id:'previous',text:'سابق',x:150,y:70,size:32,anchor:'middle',cue:cue('previous-sentence')};
      const ink:WhiteboardBridgeOp[]=[
        {op:'equation',id:'eq',latex:'6+\\frac{1}{2}',x:300,y:220,size:42,anchor:'start',groupId:'wbg_1',cue:cue('ink')},
        {op:'write',id:'peer',text:'خطوة',x:610,y:340,anchor:'middle',groupId:'wbg_1',cue:cue('ink')},
        mark('first',{id:'eq',math:'6'},'circle'),mark('fraction',{id:'eq',math:'\\frac{1}{2}'},'box'),
        {op:'write',id:'future',text:'لاحق',x:610,y:500,anchor:'middle',cue:cue('marks')},
      ];
      const fixture:WhiteboardBridgeEpisode={episodeId:'resume',program:{episodeId:'resume',title:'Offline precise resume fixture',lang:'ar-SA',penGestures:true,steps:[{id:'old-step',title:'Prior',say:'هنا',sentences:[{id:'previous-sentence',text:'هنا'}],ops:[earlier]},{id:'step',title:'Test',say:'هنا',sentences:[{id:'ink',text:'هنا'},{id:'marks',text:'هنا'}],ops:ink}]},timeline:{entries:[{kind:'op',stepId:'old-step',opIndex:0,sentenceId:'previous-sentence',startMs:0,endMs:150},...ink.map((op,opIndex)=>({kind:'op' as const,stepId:'step',opIndex,sentenceId:op.cue!.sentenceId,startMs:[200,400,1000,2000,2600][opIndex]!,endMs:[350,500,1400,2400,2800][opIndex]!}))]}};
      const observed=await page.evaluate(async fixture=>{
        const receive=(window as never as {__kafuoWhiteboardReceive:(message:unknown)=>Promise<void>}).__kafuoWhiteboardReceive;
        const events:any[]=[];(window as never as {KafuoWhiteboard:{postMessage:(raw:string)=>void}}).KafuoWhiteboard={postMessage:raw=>events.push(JSON.parse(raw))};
        const send=(kind:string,details:Record<string,unknown>={})=>receive({channel:'kafuo-whiteboard',v:1,kind,...details});
        const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
        const progress=()=>Number(document.querySelector<SVGGElement>('[data-semantic-mark="first"]')?.dataset.markProgress);
        const count=(id:string)=>document.querySelectorAll(`[data-semantic-mark="${id}"]`).length;
        const clock=(episodeTimeMs:number)=>send('clock',{episodeId:fixture.episodeId,episodeTimeMs});
        const seek=async()=>{await send('pause');await send('seek',{episodeId:fixture.episodeId,sentenceId:'marks',episodeTimeMs:1200});await send('camera-follow',{episodeId:fixture.episodeId,requestId:'follow'});};
        await send('load',{episodes:[fixture]});await seek();
        const firstProgress=progress();await wait(80);const stillPaused=progress();
        const beforeResume=count('fraction');await send('resume');await clock(1700);await wait(50);await clock(2050);await wait(80);
        const fractionAfterResume=count('fraction'),futureBeforeTime=document.querySelectorAll('[data-id="future"]').length;
        await clock(2850);await wait(80);
        const futureAfterTime=document.querySelectorAll('[data-id="future"]').length;
        const camera=events.find(event=>event.kind==='camera-cue'&&event.phase==='before'&&event.stepId==='step'&&event.opIndex===3);
        // A second seek simulates the web host, which issues resume then an explicit
        // sentence. The same runtime task must not apply its remaining ops twice.
        await seek();await send('resume');const explicit=send('sentence',{episodeId:fixture.episodeId,sentenceId:'marks',episodeTimeMs:1200});
        await clock(1700);await wait(50);await clock(2100);await wait(60);await clock(2850);await explicit;await wait(50);
        return {firstProgress,stillPaused,beforeResume,fractionAfterResume,futureBeforeTime,futureAfterTime,afterExplicit:count('fraction'),futureAfterExplicit:document.querySelectorAll('[data-id="future"]').length,context:camera?.boxes.map((box:any)=>box.id),errors:events.filter(event=>event.kind==='error')};
      },fixture);
      expect(observed.firstProgress).toBeGreaterThan(0);expect(observed.firstProgress).toBeLessThan(1);expect(observed.stillPaused).toBeCloseTo(observed.firstProgress,8);
      expect(observed.beforeResume).toBe(0);expect(observed.fractionAfterResume).toBe(1);expect(observed.futureBeforeTime).toBe(0);expect(observed.futureAfterTime).toBe(1);
      expect(observed.afterExplicit).toBe(1);expect(observed.futureAfterExplicit).toBe(1);
      expect(observed.context).toEqual(['eq','peer','previous']);expect(observed.errors).toEqual([]);
    }finally{await browser.close();}
  },30000);

});
