import type { WhiteboardBridgeTextAnchor } from '../host-protocol';

/**
 * Shared inline-row DOM constructor used for measured layout and actual board rendering.
 * All functions are local so the measurement browser can execute this exact constructor.
 * Delimiters are literal backslash-parentheses, and each math span is a bidi isolate.
 */
export function createGuidedInlineRows(
  doc: Document,
  value: string,
  size: number,
  anchor: WhiteboardBridgeTextAnchor | undefined,
  color: string,
  renderMath: (latex: string) => string,
): HTMLDivElement {
  type Run = { kind: 'text' | 'math'; value: string; from: number; to: number };
  const rows: Run[][] = [[]];
  let cursor=0;
  while(cursor<value.length){
    const open=value.indexOf('\\(',cursor),close=value.indexOf('\\)',cursor),newline=value.indexOf('\n',cursor);
    const next=Math.min(...[open,close,newline,value.length].filter(index=>index>=0));
    if(next>cursor)rows.at(-1)!.push({kind:'text',value:value.slice(cursor,next),from:cursor,to:next});
    if(next===value.length)break;
    if(next===newline){rows.push([]);cursor=next+1;continue;}
    if(next===close)throw new Error('Inline equation closing delimiter has no opener');
    const end=value.indexOf('\\)',open+2),nested=value.indexOf('\\(',open+2);
    if(end<0||nested>=0&&nested<end)throw new Error('Inline equation must have a matching closing delimiter');
    const math=value.slice(open+2,end);if(!math.trim())throw new Error('Inline equation is empty');
    rows.at(-1)!.push({kind:'math',value:math,from:open,to:end+2});cursor=end+2;
  }
  const direction = (runs: Run[]): 'ltr' | 'rtl' => {
    const firstLetter = [...runs.filter(run => run.kind === 'text').map(run => run.value).join('')].find(character => /\p{Letter}/u.test(character));
    return firstLetter && /\p{Script=Arabic}/u.test(firstLetter) ? 'rtl' : 'ltr';
  };
  const outer = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLDivElement;
  const baseDirection = direction(rows.flat());
  outer.dataset.wbInlineDirection = baseDirection;
  outer.style.display = 'inline-flex';
  outer.style.flexDirection = 'column';
  outer.style.alignItems = anchor === 'middle' ? 'center' : (anchor === 'end') === (baseDirection === 'rtl') ? 'flex-start' : 'flex-end';
  outer.style.direction = 'ltr'; // alignItems above uses physical edges; each row chooses its own bidi direction.
  // linked-board-2:begin
  // Both browser hosts and server measurement classify the original, unwrapped write.
  const listed = doc.documentElement.dataset.wbItemRows === 'item';
  if (listed) {
    outer.dataset.wbInlineDirection = 'rtl';
    outer.style.alignItems = anchor === 'middle' ? 'center' : anchor === 'end' ? 'flex-start' : 'flex-end';
  }
  // linked-board-2:end
  outer.style.width = 'max-content';
  outer.style.whiteSpace = 'pre';
  outer.style.fontFamily = '"Playpen Sans Arabic","Ink Free","Segoe Print",KaiTi,STKaiti,"Microsoft YaHei",cursive';
  outer.style.fontSize = `${size}px`;
  outer.style.lineHeight = '1.3';
  outer.style.color = color;
  for (const [index, runs] of rows.entries()) {
    const row = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLDivElement;
    row.dataset.wbInlineLine = String(index);
    row.dir = direction(runs);
    row.style.direction = row.dir;
    // linked-board-2:begin
    // A row of an Arabic sentence with an equation and its full stop only is still Arabic.
    const wordless = !runs.some(run => run.kind === 'text' && /\p{Letter}/u.test(run.value));
    if (listed || (wordless && baseDirection === 'rtl' && doc.documentElement.dataset.wbItemRows === 'rtl'))
      row.dir = row.style.direction = 'rtl';
    // linked-board-2:end
    row.style.display = 'block';
    row.style.width = 'max-content';
    row.style.whiteSpace = 'pre';
    row.style.minHeight = `${size * 1.3}px`;
    for (const run of runs) {
      const span = doc.createElementNS('http://www.w3.org/1999/xhtml', 'span') as HTMLSpanElement;
      span.dataset.wbInlineFrom = String(run.from);
      span.dataset.wbInlineTo = String(run.to);
      span.dataset.wbInlineKind = run.kind;
      if (run.kind === 'math') {
        span.dataset.wbInlineLatex = run.value;
        span.dir = 'ltr';
        span.style.display = 'inline-block';
        span.style.direction = 'ltr';
        span.style.unicodeBidi = 'isolate';
        span.style.verticalAlign = 'baseline';
        span.innerHTML = renderMath(run.value);
        const math = span.querySelector('math');
        if (!math) throw new Error('Inline equation did not produce MathML');
        math.setAttribute('displaystyle', 'true');
      } else span.textContent = run.value;
      row.append(span);
    }
    outer.append(row);
  }
  return outer;
}

