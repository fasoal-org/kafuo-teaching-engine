import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { getRuntimeDocument } from '../scripts/build-document.mjs';
import { parseWhiteboardHostMessage, type WhiteboardBridgeEpisode, type WhiteboardBridgeOp } from '../src/host-protocol';

const cue=(sentenceId:string)=>({sentenceId,text:'هنا'});
const ops:WhiteboardBridgeOp[]=[
  {op:'equation',id:'sub',latex:'f(-4x)',x:150,y:95,size:46,anchor:'start',cue:cue('base')},
  {op:'laser',target:'sub',part:{id:'sub',math:'-4x'},cue:cue('base')},
  {op:'transform',kind:'representation',target:'sub',latex:'f(-4x)=(-4x)^2',cue:cue('suffix')},
  {op:'transform',kind:'representation',target:'sub',latex:'f(-4x)=(-4x)^2+8(-4x)-24',cue:cue('suffix')},
  {op:'mark',id:'constant',target:{id:'sub',math:'-24'},style:'underline',persistence:'persistent',cue:cue('marks')},
  {op:'write',id:'mixed',text:'فَكّ \\(x^2\\) ثُمَّ \\(6\\)',x:950,y:235,size:40,anchor:'start',cue:cue('mixed')},
  {op:'mark',id:'word',target:{id:'mixed',text:'ثم'},style:'double_underline',persistence:'persistent',cue:cue('mixed')},
  {op:'mark',id:'math',target:{id:'mixed',math:'x^2'},style:'box',persistence:'persistent',cue:cue('mixed')},
];
const ranges=[[0,700],[1100,1450],[1600,2200],[2400,3400],[3800,4300],[4500,5200],[5600,6100],[6500,7000]];
const episode:WhiteboardBridgeEpisode={episodeId:'guided',program:{episodeId:'guided',title:'Guided offline fixture',lang:'ar-SA',penGestures:true,guidedBoard:true,steps:[{id:'step',title:'Test',say:'هنا',sentences:['base','suffix','marks','mixed'].map(id=>({id,text:'هنا'})),ops}]},timeline:{entries:ops.map((op,opIndex)=>({kind:'op',stepId:'step',opIndex,sentenceId:op.cue!.sentenceId,startMs:ranges[opIndex]![0]!,endMs:ranges[opIndex]![1]!}))}};

