import type { WhiteboardBridgeMark, WhiteboardBridgeMarkTarget } from '../host-protocol';

type Point = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
type Measured = Box & { rtl?: boolean };
type MarkPath = { d: string; transform?: string };
interface MarkObject {
  id: string;
  op: string;
  spec: { op: string; text?: string; latex?: string; rows?: string[][]; groupId?: string };
  g: SVGGElement;
  texts: SVGGraphicsElement[];
  strokes: { el: SVGPathElement }[];
  bb: Box;
  ready?: boolean;
}
interface ResolvedMark {
  boxes: Measured[];
  traces: MarkPath[];
  ids: string[];
}
declare const katex: { renderToString(source: string, options: Record<string, unknown>): string; __parse(source:string):unknown[] };
const TARGET_ERROR = 'Exact whiteboard target unavailable: ';
function unavailable(reason: string): never { throw new Error(TARGET_ERROR + reason); }
function validBox(box: Box) { return [box.x,box.y,box.w,box.h].every(Number.isFinite) && box.w>0 && box.h>0; }
function checked(box: Box): Box { if(!validBox(box)) return unavailable('geometry is empty'); return box; }
function unionBoxes(boxes: readonly Box[]): Box {
  if(!boxes.length) return unavailable('no measured ink');
  const x=Math.min(...boxes.map(b=>b.x)), y=Math.min(...boxes.map(b=>b.y));
  return checked({x,y,w:Math.max(...boxes.map(b=>b.x+b.w))-x,h:Math.max(...boxes.map(b=>b.y+b.h))-y});
}
function inBoard(element: SVGGraphicsElement, board: SVGSVGElement): DOMMatrix {
  const source=element.getScreenCTM(), root=board.getScreenCTM();
  if(!source||!root) return unavailable('board cannot be measured');
  return root.inverse().multiply(source);
}
function transformBox(box: Box, matrix: DOMMatrix): Box {
  const corners=[{x:box.x,y:box.y},{x:box.x+box.w,y:box.y},{x:box.x,y:box.y+box.h},{x:box.x+box.w,y:box.y+box.h}].map(p=>new DOMPoint(p.x,p.y).matrixTransform(matrix));
  const x=Math.min(...corners.map(p=>p.x)),y=Math.min(...corners.map(p=>p.y));
  return {x,y,w:Math.max(...corners.map(p=>p.x))-x,h:Math.max(...corners.map(p=>p.y))-y};
}
function svgBox(element: SVGGraphicsElement,board:SVGSVGElement): Box {
  const box=element.getBBox();
  return transformBox({x:box.x,y:box.y,w:box.width,h:box.height},inBoard(element,board));
}
function clientBox(box: DOMRect|DOMRectReadOnly,board: SVGSVGElement): Box {
  const root=board.getScreenCTM(); if(!root) return unavailable('board cannot be measured');
  return transformBox({x:box.x,y:box.y,w:box.width,h:box.height},root.inverse());
}
function exactOccurrences(haystack:string,needle:string) {
  if(!needle) return unavailable('empty exact selector');
  const found:number[]=[];
  for(let start=0;start<=haystack.length-needle.length;){ const at=haystack.indexOf(needle,start); if(at<0)break;found.push(at);start=at+needle.length; }
  return found;
}
function selectOccurrence<T>(items:readonly T[],occurrence:number|undefined):T {
  if(!items.length||occurrence===undefined&&items.length!==1||occurrence!==undefined&&(occurrence<1||occurrence>items.length)) return unavailable('missing or ambiguous authored occurrence');
  return items[(occurrence??1)-1]!;
}
// Whitespace introduced solely by wrapping remains one logical separator, with an
// index map back to original SVG text. Other characters (including diacritics/digits)
// are never normalized, removed or approximated.
const TASHKIL=/[\u064B-\u065F\u0670]/u;
function logicalText(source:string,fold=false) {
  let value='';const offsets:number[]=[];
  for(let i=0;i<source.length;i++){
    const character=source[i]!;
    if(fold&&TASHKIL.test(character))continue;
    if(/\s/u.test(character)) { if(value.endsWith(' ')) continue;value+=' ';offsets.push(i); }
    else {value+=character;offsets.push(i);}
  }
  return {value,offsets};
}
// Range offsets address the authored DOM text, unlike SVG getExtentOfChar on
// WebKit, whose positions for mixed Arabic/digit runs can follow visual shaping
// order (or have zero extent at a logical digit). Measure the actual rendered
// grapheme ranges instead and retain their logical order for the teacher pen.
function textCharacterBoxes(text:SVGTextElement,start:number,end:number,board:SVGSVGElement):Measured[] {
  const value=text.textContent??'',node=text.firstChild;
  if(!node||node.nodeType!==Node.TEXT_NODE||text.childNodes.length!==1)return unavailable('rendered text has no exact logical DOM range');
  const spans=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(value));
  // WebKit's SVG Range rects for shaped Arabic letters can report screen y=1
  // even when the selected text is far below it. Each SVG text node is one
  // rendered line; measure its actual vertical ink bounds, combined with the
  // selected grapheme's exact horizontal Range coordinate.
  const line=checked(svgBox(text,board));
  const out:Measured[]=[];
  for(const {segment,index} of spans){
    const stop=index+segment.length;if(stop<=start||index>=end)continue;
    if(index<start||stop>end)return unavailable('text selector splits a rendered grapheme');
    const range=text.ownerDocument.createRange();range.setStart(node,index);range.setEnd(node,stop);
    const rects=Array.from(range.getClientRects()).map(rect=>{const horizontal=clientBox(rect,board);return {x:horizontal.x,w:horizontal.w,y:line.y,h:line.h};}).filter(validBox);
    if(!rects.length){if(/^\s+$/u.test(segment))continue;return unavailable('matching grapheme has no rendered range');}
    const rtl=/\p{Script=Arabic}/u.test(segment)&&/\p{Letter}/u.test(segment)||!/[\p{Letter}\p{Number}]/u.test(segment)&&(out.at(-1)?.rtl??text.getAttribute('direction')==='rtl');
    for(const box of rects){
      const prior=out.at(-1);
      // Adjacent ranges on the same visible line and run form one underline.
      // Discontiguous bidi runs stay separate, preserving their logical order.
      if(prior&&prior.rtl===rtl&&Math.abs(prior.y-box.y)<Math.max(prior.h,box.h)*.35&&box.x<=prior.x+prior.w+1&&prior.x<=box.x+box.w+1){
        const joined=unionBoxes([prior,box]);out[out.length-1]={...joined,rtl};
      }else out.push({...box,rtl});
    }
  }
  return out;
}