type Rect = { x:number; y:number; w:number; h:number };
type Vec = { x:number; y:number };
interface GuidedMathAtom {
  element: MathMLElement;
  text: string;
  offsets: number[];
}
interface GuidedEquationPlan {
  kind: 'equation';
  owner: SVGForeignObjectElement;
  full: string;
  stages: Map<string,number>;
  atoms: GuidedMathAtom[];
  structures: MathMLElement[];
  count: number;
  currentLimit: number;
}
interface GuidedInlineUnit { bounds: Rect; rtl:boolean }
interface GuidedInlinePlan {
  kind:'inline';
  owner:SVGForeignObjectElement;
  units:GuidedInlineUnit[];
  clip?:SVGClipPathElement;
  count:number;
  currentLimit:number;
}
type GuidedInkPlan = GuidedEquationPlan | GuidedInlinePlan;

declare const katex: { renderToString(source:string,options:Record<string,unknown>):string };
function guidedRenderMath(latex:string){return katex.renderToString(latex,{output:'mathml',throwOnError:true,trust:false,maxExpand:1000,maxSize:50});}
function guidedOffsets(text:string){const starts=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),entry=>entry.index);return [...starts,text.length];}
function guidedMathAtoms(root:Element): GuidedMathAtom[] {
  return [...root.querySelectorAll<MathMLElement>('mi,mn,mo,mtext,ms')].filter(node=>node.children.length===0&&!!node.textContent).map(element=>({element,text:element.textContent??'',offsets:guidedOffsets(element.textContent??'')}));
}
function guidedPrefixLimit(doc:Document,latex:string,final:GuidedMathAtom[]){
  const host=doc.createElement('div');host.innerHTML=guidedRenderMath(latex);
  const prefix=guidedMathAtoms(host);
  if(!prefix.length||prefix.length>final.length)throw new Error('Guided equation prefix cannot be mapped to its final MathML');
  let total=0;
  for(const [index,atom] of prefix.entries()){
    const next=final[index]!;
    const last=index===prefix.length-1;
    if(atom.element.localName!==next.element.localName||(!last?atom.text!==next.text:!next.text.startsWith(atom.text)))throw new Error('Guided equation suffix changes existing rendered symbols');
    const count=atom.offsets.length-1;
    if(next.offsets[count]!==atom.text.length)throw new Error('Guided equation suffix splits a rendered grapheme');
    total+=count;
  }
  return total;
}
function guidedForeignObject(op:{x:number;y:number;size?:number;anchor?:WhiteboardBridgeTextAnchor},drawing:{group:SVGGElement;color:string},contents:HTMLElement,direction:'ltr'|'rtl'){
  const board=drawing.group.ownerSVGElement,matrix=board?.getScreenCTM();
  if(!matrix||!matrix.a||!matrix.d)throw new Error('Guided ink requires measurable board geometry');
  const doc=drawing.group.ownerDocument;
  const object=doc.createElementNS('http://www.w3.org/2000/svg','foreignObject');
  object.setAttribute('width','1');object.setAttribute('height','1');object.setAttribute('overflow','visible');
  object.append(contents);drawing.group.append(object);
  const bounds=contents.getBoundingClientRect(),width=bounds.width/Math.abs(matrix.a),height=bounds.height/Math.abs(matrix.d);
  if(!(width>0&&height>0))throw new Error('Guided ink has no measurable layout');
  const anchor=op.anchor??'start';const x=op.x-(anchor==='middle'?width:0)/2-(anchor!=='middle'&&((anchor==='start'&&direction==='rtl')||(anchor==='end'&&direction==='ltr'))?width:0);
  object.setAttribute('x',String(x));object.setAttribute('y',String(op.y));object.setAttribute('width',String(width));object.setAttribute('height',String(height));
  return object;
}
export function drawGuidedEquation(op:{id:string;latex:string;x:number;y:number;size?:number;anchor?:WhiteboardBridgeTextAnchor},drawing:{group:SVGGElement;color:string;reveal:(element:SVGGraphicsElement,duration:number)=>void},prefixes:readonly string[]):GuidedEquationPlan {
  const doc=drawing.group.ownerDocument,full=prefixes.at(-1)??op.latex;
  const contents=doc.createElementNS('http://www.w3.org/1999/xhtml','div') as HTMLDivElement;
  contents.dir='ltr';contents.style.display='inline-block';contents.style.width='max-content';contents.style.fontSize=`${op.size??40}px`;contents.style.color=drawing.color;
  contents.innerHTML=guidedRenderMath(full);
  // linked-board:begin
  setLinkedMathFaces(contents);
  // linked-board:end
  const owner=guidedForeignObject(op,drawing,contents,'ltr');
  const atoms=guidedMathAtoms(contents),stages=new Map<string,number>();
  let last=0;
  for(const value of prefixes){const limit=guidedPrefixLimit(doc,value,atoms);if(limit<=last)throw new Error('Guided equation reveal must add visible mathematical ink');stages.set(value,limit);last=limit;}
  const structures=[...contents.querySelectorAll<MathMLElement>('mfrac,msqrt,mroot,menclose,mover,munder,munderover,mtable')];
  const plan:GuidedEquationPlan={kind:'equation',owner,full,stages,atoms,structures,count:0,currentLimit:stages.get(op.latex)??guidedPrefixLimit(doc,op.latex,atoms)};
  owner.dataset.wbGuidedMath='true';
  drawing.reveal(owner,Math.max(280,op.latex.length*62));
  return plan;
}
function guidedBoardRect(rect:DOMRect|DOMRectReadOnly,board:SVGSVGElement):Rect {
  const matrix=board.getScreenCTM();if(!matrix)throw new Error('Guided ink cannot be measured');
  const inverse=matrix.inverse(),a=new DOMPoint(rect.x,rect.y).matrixTransform(inverse),b=new DOMPoint(rect.x+rect.width,rect.y+rect.height).matrixTransform(inverse);
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(b.x-a.x),h:Math.abs(b.y-a.y)};
}
function guidedRangeRect(element:Element,from:number,to:number):DOMRect {
  const node=element.firstChild;if(!node||node.nodeType!==Node.TEXT_NODE||element.childNodes.length!==1)throw new Error('Guided ink has no exact logical range');
  const range=element.ownerDocument.createRange();range.setStart(node,from);range.setEnd(node,to);return range.getBoundingClientRect();
}
export function drawGuidedInlineWrite(op:{id:string;text:string;x:number;y:number;size?:number;anchor?:WhiteboardBridgeTextAnchor},drawing:{group:SVGGElement;color:string;reveal:(element:SVGGraphicsElement,duration:number)=>void}):GuidedInlinePlan {
  const contents=createGuidedInlineRows(drawing.group.ownerDocument,op.text,op.size??40,op.anchor,drawing.color,guidedRenderMath);
  // linked-board:begin
  setLinkedMathFaces(contents);
  // linked-board:end
  const owner=guidedForeignObject(op,drawing,contents,contents.dataset.wbInlineDirection==='rtl'?'rtl':'ltr');
  const board=drawing.group.ownerSVGElement!;const units:GuidedInlineUnit[]=[];
  for(const span of contents.querySelectorAll<HTMLElement>('[data-wb-inline-kind]')){
    if(span.dataset.wbInlineKind==='math'){
      const math=span.querySelector('math')!;const rect=guidedBoardRect(math.getBoundingClientRect(),board);
      if(rect.w>0&&rect.h>0)units.push({bounds:rect,rtl:false});
    }else{
      const text=span.textContent??'';const line=guidedBoardRect(span.parentElement!.getBoundingClientRect(),board);
      const offsets=guidedOffsets(text);
      for(let i=0;i<offsets.length-1;i++){
        const from=offsets[i]!,to=offsets[i+1]!,part=text.slice(from,to),rect=guidedBoardRect(guidedRangeRect(span,from,to),board);
        if(rect.w<=0)continue;
        const rtl=/\p{Script=Arabic}/u.test(part)&&/\p{Letter}/u.test(part)||!/[\p{Letter}\p{Number}]/u.test(part)&&(units.at(-1)?.rtl??span.parentElement!.dir==='rtl');
        units.push({bounds:{x:rect.x,y:line.y,w:rect.w,h:line.h},rtl});
      }
    }
  }
  if(!units.length)throw new Error('Guided inline write produced no measurable ink');
  const plan:GuidedInlinePlan={kind:'inline',owner,units,count:0,currentLimit:units.length};
  owner.dataset.wbGuidedInline='true';drawing.reveal(owner,Math.max(280,op.text.length*62));return plan;
}
function guidedUnion(boxes:Rect[]):Rect|undefined {
  if(!boxes.length)return undefined;const x=Math.min(...boxes.map(box=>box.x)),y=Math.min(...boxes.map(box=>box.y));return {x,y,w:Math.max(...boxes.map(box=>box.x+box.w))-x,h:Math.max(...boxes.map(box=>box.y+box.h))-y};
}
function guidedVisibleMath(plan:GuidedEquationPlan,board:SVGSVGElement){
  const boxes:Rect[]=[];
  for(const atom of plan.atoms){const count=Number(atom.element.dataset.wbGuidedVisible??0);if(!count)continue;const rect=count===atom.offsets.length-1?atom.element.getBoundingClientRect():guidedRangeRect(atom.element,0,atom.offsets[count]!);const box=guidedBoardRect(rect,board);if(box.w>0&&box.h>0)boxes.push(box);}
  for(const node of plan.structures){const atoms=plan.atoms.filter(atom=>node.contains(atom.element));if(atoms.length&&atoms.every(atom=>Number(atom.element.dataset.wbGuidedVisible??0)===atom.offsets.length-1)){const box=guidedBoardRect(node.getBoundingClientRect(),board);if(box.w>0&&box.h>0)boxes.push(box);}}
  return boxes;
}
export function guidedInkBounds(plan:GuidedInkPlan):Rect|undefined {
  const board=plan.owner.ownerSVGElement;if(!board)return undefined;
  return guidedUnion(plan.kind==='equation'?guidedVisibleMath(plan,board):plan.units.slice(0,Math.ceil(plan.count)).map(unit=>unit.bounds));
}
export function guidedPrepareInlineClip(plan:GuidedInkPlan,defs:SVGDefsElement,id:string){
  if(plan.kind!=='inline')return;
  const clip=plan.owner.ownerDocument.createElementNS('http://www.w3.org/2000/svg','clipPath');clip.id=id;clip.setAttribute('clipPathUnits','userSpaceOnUse');defs.append(clip);plan.clip=clip;plan.owner.setAttribute('clip-path',`url(#${id})`);
}
function guidedDrawMath(plan:GuidedEquationPlan,count:number,board:SVGSVGElement):Vec|undefined {
  let remaining=count,offset=0,active:Vec|undefined;
  const boundaries=[...plan.stages.values()];
  for(const atom of plan.atoms){
    const total=atom.offsets.length-1;
    // A rendered number or identifier appears as one symbol. Only a genuine
    // authored prefix that ended inside this same token permits a partial
    // token, whose exact visual extent is measured below.
    const prefix=Math.max(0,...boundaries.filter(limit=>limit<=count+1e-7&&limit>offset&&limit<offset+total).map(limit=>limit-offset));
    const shown=remaining+1e-7>=total?total:prefix;
    atom.element.dataset.wbGuidedVisible=String(shown);
    atom.element.style.visibility=shown?'visible':'hidden';
    if(shown===0||shown===total)atom.element.style.clipPath='none';
    else {
      const all=atom.element.getBoundingClientRect(),part=guidedRangeRect(atom.element,0,atom.offsets[shown]!);
      if(!(part.width>0&&all.width>part.width))throw new Error('Guided equation cannot distinguish a partially revealed mathematical token');
      const left=Math.max(0,(part.left-all.left)/all.width*100),right=Math.max(0,(all.right-part.right)/all.width*100);
      atom.element.style.clipPath=`inset(-100% ${right}% -100% ${left}%)`;
    }
    if(remaining>=0&&remaining<total){
      const rect=guidedBoardRect(atom.element.getBoundingClientRect(),board);
      active={x:rect.x+rect.w*remaining/total,y:rect.y+rect.h*.72};
    }
    remaining-=total;offset+=total;
  }
  for(const node of plan.structures)node.style.visibility=plan.atoms.some(atom=>node.contains(atom.element)&&Number(atom.element.dataset.wbGuidedVisible??0)>0)?'visible':'hidden';
  return active;
}