describe('guided-board exact renderer',()=>{
  it('requires an explicit guided program with pen gestures',()=>{
    const load=(program:WhiteboardBridgeEpisode['program'])=>parseWhiteboardHostMessage({channel:'kafuo-whiteboard',v:1,kind:'load',episodes:[{...episode,program}]});
    expect(load(episode.program)).toMatchObject({episodes:[{program:{guidedBoard:true,penGestures:true}}]});
    expect(load({...episode.program,penGestures:undefined})).toBeNull();
    expect(load({...episode.program,guidedViewTops:[0]})).toMatchObject({episodes:[{program:{guidedViewTops:[0]}}]});
    expect(load({...episode.program,guidedBoard:undefined,guidedViewTops:[0]})).toBeNull();
    for (const guidedViewTops of [[], [-1], [NaN], [0, 900], [0, 100]]) {
      expect(load({...episode.program,guidedViewTops})).toBeNull();
    }
    expect(getRuntimeDocument('guided-board').sha256).not.toBe(getRuntimeDocument('semantic-marks').sha256);
  });

  it.runIf(process.env.WHITEBOARD_GUIDED_BROWSER==='1')('commits a prefix when its suffix timer beats the next animation frame', async () => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined });
    try {
      const page = await browser.newPage();
      await page.setContent(getRuntimeDocument('guided-board',true,false,true).html);
      const source = episode.program.steps[0]!;
      const fixture: WhiteboardBridgeEpisode = {
        ...episode,
        program: {...episode.program, steps:[{
          ...source, sentences:source.sentences.slice(0,2), ops:[ops[0]!,ops[2]!],
        }]},
        timeline: { entries:[
          {kind:'op',stepId:'step',opIndex:0,sentenceId:'base',startMs:0,endMs:700},
          {kind:'op',stepId:'step',opIndex:1,sentenceId:'suffix',startMs:700,endMs:1400},
        ]},
      };
      const visible = await page.evaluate(async fixture => {
        const runtime = (window as never as { __wb: any }).__wb;
        await runtime.loadEpisodes([fixture]);
        runtime.setPaused(true);
        await runtime.seekTo('guided','base',665);
        // Let the real media timer fire while the browser defers painting.
        const frame = window.requestAnimationFrame;
        window.requestAnimationFrame = () => 0;
        try {
          runtime.setPaused(false);
          await runtime.playSentence('guided','suffix',false);
          runtime.syncClock('guided',1400);
        } finally {
          window.requestAnimationFrame = frame;
        }
        return [...document.querySelectorAll<MathMLElement>('[data-id="sub"] [data-wb-guided-visible]')]
          .filter(atom=>Number(atom.dataset.wbGuidedVisible)>0).map(atom=>atom.textContent).join('');
      }, fixture);
      expect(visible).toBe('f(−4x)=(−4x)2');
    } finally {
      await browser.close();
    }
  },30000);
  it.runIf(process.env.WHITEBOARD_GUIDED_BROWSER==='1')('finishes previous equation prefixes on a new audio clock, including a hold within a step', async () => {
    const browser = await chromium.launch({headless:true, executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try {
      const page = await browser.newPage({viewport:{width:1600,height:900}});
      await page.setContent(getRuntimeDocument('guided-board',true,false,true).html);
      for (const split of [false, true]) {
        const source = episode.program.steps[0]!;
        const previous = {...source, sentences:source.sentences.slice(0,2), ops:ops.slice(0,4)};
        const next = {...source, id:'resume', sentences:source.sentences.slice(3), ops:ops.slice(5,6)};
        const steps = split ? [previous,next] : [{...previous, sentences:[...previous.sentences,...next.sentences], ops:[...previous.ops,...next.ops]}];
        const fixture: WhiteboardBridgeEpisode = {
          ...episode, program:{...episode.program,steps},
          timeline:{entries:[
            ...episode.timeline!.entries.slice(0,4),
            {kind:'op',stepId:split?'resume':'step',opIndex:split?0:4,sentenceId:'mixed',startMs:600,endMs:1300},
          ]},
        };
        const visible = await page.evaluate(async fixture=>{
          const runtime=(window as never as {__wb:any}).__wb;
          await runtime.loadEpisodes([fixture]);
          runtime.setPaused(true);
          await runtime.seekTo('guided','mixed',0);
          return [...document.querySelectorAll<MathMLElement>('[data-id="sub"] [data-wb-guided-visible]')]
            .filter(atom=>Number(atom.dataset.wbGuidedVisible)>0).map(atom=>atom.textContent).join('');
        }, fixture);
        expect(visible).toBe('f(−4x)=(−4x)2+8(−4x)−24');
        expect(await page.locator('[data-id="mixed"]').count()).toBe(0);
      }
    } finally {
      await browser.close();
    }
  },30000);
  it.runIf(process.env.WHITEBOARD_GUIDED_BROWSER==='1')('rebuilds only the current ink at partial seek, reserves prefix positions and uses exact visible MathML and bidi ranges',async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try{
      const page=await browser.newPage({viewport:{width:1600,height:900}});
      const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
      await page.setContent(getRuntimeDocument('guided-board',true,false,true).html);
      await page.evaluate(async fixture=>{const runtime=(window as never as {__wb:any}).__wb;await runtime.loadEpisodes([fixture]);runtime.setPaused(true);},episode);
      async function seek(sentenceId:string,time:number){await page.evaluate(async ({sentenceId,time})=>{await (window as never as {__wb:any}).__wb.seekTo('guided',sentenceId,time);},{sentenceId,time});}
      const atoms=()=>page.evaluate(()=>[...document.querySelectorAll<MathMLElement>('[data-id="sub"] [data-wb-guided-visible]')].map(element=>({text:element.textContent,count:Number(element.dataset.wbGuidedVisible),visibility:element.style.visibility,x:element.getBoundingClientRect().x,y:element.getBoundingClientRect().y})));
      await seek('base',350);const partial=await atoms();
      expect(partial.some(atom=>atom.count>0)).toBe(true);expect(partial.some(atom=>atom.count===0)).toBe(true);
      expect(partial.filter(atom=>atom.count===0).every(atom=>atom.visibility==='hidden')).toBe(true);
      await seek('base',1250);const prefix=await atoms();expect(prefix.filter(atom=>atom.count>0).map(atom=>atom.text).join('')).toBe('f(−4x)');
      await seek('suffix',1850);const suffix=await atoms();
      expect(suffix.filter(atom=>atom.count>0).length).toBeGreaterThan(prefix.filter(atom=>atom.count>0).length);
      expect(suffix.some(atom=>atom.count===0)).toBe(true);
      expect(suffix.slice(0,6).map(({x,y})=>({x,y}))).toEqual(prefix.slice(0,6).map(({x,y})=>({x,y})));
      await seek('marks',4050);
      const constant=await page.locator('[data-semantic-mark="constant"] path').getAttribute('d');expect(constant).toContain(' Q ');
      await seek('mixed',6800);
      const result=await page.evaluate(()=>{
        const group=document.querySelector('[data-id="mixed"]')!;const runs=[...group.querySelectorAll<HTMLElement>('[data-wb-inline-kind]')].map(span=>({text:span.dataset.wbInlineLatex??span.textContent,x:span.getBoundingClientRect().x}));
        return {runs,rowDirection:group.querySelector<HTMLElement>('[data-wb-inline-line]')?.dir,word:document.querySelectorAll('[data-semantic-mark="word"] path').length,math:document.querySelectorAll('[data-semantic-mark="math"] path').length};
      });
      expect(result.rowDirection).toBe('rtl');expect(result.runs[1]?.text).toBe('x^2');expect(result.runs[3]?.text).toBe('6');
      expect(result.runs[1]!.x).toBeGreaterThan(result.runs[3]!.x);expect(result.word).toBeGreaterThan(1);expect(result.math).toBeGreaterThan(0);expect(errors).toEqual([]);
    }finally{await browser.close();}
  },30000);
  it.runIf(process.env.WHITEBOARD_GUIDED_BROWSER==='1')('retains a persistent explicit math occurrence through a live suffix containing a repeated symbol',async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.WHITEBOARD_CHROMIUM_PATH||undefined});
    try{
      const page=await browser.newPage({viewport:{width:1600,height:900}});
      await page.setContent(getRuntimeDocument('guided-board',true,false,true).html);
      const ink:WhiteboardBridgeOp[]=[
        {op:'equation',id:'eq',latex:'f(x)',x:200,y:100,size:40,cue:cue('base')},
        {op:'mark',id:'persist',target:{id:'eq',math:'x',occurrence:1},style:'underline',persistence:'persistent',cue:cue('base')},
        {op:'transform',target:'eq',kind:'representation',latex:'f(x)=x^2',cue:cue('suffix')},
      ];
      const fixture:WhiteboardBridgeEpisode={...episode,program:{...episode.program,steps:[{...episode.program.steps[0]!,ops:ink,sentences:['base','suffix'].map(id=>({id,text:'هنا'}))}]},timeline:{entries:ink.map((op,opIndex)=>({kind:'op',stepId:'step',opIndex,sentenceId:op.cue!.sentenceId,startMs:[0,1000,2000][opIndex]!,endMs:[500,1500,2500][opIndex]!}))}};
      const observed=await page.evaluate(async fixture=>{
        const runtime=(window as never as {__wb:any}).__wb;const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));const errors:string[]=[];
        runtime.setSemanticErrorListener((error:string)=>errors.push(error));await runtime.loadEpisodes([fixture]);runtime.setPaused(true);await runtime.seekTo(fixture.episodeId,'suffix',1800);
        const mark=()=>document.querySelector('[data-semantic-mark="persist"] path')?.getAttribute('d');const before=mark();
        runtime.setPaused(false);runtime.syncClock(fixture.episodeId,2010);await wait(80);const during=mark();
        runtime.syncClock(fixture.episodeId,2600);await wait(100);return {errors,before,during,after:mark()};
      },fixture);
      expect(observed.errors).toEqual([]);expect(observed.before).toBeTruthy();expect(observed.during).toBe(observed.before);expect(observed.after).toBe(observed.before);
    }finally{await browser.close();}
  },30000);
});