interface TextLine { text:SVGTextElement; start:number; end:number }
// guided-board:begin
function guidedInlineTextMatches(object:MarkObject,needle:string,board:SVGSVGElement):(()=>Measured[])[] {
  const source=object.spec.text??'',fold=!TASHKIL.test(needle),logical=logicalText(source,fold),selected=logicalText(needle,fold).value;
  const spans=[...object.g.querySelectorAll<HTMLElement>('[data-wb-inline-kind]')];
  return exactOccurrences(logical.value,selected).map(at=>()=>{
    const start=logical.offsets[at]!;let end=logical.offsets[at+selected.length-1]!+1;while(fold&&end<source.length&&TASHKIL.test(source[end]!))end++;
    const boxes:Measured[]=[];
    for(const span of spans){
      const from=Number(span.dataset.wbInlineFrom),to=Number(span.dataset.wbInlineTo),a=Math.max(start,from),b=Math.min(end,to);if(b<=a)continue;
      if(span.dataset.wbInlineKind==='math'){
        if(a!==from||b!==to)return unavailable('inline equation needs its exact math selector');
        const math=span.querySelector('math');if(!math)return unavailable('inline equation has no rendered MathML');boxes.push(checked(clientBox(math.getBoundingClientRect(),board)));continue;
      }
      const raw=span.textContent??'',node=span.firstChild;if(!node||node.nodeType!==Node.TEXT_NODE)return unavailable('inline text has no exact DOM range');
      const segments=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(raw));
      for(const {segment,index} of segments){const stop=index+segment.length;if(stop<=a-from||index>=b-from)continue;if(index<a-from||stop>b-from)return unavailable('inline selector splits a rendered grapheme');
        const range=span.ownerDocument.createRange();range.setStart(node,index);range.setEnd(node,stop);
        const rtl=/\p{Script=Arabic}/u.test(segment)&&/\p{Letter}/u.test(segment)||!/[\p{Letter}\p{Number}]/u.test(segment)&&(boxes.at(-1)?.rtl??span.parentElement?.dir==='rtl');
        for(const rect of range.getClientRects()){const box=clientBox(rect,board);if(!validBox(box))continue;const prior=boxes.at(-1);if(prior&&prior.rtl===rtl&&Math.abs(prior.y-box.y)<Math.max(prior.h,box.h)*.35&&box.x<=prior.x+prior.w+1&&prior.x<=box.x+box.w+1){boxes[boxes.length-1]={...unionBoxes([prior,box]),rtl};}else boxes.push({...box,rtl});}
      }
    }
    if(!boxes.length)return unavailable('matching inline text has no rendered ink');return boxes;
  });
}
// guided-board:end
function textOccurrences(objects:readonly MarkObject[],needle:string,board:SVGSVGElement):(()=>Measured[])[] {
  const matches:(()=>Measured[])[]=[];
  for(const object of objects){
    if(object.op!=='write') continue;
    // guided-board:begin
    if(object.g.querySelector('[data-wb-guided-inline]')){matches.push(...guidedInlineTextMatches(object,needle,board));continue;}
    // guided-board:end
    const source=object.spec.text??'',fold=!TASHKIL.test(needle),logical=logicalText(source,fold),selected=logicalText(needle,fold).value;
    const texts=object.texts.filter((element):element is SVGTextElement=>element.tagName.toLowerCase()==='text');
    const lines:TextLine[]=[];let cursor=0;
    for(const text of texts){const value=text.textContent??'';if(source.slice(cursor,cursor+value.length)!==value)unavailable('rendered text differs from authored text');lines.push({text,start:cursor,end:cursor+value.length});cursor+=value.length+1;}
    for(const at of exactOccurrences(logical.value,selected)){
      const start=logical.offsets[at]!;let end=logical.offsets[at+selected.length-1]!+1;while(fold&&end<source.length&&TASHKIL.test(source[end]!))end++;
      matches.push(()=>{
        const boxes=lines.flatMap(line=>{
          const from=Math.max(start,line.start),to=Math.min(end,line.end);
          return to>from?textCharacterBoxes(line.text,from-line.start,to-line.start,board):[];
        });
        if(!boxes.length)return unavailable('matching text has no ink');
        return boxes;
      });
    }
  }
  return matches;
}
function mathRow(element:Element):Element[] {
  if(element.localName==='mrow'||element.localName==='semantics') return [...element.children].filter(child=>child.localName!=='annotation').flatMap(child=>child.localName==='mrow'?mathRow(child):[child]);
  return [element];
}
function mathSignature(element:Element):string {
  if(element.localName==='mrow'&&element.children.length===1)return mathSignature(element.children[0]!);
  const children=[...element.children].filter(child=>child.localName!=='annotation');
  return JSON.stringify([element.localName,element.getAttribute('mathvariant')??'',children.length?children.map(mathSignature):element.textContent]);
}
function mathBody(root:Element) {const body=root.querySelector('math > semantics')?.firstElementChild;if(!body)return unavailable('MathML is missing');return body;}
interface MathMatch { nodes:Element[]; partial?:{node:Text;start:number;end:number} }
// linked-board:begin
// The server's rule (`selectorRanges`): spaces and brace sizes do not count, and a longer
// expression starts and ends with whole tokens and never inside a power.
function linkedMathStarts(source:string,selector:string):number[] {
  const fold=(value:string)=>{
    const at:number[]=[];let kept='';
    for(let i=0;i<value.length;){
      const skipped=/^(?:\s+|\\(?:left|right)(?![a-zA-Z]))/u.exec(value.slice(i,i+64))?.[0].length;
      if(skipped){i+=skipped;continue;}
      kept+=value[i]!;at.push(i);i++;
    }
    return {kept,at};
  };
  const wanted=fold(selector.normalize('NFC')).kept,text=source.normalize('NFC'),{kept,at}=fold(text);
  if(!wanted)return [];
  const tokens=[...text.matchAll(/\\(?:[a-zA-Z]+|.)|\p{N}+(?:\.\p{N}+)?|\S/gu)];
  const opens=new Set(tokens.map(token=>token.index)),closes=new Set(tokens.map(token=>token.index+token[0].length));
  const found:number[]=[];
  for(let i=kept.indexOf(wanted);i>=0;){
    const start=at[i]!,end=at[i+wanted.length-1]!+1;
    const stands=opens.has(start)&&closes.has(end)&&!/[\^_]\s*$/u.test(text.slice(0,start))&&!/^\s*[\^_']/u.test(text.slice(end));
    if(stands)found.push(start);
    i=kept.indexOf(wanted,i+(stands?wanted.length:1));
  }
  return found;
}
// linked-board:end
function authoredMathOccurrences(source:string,selector:string) {
  // linked-board:begin
  if([...selector.trim()].length>1&&!/^\p{N}+(?:\.\p{N}+)?$/u.test(selector.trim()))return linkedMathStarts(source,selector);
  // linked-board:end
  const raw=exactOccurrences(source,selector);
  if(!/^[\p{L}\p{N}+\-=/()<>]+$/u.test(selector)||[...selector].length>1&&!/^\p{N}+$/u.test(selector))return raw;
  const tokens=new Set<number>();
  const visit=(value:unknown,inText=false)=>{
    if(!value||typeof value!=='object')return;
    if(Array.isArray(value)){value.forEach(node=>visit(node,inText));return;}
    const node=value as Record<string,unknown>,text=inText||node.type==='text';
    if(!text&&typeof node.text==='string'&&node.loc&&typeof node.loc==='object'){
      const loc=node.loc as {start?:number;end?:number};if(typeof loc.start==='number'&&typeof loc.end==='number')for(let i=loc.start;i<loc.end;i++)tokens.add(i);
    }
    for(const [key,child] of Object.entries(node))if(!['loc','lexer','settings','token'].includes(key))visit(child,text);
  };
  katex.__parse(source).forEach(node=>visit(node));
  return raw.filter(at=>Array.from({length:selector.length},(_,i)=>at+i).every(i=>tokens.has(i))&&(!/^\p{N}+$/u.test(selector)||(!/\p{N}/u.test(source[at-1]??'')&&!/\p{N}/u.test(source[at+selector.length]??''))));
}
function mathMatches(object:MarkObject,selector:string,board:SVGSVGElement):Measured[][] {
  const source=object.spec.latex??'';
  const authored=authoredMathOccurrences(source,selector);
  if(!authored.length)return [];
  const sample=object.g.ownerDocument.createElement('div');
  sample.innerHTML=katex.renderToString(selector,{output:'mathml',throwOnError:true,trust:false,maxExpand:1000,maxSize:50});
  const target=mathRow(mathBody(sample)),pattern=target.map(mathSignature);
  const root=mathBody(object.g),all=[root,...root.querySelectorAll('*')].filter(node=>node.localName!=='annotation');
  const matches:MathMatch[]=[];
  for(const candidate of all){
    if(pattern.length===1&&mathSignature(candidate)===pattern[0]){
      const nodes=mathRow(candidate);matches.push({nodes});
      continue;
    }
    if(pattern.length>1){const children=mathRow(candidate);if(children.length===1&&children[0]===candidate)continue;
      for(let i=0;i<=children.length-pattern.length;i++) if(pattern.every((signature,j)=>mathSignature(children[i+j]!)===signature)) matches.push({nodes:children.slice(i,i+pattern.length)});

    }
  }
  const unique=matches.filter((match,i)=>!matches.slice(0,i).some(other=>other.nodes.length===match.nodes.length&&other.nodes.every((node,j)=>node===match.nodes[j])&&other.partial?.start===match.partial?.start&&other.partial?.end===match.partial?.end));
  unique.sort((a,b)=>a.nodes[0]===b.nodes[0]?(a.partial?.start??0)-(b.partial?.start??0):a.nodes[0]!.compareDocumentPosition(b.nodes[0]!)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
  if(unique.length!==authored.length)return unavailable('authored math occurrence cannot be matched uniquely to rendered MathML');
  const boxes=unique.map(match=>{
    if(match.partial){const range=object.g.ownerDocument.createRange();range.setStart(match.partial.node,match.partial.start);range.setEnd(match.partial.node,match.partial.end);return [checked(clientBox(range.getBoundingClientRect(),board))];}
    return [unionBoxes(match.nodes.map(node=>checked(clientBox(node.getBoundingClientRect(),board))))];
  });
  for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
    const a=boxes[i]![0]!,b=boxes[j]![0]!;
    if(a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h)return unavailable('rendered math occurrences share one indistinguishable extent');
  }
  return boxes;
}
// guided-board:begin
function guidedLeafText(element:Element){
  const raw=element.textContent??'',visible=element.getAttribute('data-wb-guided-visible');
  if(visible===null)return raw;
  return Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(raw),item=>item.segment).slice(0,Number(visible)).join('');
}
function guidedVisibleNode(element:Element):boolean{
  if(element.hasAttribute('data-wb-guided-visible'))return !!guidedLeafText(element);
  return !element.querySelector('[data-wb-guided-visible]')||[...element.querySelectorAll('[data-wb-guided-visible]')].some(leaf=>!!guidedLeafText(leaf));
}
function guidedMathRow(element:Element):Element[]{
  if(element.localName==='mrow'||element.localName==='semantics')return [...element.children].filter(child=>child.localName!=='annotation'&&guidedVisibleNode(child)).flatMap(child=>child.localName==='mrow'?guidedMathRow(child):[child]);
  return guidedVisibleNode(element)?[element]:[];
}
function guidedMathSignature(element:Element):string{
  const children=[...element.children].filter(child=>child.localName!=='annotation'&&guidedVisibleNode(child));
  if(element.localName==='mrow'&&children.length===1)return guidedMathSignature(children[0]!);
  // linked-board:begin
  // The bundled italic face needs an upright token. The authored symbol is unchanged.
  if(element.hasAttribute('data-wb-italic'))return JSON.stringify([element.localName,'',guidedLeafText(element)]);
  // linked-board:end
  return JSON.stringify([element.localName,element.getAttribute('mathvariant')??'',children.length?children.map(guidedMathSignature):guidedLeafText(element)]);
}
function guidedMathNodeBox(element:Element,board:SVGSVGElement):Box{
  const visible=element.getAttribute('data-wb-guided-visible');
  if(visible!==null&&guidedLeafText(element)!==element.textContent){const node=element.firstChild;if(!node||node.nodeType!==Node.TEXT_NODE)return unavailable('partial MathML token has no exact range');const range=element.ownerDocument.createRange();range.setStart(node,0);range.setEnd(node,guidedLeafText(element).length);return checked(clientBox(range.getBoundingClientRect(),board));}
  if(element.querySelector('[data-wb-guided-visible="0"]'))return unionBoxes([...element.children].filter(guidedVisibleNode).map(child=>guidedMathNodeBox(child,board)));
  return checked(clientBox(element.getBoundingClientRect(),board));
}
function guidedRenderedMathMatches(root:Element,source:string,selector:string,board:SVGSVGElement):Measured[][]{
  const authored=authoredMathOccurrences(source,selector);if(!authored.length)return [];
  const sample=root.ownerDocument.createElement('div');sample.innerHTML=katex.renderToString(selector,{output:'mathml',throwOnError:true,trust:false,maxExpand:1000,maxSize:50});
  const pattern=mathRow(mathBody(sample)).map(mathSignature),body=mathBody(root);
  const candidates=[body,...body.querySelectorAll('*')].filter(node=>node.localName!=='annotation'&&guidedVisibleNode(node));
  const matches:Element[][]=[];
  for(const candidate of candidates){
    if(pattern.length===1&&guidedMathSignature(candidate)===pattern[0])matches.push(guidedMathRow(candidate));
    else if(pattern.length>1){const children=guidedMathRow(candidate);if(children.length===1&&children[0]===candidate)continue;for(let i=0;i<=children.length-pattern.length;i++)if(pattern.every((signature,j)=>guidedMathSignature(children[i+j]!)===signature))matches.push(children.slice(i,i+pattern.length));}
  }
  const unique=matches.filter((nodes,index)=>!matches.slice(0,index).some(other=>other.length===nodes.length&&other.every((node,i)=>node===nodes[i])));
  unique.sort((a,b)=>a[0]===b[0]?0:a[0]!.compareDocumentPosition(b[0]!)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
  if(unique.length!==authored.length)return unavailable('authored math occurrence is not uniquely visible in guided MathML');
  const boxes=unique.map(nodes=>[unionBoxes(nodes.map(node=>guidedMathNodeBox(node,board)))]);
  for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++)if(JSON.stringify(boxes[i])===JSON.stringify(boxes[j]))return unavailable('guided math occurrences share one extent');
  return boxes;
}
function guidedObjectMathMatches(object:MarkObject,selector:string,board:SVGSVGElement):Measured[][]{
  const inline=[...object.g.querySelectorAll<HTMLElement>('[data-wb-inline-kind="math"]')];
  if(inline.length)return inline.flatMap(span=>guidedRenderedMathMatches(span,span.dataset.wbInlineLatex??'',selector,board));
  if(object.g.querySelector('[data-wb-guided-math]'))return guidedRenderedMathMatches(object.g,object.spec.latex??'',selector,board);
  return object.op==='equation'?mathMatches(object,selector,board):[];
}
// guided-board:end
function tableCells(object:MarkObject,target:WhiteboardBridgeMarkTarget,board:SVGSVGElement):Measured[] {
  const cells=[...object.g.querySelectorAll<SVGTextElement>('text[data-wb-cell-row]')].sort((a,b)=>Number(a.dataset.wbCellRow)-Number(b.dataset.wbCellRow)||Number(a.dataset.wbCellCol)-Number(b.dataset.wbCellCol));
  const selected=cells.filter(cell=>(target.row===undefined||Number(cell.dataset.wbCellRow)===target.row)&&(target.column===undefined||Number(cell.dataset.wbCellCol)===target.column));
  if(!selected.length)return unavailable('logical table cell is missing');
  if(target.text!==undefined){
    const fold=!TASHKIL.test(target.text),needle=logicalText(target.text,fold).value;const occurrences=selected.flatMap(cell=>{const source=cell.textContent??'',logical=logicalText(source,fold);return exactOccurrences(logical.value,needle).map(at=>{const start=logical.offsets[at]!;let end=logical.offsets[at+needle.length-1]!+1;while(fold&&end< source.length&&TASHKIL.test(source[end]!))end++;return ()=>textCharacterBoxes(cell,start,end,board);});});
    return selectOccurrence(occurrences,target.occurrence)();
  }
  return selected.map(cell=>checked(transformBox({x:Number(cell.dataset.wbCellX),y:Number(cell.dataset.wbCellY),w:Number(cell.dataset.wbCellW),h:Number(cell.dataset.wbCellH)},inBoard(cell,board))));
}
function imageContent(object:MarkObject,board:SVGSVGElement):Box {
  const image=object.g.querySelector<SVGImageElement>('image[data-wb-raster-width]');
  if(!image)return unavailable('verified raster dimensions missing');
  const width=Number(image.dataset.wbRasterWidth),height=Number(image.dataset.wbRasterHeight);
  const x=Number(image.getAttribute('x')),y=Number(image.getAttribute('y')),w=Number(image.getAttribute('width')),h=Number(image.getAttribute('height'));
  const scale=Math.min(w/width,h/height);
  let content={x:x+(w-width*scale)/2,y:y+(h-height*scale)/2,w:width*scale,h:height*scale};
  const crop=image.closest<SVGSVGElement>('svg[data-cropped-image]');
  if(crop){const view=crop.viewBox.baseVal;const left=Math.max(content.x,view.x),top=Math.max(content.y,view.y),right=Math.min(content.x+content.w,view.x+view.width),bottom=Math.min(content.y+content.h,view.y+view.height);content={x:left,y:top,w:right-left,h:bottom-top};}
  return checked(transformBox(checked(content),inBoard(image,board)));
}
function wholeInk(object:MarkObject,board:SVGSVGElement):Measured[] {
  if(object.op==='image')return [imageContent(object,board)];
  // guided-board:begin
  const inline=object.g.querySelectorAll<HTMLElement>('[data-wb-inline-line]');
  if(inline.length)return [...inline].map(row=>({...checked(clientBox(row.getBoundingClientRect(),board)),rtl:row.dir==='rtl'}));
  if(object.g.querySelector('[data-wb-guided-math]'))return [guidedMathNodeBox(mathBody(object.g),board)];
  // guided-board:end
  if(object.op==='write')return object.texts.filter((item):item is SVGTextElement=>item.tagName.toLowerCase()==='text').map(text=>({...checked(svgBox(text,board)),rtl:text.getAttribute('direction')==='rtl'}));
  if(object.op==='equation'){const math=object.g.querySelector('math');if(!math)return unavailable('equation missing');return [checked(clientBox(math.getBoundingClientRect(),board))];}
  const box=svgBox(object.g,board);
  // A mathematical line has a zero-height centerline but its actual stroked ink has width.
  const radius=Math.max(1,...object.strokes.map(stroke=>Number(stroke.el.getAttribute('stroke-width'))/2));
  return [checked({x:box.x-radius,y:box.y-radius,w:box.w+radius*2,h:box.h+radius*2})];
}
function tracePaths(objects:readonly MarkObject[],board:SVGSVGElement):MarkPath[] {
  return objects.flatMap(object=>['line','path','ellipse','rect','connector'].includes(object.op)?object.strokes.map(({el})=>{
    const matrix=inBoard(el,board),d=el.getAttribute('d');
    if(!d||!(el.getTotalLength()>0))return unavailable('curve has no actual path');
    return {d,transform:`matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`};
  }):[]);
}
function unitBox(base:Box,area:{x:number;y:number;w:number;h:number}):Box{return checked({x:base.x+base.w*area.x,y:base.y+base.h*area.y,w:base.w*area.w,h:base.h*area.h});}
export function resolveWhiteboardMarkTarget(target:WhiteboardBridgeMarkTarget,objects:ReadonlyMap<string,MarkObject>,board:SVGSVGElement,requireReady=true):ResolvedMark {
  const ids=target.members??[target.id];
  const present=ids.map(id=>{const object=objects.get(id);if(!object||requireReady&&object.ready===false||!object.g.isConnected)return unavailable('target '+id+' is not visible');return object;});
  let boxes:Measured[],traces:MarkPath[]=[];
  if(target.area||target.path){
    const first=present[0]!;const base=first.op==='image'?imageContent(first,board):target.members?checked(svgBox(first.g,board)):unavailable('region must belong to an approved displayed image or table');
    boxes=target.area?[unitBox(base,target.area)]:[base];
    if(target.path){const actual=target.path.map(point=>({x:base.x+point.x*base.w,y:base.y+point.y*base.h}));traces=[{d:actual.map((p,i)=>`${i?'L':'M'} ${p.x} ${p.y}`).join(' ')}];if(!target.area){const minX=Math.min(...actual.map(p=>p.x)),minY=Math.min(...actual.map(p=>p.y));boxes=[{x:minX-2,y:minY-2,w:Math.max(...actual.map(p=>p.x))-minX+4,h:Math.max(...actual.map(p=>p.y))-minY+4}];}}
  }else if(target.math!==undefined){
    // guided-board:begin
    if(present.some(object=>object.g.querySelector('[data-wb-guided-math],[data-wb-guided-inline]')))boxes=selectOccurrence(present.flatMap(object=>guidedObjectMathMatches(object,target.math!,board)),target.occurrence);else
    // guided-board:end
    boxes=selectOccurrence(present.filter(object=>object.op==='equation').flatMap(object=>mathMatches(object,target.math!,board)),target.occurrence);
  }else if(present.length===1&&present[0]!.op==='table'&&(target.row!==undefined||target.column!==undefined||target.text!==undefined)){
    boxes=tableCells(present[0]!,target,board);
  }else if(target.text!==undefined){
    boxes=selectOccurrence(textOccurrences(present,target.text,board),target.occurrence)();
  }else{
    if(target.row!==undefined||target.column!==undefined||target.region!==undefined)return unavailable('logical cell or region mapping is absent');
    boxes=present.flatMap(object=>wholeInk(object,board));
    traces=tracePaths(present,board);
  }
  if(!boxes.length||!boxes.every(validBox))return unavailable('target has no exact rendered geometry');
  return {boxes,traces,ids};
}
function edgeToward(box:Box,direction:Point):Point {
  const fraction=Math.min(box.w/(2*Math.max(Math.abs(direction.x),1e-10)),box.h/(2*Math.max(Math.abs(direction.y),1e-10)));
  return {x:box.x+box.w/2+direction.x*fraction,y:box.y+box.h/2+direction.y*fraction};
}
export function whiteboardMarkPaths(op:WhiteboardBridgeMark,target:ResolvedMark,to?:ResolvedMark):MarkPath[] {
  if(op.style==='trace'){
    if(!target.traces.length)return unavailable('trace requires actual drawing paths or a verified image path');return target.traces;
  }
  if(op.style==='arrow'){
    if(!to)return unavailable('arrow endpoint is missing');const a=unionBoxes(target.boxes),b=unionBoxes(to.boxes),delta={x:b.x+b.w/2-a.x-a.w/2,y:b.y+b.h/2-a.y-a.h/2};
    const length=Math.hypot(delta.x,delta.y);if(length<1)return unavailable('arrow endpoints coincide');const u={x:delta.x/length,y:delta.y/length};
    const from=edgeToward(a,u),end=edgeToward(b,{x:-u.x,y:-u.y});if((end.x-from.x)*u.x+(end.y-from.y)*u.y<=8)return unavailable('arrow endpoints overlap');
    const start={x:from.x+u.x*4,y:from.y+u.y*4},tip={x:end.x-u.x*4,y:end.y-u.y*4};
    const back={x:tip.x-u.x*15,y:tip.y-u.y*15},side={x:-u.y*7,y:u.x*7};
    return [{d:`M ${start.x} ${start.y} L ${tip.x} ${tip.y}`},{d:`M ${back.x+side.x} ${back.y+side.y} L ${tip.x} ${tip.y} L ${back.x-side.x} ${back.y-side.y}`}];
  }
  const boxes:Measured[]=(op.style==='circle'||op.style==='box')&&target.ids.length>1&&!op.target.text&&!op.target.math?[unionBoxes(target.boxes)]:target.boxes;
  return boxes.flatMap(box=>{
    const {x,y,w,h}=box,left=x-7,top=y-7,right=x+w+7,bottom=y+h+7;
    if(op.style==='circle'){const cx=x+w/2,cy=y+h/2,rx=w/2+9,ry=h/2+9;return [{d:`M ${cx-rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx+rx} ${cy} A ${rx} ${ry} 0 1 1 ${cx-rx} ${cy}`}];}
    if(op.style==='box')return [{d:`M ${left} ${top} H ${right} V ${bottom} H ${left} Z`}];
    if(op.style==='cancel')return [{d:`M ${left} ${bottom} L ${right} ${top}`}];
    const underline=(at:number)=>({d:`M ${box.rtl?right:left} ${at} H ${box.rtl?left:right}`});
    return op.style==='double_underline'?[underline(y+h+5),underline(y+h+12)]:[underline(y+h+5)];
  });
}
// linked-board:begin
/** How often an exact part stands in one authored text, counted as a mark counts it on the page. */
export function whiteboardPartCount(
  source: string,
  { text, math }: Pick<WhiteboardBridgeMarkTarget, 'text' | 'math'>,
): number {
  if (math !== undefined)
    return [...source.matchAll(/\\\(([\s\S]+?)\\\)/gu)].reduce(
      (sum, [, latex]) => sum + authoredMathOccurrences(latex!, math).length,
      0,
    );
  const fold = !TASHKIL.test(text ?? '');
  const wanted = logicalText(text ?? '', fold).value;
  return wanted ? exactOccurrences(logicalText(source, fold).value, wanted).length : 0;
}
const LINKED_RAISED = new Map([...'0123456789+−-=()n'].map((c, i) => [c, [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ⁿ'][i]!]));
const LINKED_LOWERED = new Map([...'0123456789+−-=()'].map((c, i) => [c, [...'₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎'][i]!]));
/**
 * Rendered mathematics as one line a person can read: `25c²`, not `25c2`. Only the symbols
 * `shown` accepts are read, so a part of an equation names that part alone.
 */
export function whiteboardMathText(
  root: Element,
  shown: (leaf: Element) => boolean = () => true,
): string {
  const script = (text: string, map: ReadonlyMap<string, string>, sign: string) =>
    [...text].every((c) => map.has(c))
      ? [...text].map((c) => map.get(c)).join('')
      : sign + (text.length > 1 ? '(' + text + ')' : text);
  const group = (text: string) => (/^[\p{L}\p{N}.,]*$/u.test(text) ? text : '(' + text + ')');
  const read = (node: Element): string => {
    if (node.localName === 'annotation') return '';
    const kids = [...node.children];
    if (!kids.length)
      return shown(node) ? (node.textContent ?? '').replace(/[\u200b\u2061-\u2064]/gu, '') : '';
    const [base = '', first = '', second = ''] = kids.map(read);
    const raised = (text: string) => (text ? script(text, LINKED_RAISED, '^') : '');
    const lowered = (text: string) => (text ? script(text, LINKED_LOWERED, '_') : '');
    // linked-board-2:begin
    // Only a raised circle is a degree. A composition operator stays a circle.
    if (node.localName === 'msup' && first === '\u2218' && root.closest('[data-wb-revision="2"]'))
      return base + '°';
    // linked-board-2:end
    if (node.localName === 'msup') return base + raised(first);
    if (node.localName === 'msub') return base + lowered(first);
    if (node.localName === 'msubsup') return base + lowered(first) + raised(second);
    if (node.localName === 'mfrac' && base && first) return group(base) + '/' + group(first);
    if (node.localName === 'mroot' && base) return raised(first) + '√' + group(base);
    if (node.localName === 'msqrt') {
      const inside = kids.map(read).join('');
      return inside && '√' + group(inside);
    }
    return kids.map(read).join('');
  };
  return read(root);
}
/** The same for an authored part whose ink may no longer be on the board. */
export function whiteboardLatexText(latex: string, document: Document): string {
  const sample = document.createElement('div');
  // linked-board-2:begin
  if (document.documentElement.dataset.wbTraceRevision === '2') sample.dataset.wbRevision = '2';
  // linked-board-2:end
  sample.innerHTML = katex.renderToString(latex, {
    output: 'mathml',
    throwOnError: true,
    trust: false,
    maxExpand: 1000,
    maxSize: 50,
  });
  return whiteboardMathText(mathBody(sample));
}
/** The rendered nodes of one selected part, for its colour. A box alone cannot be coloured. */
export function whiteboardLinkedNodes(
  target: WhiteboardBridgeMarkTarget,
  object: MarkObject,
): HTMLElement[] {
  if (target.math === undefined) return [];
  const roots: { root: Element; source: string }[] = [
    ...object.g.querySelectorAll<HTMLElement>('[data-wb-inline-kind="math"]'),
  ].map((span) => ({ root: span, source: span.dataset.wbInlineLatex ?? '' }));
  if (!roots.length && object.g.querySelector('[data-wb-guided-math]'))
    roots.push({ root: object.g, source: object.spec.latex ?? '' });
  const sample = object.g.ownerDocument.createElement('div');
  sample.innerHTML = katex.renderToString(target.math, {
    output: 'mathml',
    throwOnError: true,
    trust: false,
    maxExpand: 1000,
    maxSize: 50,
  });
  const pattern = mathRow(mathBody(sample)).map(mathSignature);
  const found: Element[][] = [];
  for (const { root, source } of roots) {
    const authored = authoredMathOccurrences(source, target.math);
    if (!authored.length) continue;
    const body = mathBody(root);
    const matches: Element[][] = [];
    for (const candidate of [body, ...body.querySelectorAll('*')]) {
      if (candidate.localName === 'annotation' || !guidedVisibleNode(candidate)) continue;
      if (pattern.length === 1) {
        if (guidedMathSignature(candidate) === pattern[0]) matches.push(guidedMathRow(candidate));
        continue;
      }
      const children = guidedMathRow(candidate);
      if (children.length === 1 && children[0] === candidate) continue;
      for (let i = 0; i <= children.length - pattern.length; i++)
        if (pattern.every((signature, j) => guidedMathSignature(children[i + j]!) === signature))
          matches.push(children.slice(i, i + pattern.length));
    }
    const unique = matches.filter(
      (nodes, index) =>
        !matches
          .slice(0, index)
          .some(
            (other) => other.length === nodes.length && other.every((node, i) => node === nodes[i]),
          ),
    );
    unique.sort((a, b) =>
      a[0] === b[0]
        ? 0
        : a[0]!.compareDocumentPosition(b[0]!) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
    );
    // The same rule as an exact target: an unclear match is no match.
    if (unique.length !== authored.length) return [];
    found.push(...unique);
  }
  if (!found.length || (target.occurrence === undefined && found.length > 1)) return [];
  return (found[(target.occurrence ?? 1) - 1] ?? []) as HTMLElement[];
}
// linked-board:end