export function paintGuidedInk(plan:GuidedInkPlan,count:number):Vec|undefined {
  const board=plan.owner.ownerSVGElement;if(!board)return undefined;
  plan.count=Math.max(0,Math.min(plan.currentLimit,count));
  plan.owner.dataset.wbGuidedRevealed=String(plan.count);
  if(plan.kind==='equation')return guidedDrawMath(plan,plan.count,board);
  const clip=plan.clip;if(!clip)return undefined;
  clip.replaceChildren();let active:Vec|undefined;
  for(const [index,{bounds,rtl}] of plan.units.entries()){
    const portion=Math.max(0,Math.min(1,plan.count-index));
    if(portion<=0)continue;
    const rect=plan.owner.ownerDocument.createElementNS('http://www.w3.org/2000/svg','rect');
    const width=bounds.w*portion,x=rtl?bounds.x+bounds.w-width:bounds.x;
    rect.setAttribute('x',String(x));rect.setAttribute('y',String(bounds.y-2));rect.setAttribute('width',String(width));rect.setAttribute('height',String(bounds.h+4));clip.append(rect);
    if(portion<1)active={x:rtl?x:x+width,y:bounds.y+bounds.h*.72};
  }
  return active;
}
export function finishGuidedInline(plan:GuidedInkPlan){
  if(plan.kind==='inline'){plan.owner.removeAttribute('clip-path');plan.clip?.remove();plan.clip=undefined;}
}
// linked-board:begin
/**
 * One letter is italic and every other symbol upright, in the bundled KaTeX faces. The
 * measuring page and both players run this same function, so their widths agree. Words
 * around the math take from the math face what their own bundled face has not.
 */
export function setLinkedMathFaces(root: Element): void {
  const words = root as HTMLElement;
  if (words.dataset.wbInlineDirection)
    words.style.fontFamily = words.style.fontFamily.replace(',', ',"Kafuo Math",');
  for (const node of root.querySelectorAll('math mi')) {
    if (node.hasAttribute('mathvariant') || !/^[\p{Script=Latin}\p{Script=Greek}]$/u.test(node.textContent ?? ''))
      continue;
    // An engine that maps one letter to its own italic glyph would skip the bundled face.
    node.setAttribute('mathvariant', 'normal');
    node.setAttribute('data-wb-italic', '');
  }
}
/** The elements and the visible ink of one appended range of an equation. */
export function linkedRange(
  plan: GuidedInkPlan,
  from: number,
  to: number,
): { elements: HTMLElement[]; boxes: Rect[]; text: string } {
  const board = plan.owner.ownerSVGElement;
  if (plan.kind !== 'equation' || !board) return { elements: [], boxes: [], text: '' };
  let offset = 0;
  const inside: GuidedMathAtom[] = [];
  for (const atom of plan.atoms) {
    const count = atom.offsets.length - 1;
    if (offset >= from - 1e-6 && offset + count <= to + 1e-6) inside.push(atom);
    offset += count;
  }
  // `+40c` adds the term `40c`: its plus joins the sum. A minus belongs to its term.
  if (from > 0 && inside.length > 1 && /^[+=]$/.test(inside[0]!.text)) inside.shift();
  const structures = plan.structures.filter((node) => {
    const own = plan.atoms.filter((atom) => node.contains(atom.element));
    return own.length > 0 && own.every((atom) => inside.includes(atom));
  });
  const elements = [
    ...inside.map((atom) => atom.element),
    ...structures,
  ] as unknown as HTMLElement[];
  const shown = inside.every(
    (atom) => Number(atom.element.dataset.wbGuidedVisible ?? 0) === atom.offsets.length - 1,
  );
  if (!inside.length || !shown) return { elements, boxes: [], text: '' };
  return {
    elements,
    boxes: elements
      .map((node) => guidedBoardRect(node.getBoundingClientRect(), board))
      .filter((box) => box.w > 0 && box.h > 0),
    text: inside.map((atom) => atom.text).join(''),
  };
}
/** Every symbol of the current stage of guided ink, for lines that must go around it. */
export function linkedInk(plan: GuidedInkPlan): Rect[] {
  const board = plan.owner.ownerSVGElement;
  if (!board) return [];
  if (plan.kind === 'inline') {
    const all = guidedUnion(plan.units.map((unit) => unit.bounds));
    return all ? [all] : [];
  }
  // A symbol still being written already has its place, so a line drawn at any moment of
  // the stroke, or after a seek, takes the same way.
  let offset = 0;
  const boxes: Rect[] = [];
  for (const atom of plan.atoms) {
    if (offset >= plan.currentLimit - 1e-6) break;
    offset += atom.offsets.length - 1;
    const box = guidedBoardRect(atom.element.getBoundingClientRect(), board);
    if (box.w > 0 && box.h > 0) boxes.push(box);
  }
  return boxes;
}
// linked-board:end
