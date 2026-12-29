/** Presentation only. Install after digest verification, outside the signed board.
 * The Flutter host installs the same static adapter. No lesson text enters this script. */
const evidence = String.raw`
(() => {
  try {
    const wb = window.__wb,
      board = document.getElementById('board');
    if (
      !board ||
      !wb?.setCameraCueListener ||
      !wb.syncClock ||
      typeof ResizeObserver === 'undefined' ||
      typeof MutationObserver === 'undefined'
    )
      return;
    const standalone = o => ['image', 'write', 'equation', 'table'].includes(o?.op);
    const ns = board.namespaceURI;
    let focus,
      frame,
      last,
      inset,
      replacement,
      proofQuestion,
      reservedCaption,
      copies = [];
    function clear() {
      proofQuestion = null;
      reservedCaption = null;
      replacement?.remove();
      replacement = null;
      inset?.style.remove();
      inset = null;
      for (const node of copies) node.remove();
      copies = [];
      last = null;
    }

    // Only the current timed write can request evidence. Use the exact delivered
    // sentence even when several recordings start their clocks at zero.
    function sources(episode, step, entry, op) {
      const previous = step.ops[entry.opIndex - 1];
      if (previous?.op === 'refer' && previous.cue?.sentenceId === entry.sentenceId) {
        const from = episode.timeline.entries.find(
          e =>
            e.stepId === entry.stepId && e.opIndex === entry.opIndex - 1 && e.sentenceId === entry.sentenceId,
        );
        if (from && entry.startMs >= from.startMs && entry.startMs - from.startMs < 1200)
          // Independent givens can straddle pages. Keep compound drawings intact.
          return previous.ids.every(id => standalone(wb.objs.get(id)))
            ? previous.ids.map(id => [id])
            : [previous.ids];
      }
      if (typeof linkedOps === 'undefined') return [];
      const range = linkedOps.get(op);
      const link = range && linkedLinks.get(linkedKey(range));
      if (!link || range.episodeId !== episode.episodeId) return [];
      return link.sources.map(({ target, versions }) => {
        const ids = target.members ?? [target.id];
        if (
          !ids.every((id, i) => {
            const live = wb.objs.get(id)?.linked?.at(-1);
            return live?.episodeId === range.episodeId && live.version === versions[i];
          })
        )
          return [];
        return ids;
      });
    }

    // Earlier lessons on the continuous board use version zero. Bring
    // back only a whole, live statement explicitly cited in this step,
    // and only when the signed player's own resolver confirms the link.
    function citation(episode, step, entry, op) {
      if (typeof linkedSource !== 'function' || typeof linkedOps === 'undefined') return;
      const range = linkedOps.get(op);
      if (!range || range.episodeId !== episode.episodeId) return;
      const link = linkedLinks.get(linkedKey(range));
      const ref = step.ops.slice(0, entry.opIndex).findLast(item => item.op === 'refer');
      if (!ref || !link) return;
      const prior = link.sources.filter(({target, versions}) =>
        versions.length === 1 && versions[0] === 0 && Object.keys(target).length === 1 &&
        ref.ids.includes(target.id));
      if (prior.length !== 1) return;
      const source = wb.objs.get(prior[0].target.id);
      const origin = source?.linked?.at(-1);
      if (!origin || origin.episodeId === episode.episodeId || !['write','equation'].includes(source.op))
        return;
      if (linkedSource(prior[0], episode.episodeId).live) return source.id;
    }

    // An earlier statement has no local version. Check its original link
    // without treating a missing or superseded local source as permission.
    function inputs(op, episode) {
      if (typeof linkedOps === 'undefined') return;
      const range = linkedOps.get(op);
      return range?.episodeId === episode.episodeId
        ? linkedLinks.get(linkedKey(range))?.sources : undefined;
    }
    function priorStatement(source, episode) {
      if (typeof linkedSource !== 'function' || source.versions.length !== 1 ||
          source.versions[0] !== 0 || Object.keys(source.target).length !== 1) return false;
      const item = wb.objs.get(source.target.id);
      return item?.linked?.length && ['write', 'equation'].includes(item.op) &&
        item.linked.at(-1).episodeId !== episode.episodeId && linkedSource(source, episode.episodeId).live;
    }

    // Only the next inference from one explicit cell can retain its figure.
    // Never walk back through a chain of proof rows.
    function inference(episode, step, entry, op, direct) {
      const table = wb.objs.get(op.id)?.table;
      const cell = table?.cells.get(op.id);
      if (!cell || table.item.room) return;
      const refs = inputs(op, episode);
      const members = refs?.filter(s => s.target.id === table.item.id && s.target.members?.length === 1);
      if (members?.length !== 1 || refs.some(s => s !== members[0] && !priorStatement(s, episode))) return;
      const id = members[0].target.members[0];
      const from = table.cells.get(id);
      if (!from || from.row + 1 !== cell.row || from.column !== cell.column ||
          !direct.some(ids => ids.length === 1 && ids[0] === id)) return;
      const statement = step.ops.slice(0, entry.opIndex).findLast(o => o.id === id);
      if (!statement || statement.groupId !== op.groupId || statement.cue?.sentenceId !== entry.sentenceId)
        return;
      const earlier = inputs(statement, episode);
      if (earlier?.length !== 1 || Object.keys(earlier[0].target).length !== 1) return;
      const image = wb.objs.get(earlier[0].target.id);
      const live = image?.linked?.at(-1);
      if (image?.op === 'image' && live?.episodeId === episode.episodeId &&
          live.version === earlier[0].versions[0]) return [...direct, [image.id]];
    }

    // A caption and the reason in the same table row belong to their line.
    // Across sentences require a direct, versioned link to the preceding line.
    function activeSources(episode, step, entry, op) {
      const direct = sources(episode, step, entry, op);
      if (!op.groupId) return direct;
      const inferred = inference(episode, step, entry, op, direct);
      if (inferred) return inferred;
      const prior = step.ops[entry.opIndex - 1];
      // Concluding equation names both its given and its justification.
      // Follow the explicit link from the given, not an arbitrary chain.
      if (op.op === 'equation') {
        const given = step.ops[entry.opIndex - 2];
        if (given?.op !== 'write' || prior?.op !== 'write' ||
            ![given, prior].every(o => o.groupId === op.groupId &&
              direct.some(ids => ids.length === 1 && ids[0] === o.id) &&
              wb.objs.get(o.id)?.ready && !wb.objs.get(o.id).table) ||
            direct.length !== 2) return direct;
        const at = episode.timeline.entries.find(e => e.stepId === step.id &&
          e.opIndex === entry.opIndex - 2 && e.startMs <= entry.startMs);
        const earlier = at && sources(episode, step, at, given);
        const id = earlier?.[0]?.[0];
        return earlier?.length === 1 && earlier[0].length === 1 && wb.objs.get(id)?.op === 'image'
          ? [...direct, [id]] : direct;
      }
      if (
        !prior ||
        prior.groupId !== op.groupId ||
        !prior.cue ||
        !wb.objs.get(prior.id)?.ready
      )
        return direct;
      const caption =
        prior.op === 'equation' &&
        op.cue.text === prior.cue.text &&
        (op.cue.occurrence ?? 1) === (prior.cue.occurrence ?? 1);
      const sameRow = episode.program.boardView?.tables?.some(table => {
        const cell = table.cells.find(c => c.id === op.id);
        return cell && table.cells.some(c => c.id === prior.id && c.row === cell.row);
      });
      // One hop only, never a new group or step.
      const continuation =
        direct.length === 1 &&
        direct[0].length === 1 &&
        direct[0][0] === prior.id &&
        (prior.op === 'write' || caption) &&
        !wb.objs.get(prior.id).table &&
        !wb.objs.get(op.id)?.table;
      if (prior.cue.sentenceId !== entry.sentenceId && !continuation) return direct;
      if (!sameRow && (direct.length ? !continuation : !caption)) return direct;
      const from = episode.timeline.entries.find(
        e =>
          e.stepId === entry.stepId &&
          e.opIndex === entry.opIndex - 1 &&
          e.sentenceId === prior.cue.sentenceId &&
          e.startMs <= entry.startMs,
      );
      const earlier = from ? sources(episode, step, from, prior) : [];
      if (!direct.length && !sameRow) return earlier;
      if (
        sameRow &&
        !direct.every((ids, i) => {
          if (ids.length) return ids.length === 1 && earlier.some(group =>
            group.length === 1 && group[0] === ids[0]);
          const ref = inputs(op, episode)?.[i];
          return ref && priorStatement(ref, episode) && inputs(prior, episode)?.some(other =>
            other.target.id === ref.target.id && priorStatement(other, episode));
        })
      )
        return direct;
      // The reason can cite just the same theorem as its statement.
      // Resolve the same direct inference, never the previous row's reason.
      if (sameRow && from) {
        const linked = inference(episode, step, from, prior, earlier);
        if (linked) return [...direct, linked.at(-1)];
      }
      if (!direct.length) return earlier;
      const pictures = earlier.filter(ids => ids.length === 1 && wb.objs.get(ids[0])?.op === 'image');
      if (pictures.length !== 1 || direct.some(ids => ids.includes(pictures[0][0]))) return direct;
      return [...direct, ...pictures];
    }

    // In an older stacked comparison the opposite drawing can occupy
    // the entire space above this case. Only swap the presentation of
    // two distinct, grouped, still-live rasters introduced together.
    function opposite(episode, step, op, image, groups) {
      if (!op.groupId || groups.flat().length > 3 || typeof linkedOps === 'undefined') return;
      const index = episode.program.steps.indexOf(step);
      const pair = episode.program.steps[index - 1]?.ops;
      if (pair?.length !== 2 || !pair.every(p => p.op === 'image' && p.groupId && p.cue &&
          p.cue.sentenceId === pair[0].cue?.sentenceId)) return;
      const own = pair.find(p => p.id === image.id && p.groupId === op.groupId);
      const other = pair.find(p => p.groupId !== op.groupId);
      if (!own || !other || own.src === other.src || groups.flat().includes(other.id)) return;
      const range = linkedOps.get(op);
      const link = range && linkedLinks.get(linkedKey(range));
      if (!link || link.sources.some(s => (s.target.members ?? [s.target.id]).includes(other.id))) return;
      const sibling = wb.objs.get(other.id);
      if (!sibling?.ready || sibling.window || sibling.widget || sibling.table ||
          (typeof semanticRecords !== 'undefined' &&
           [...semanticRecords.values()].some(r => r.ids.includes(other.id)))) return;
      for (const pic of pair) {
        const original = linkedOps.get(pic);
        const live = wb.objs.get(pic.id)?.linked?.at(-1);
        if (!live || original?.episodeId !== episode.episodeId ||
            live.episodeId !== original.episodeId || live.version !== original.version) return;
      }
      // Only the first explanation of the one case, before any further
      // gesture or change to either object, may take over this slot.
      for (const prior of step.ops.slice(0, step.ops.indexOf(op))) {
        if (prior.op === 'mark' && prior.target?.id === own.id) continue;
        if (prior.op === 'write' && prior.groupId === own.groupId) continue;
        return;
      }
      return sibling;
    }

    // Only compare complete copies of the same version. Keep every operator,
    // number, unit and condition, including punctuation within mathematics.
    function statement(o) {
      if (o.op === 'equation') return o.spec.latex;
      if (o.op !== 'write') return null;
      return o.spec.text
        .trim()
        .replace(/^(?:المعطيات|المعطى|معطيات|givens?)\s*:\s*/iu, '')
        .replace(/(\\\))\s*[.۔]$/u, '$1');
    }

    function restated(source, work, inside) {
      const text = statement(source);
      const origin = source.linked?.at(-1);
      if (!text || !origin || typeof linkedLinks === 'undefined') return false;
      for (const o of wb.objs.values()) {
        if (
          o === source ||
          o === work ||
          o.op !== source.op ||
          !o.ready ||
          o.window ||
          o.table?.item.room ||
          !o.g.isConnected ||
          o.g.parentNode !== work.g.parentNode
        )
          continue;
        const current = o.linked?.at(-1);
        if (current?.episodeId !== origin.episodeId) continue;
        const link = linkedLinks.get(linkedKey(current));
        if (
          !link ||
          link.span ||
          !link.sources.some(
            s =>
              s.target.id === source.id &&
              Object.keys(s.target).length === 1 &&
              s.versions.length === 1 &&
              s.versions[0] === origin.version,
          )
        )
          continue;
        const style = getComputedStyle(o.g);
        if (
          style.visibility === 'visible' &&
          Number(style.opacity) === 1 &&
          inside(o.g.getBoundingClientRect()) &&
          statement(o) === text
        )
          return true;
      }
      return false;
    }

    // A rectangle can slide vertically until it meets the edge or earlier ink.
    // Check the two margins first, then interior gaps, in screen pixels.
    function space(view, ink, w, h, gap) {
      const right = view.right - gap - w,
        bottom = view.bottom - gap - h;
      const columns = [view.left + gap, right, ...ink.map(b => b.right + gap)];
      for (const x of columns) {
        if (x < view.left + gap || x > right) continue;
        let y = view.top + gap;
        for (const b of ink) {
          if (b.right + gap <= x || x + w + gap <= b.left || b.bottom + gap <= y) continue;
          if (y + h + gap <= b.top) break;
          y = b.bottom + gap;
        }
        if (y <= bottom) return { x, y };
      }
    }

    // Last resort for a single distant raster. Slide the *clipped* SVG and
    // pen together inside the frame. The newly exposed strip has no future ink.
    // The canonical view, measurements, exports and media clock stay untouched.
    function canSlide(view, w, gap) {
      const frame = board.parentElement;
      if (
        frame?.id !== 'frame' ||
        frame.scrollTop ||
        frame.scrollLeft ||
        getComputedStyle(board).transform !== 'none' ||
        w + 2 * gap > view.right - view.left ||
        document.querySelector('#hit > *, #fb:not(:empty)') ||
        (typeof semanticRecords !== 'undefined' &&
          [...semanticRecords.values()].some(
            r =>
              r.g.getBoundingClientRect().bottom > view.top && r.g.getBoundingClientRect().top < view.bottom,
          ))
      )
        return;
      return true;
    }

    function reserveStrip(view, ink, reserve, work, groups, image, w, h, gap) {
      if (!canSlide(view, w, gap)) return;
      // An inline reference may only name a subset of a line's inputs.
      // No shift may hide another direct prerequisite or an interactive room.
      const ids = new Set(groups.flat());
      const version = work.linked?.at(-1);
      const link = version && linkedLinks.get(linkedKey(version));
      for (const source of link?.sources ?? [])
        for (const id of source.target.members ?? [source.target.id]) ids.add(id);
      let first = reserve.top;
      for (const id of ids) {
        const o = wb.objs.get(id);
        if (o === image) continue;
        if (!o?.ready || !o.g.isConnected || o.table || o.window || o.widget) return;
        const b = o.g.getBoundingClientRect();
        if (b.bottom > view.bottom || b.top < view.top || b.left < view.left || b.right > view.right) return;
        first = Math.min(first, b.top);
      }
      for (const o of wb.objs.values()) {
        if (!o.window && !o.widget && !o.table) continue;
        const b = o.g.getBoundingClientRect();
        if (b.bottom > view.top && b.top < view.bottom) return;
      }
      const end = Math.max(...ink.map(b => b.bottom));
      let shift = Math.ceil(end + gap * 2 + h - view.bottom);
      if (shift <= 0) return;
      // Match the camera's ten-unit edge clearance. A larger picture
      // gutter here could skip a valid gap and lose a previous line.
      const edge = 10 * board.getScreenCTM().d;
      for (const b of ink) {
        if (b.top < view.top + shift + edge && b.bottom > view.top + shift - edge)
          shift = Math.ceil(b.bottom + edge - view.top);
      }
      if (first < view.top + shift + edge) return;
      return { dy: -shift, x: (view.left + view.right - w) / 2, y: view.bottom - gap - h };
    }

    // Try the free side margin before the space below an unfinished table.
    // Only unused grid below the active row may leave the viewport. All actual
    // cells, earlier ink and the pen envelope move together at the same scale.
    function reframe(view, work, occupied, reserve, w, h, gap) {
      if (!canSlide(view, w, gap) || h + gap * 2 > view.bottom - view.top) return;
      const table = work.table,
        item = table?.item;
      const cell = table?.cells.get(work.id);
      if (table && (!cell || item.room || table.repeats.size)) return;
      const grid = item && wb.objs.get(item.id);
      const gridIds = new Set(item ? [item.id, ...item.lines] : []);
      const solid = [reserve];
      for (const { el, b } of occupied) {
        const id = el.getAttribute('data-id');
        const o = wb.objs.get(id);
        if (o?.window || o?.widget || (o?.table && o.table !== table)) return;
        if (!gridIds.has(id) || o?.table !== table) solid.push(b);
      }
      const m = board.getScreenCTM();
      if (table) {
        if (!grid?.ready || grid.op !== 'rect') return;
        const b = grid.g.getBoundingClientRect();
        solid.push({
          left: b.left,
          right: b.right,
          top: b.top,
          bottom: b.top + (cell.row + 1) * item.rowHeight * m.d,
        });
      }
      const dx = Math.ceil(view.left + 2 * gap + w - Math.min(...solid.map(b => b.left)));
      // Use the camera edge clearance in a tight portrait view.
      const edge = 10 * m.d;
      const dy = Math.ceil(view.top + 2 * edge + h - Math.min(...solid.map(b => b.top)));
      if (dx > 0 && solid.every(b => b.right + dx <= view.right - 2 * m.a))
        return { dx, x: view.left + gap, y: view.top + gap };
      if (!table || dy <= 0) return;
      // A raster already has a transparent border. In portrait allow a
      // tighter gutter only if every painted cell and the pen still fit.
      const x = (view.left + view.right - w) / 2;
      for (const margin of [edge, Math.max(2, 4 * m.d)]) {
        const shift = Math.ceil(dy - 2 * (edge - margin));
        if (shift > 0 && solid.every(b => b.bottom + shift <= view.bottom - 2 * m.d))
          return { dy: shift, x, y: view.top + margin };
      }
    }

    function slide({ dx = 0, dy = 0 }) {
      const style = document.createElement('style');
      const m = board.getScreenCTM();
      style.textContent =
        '#frame{overflow:hidden!important}#frame>svg#board{transform:translate(' + dx + 'px,' + dy + 'px)}';
      inset = { style, dx: dx / m.a, dy: dy / m.d, m };
      document.head.append(style);
      const moved = board.getScreenCTM();
      if (
        Math.abs(moved.f - m.f - dy) > 1 ||
        Math.abs(moved.e - m.e - dx) > 1 ||
        moved.a !== m.a ||
        moved.d !== m.d
      )
        clear();
    }

    function mirror(group, box, place, scale) {
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('data-evidence', group[0].id);
      svg.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden;user-select:none';
      Object.assign(svg.style, {
        left: place.x + 'px',
        top: place.y + 'px',
        width: box.width * scale + 'px',
        height: box.height * scale + 'px',
      });
      svg.setAttribute('viewBox', [box.left, box.top, box.width, box.height].join(' '));
      const root = document.createElementNS(ns, 'g');
      const m = group[0].g.parentNode.getScreenCTM();
      root.setAttribute('transform', 'matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].join(' ') + ')');
      for (const o of group) root.append(o.g.cloneNode(true));
      for (const el of root.querySelectorAll('*')) {
        for (const { name } of [...el.attributes])
          if (name === 'id' || (name.startsWith('data-') && name !== 'data-wb-italic'))
            el.removeAttribute(name);
      }
      svg.append(root);
      copies.push(svg);
      document.body.append(svg);
    }

    // A board seek is not proof of hearing. Only the host's completed
    // hold presents a question, outside the drawing and its camera.

    // For a completed horizontal equation, reclaim only explicit wide
    // math spaces on a presentation copy. Never rescale glyphs or touch
    // the original reveal, scroll position, selector boxes or pen path.
    function fitResult(o) {
      const plan = o.guidedPlan;
      if (!o.slide || o.table || o.userPan != null || o.tracePan != null ||
          plan?.kind !== 'equation' || plan.count < plan.currentLimit ||
          plan.currentLimit !== Math.max(...plan.stages.values()) ||
          o.linkedTones?.some(t => t.lines.length) || document.querySelector('#hit > *') ||
          [...semanticRecords.values()].some(r => r.ids.includes(o.id))) return;
      const at = linkedAt();
      if (!at || semanticWindows.some(e => {
        const ms = linkedElapsed(e, at);
        return ms >= -SEMANTIC_LEAD_MS && ms < e.endMs - e.startMs + SEMANTIC_LEAD_MS &&
          linkedNamed(e.op, o);
      })) return;
      const m = o.slide.parentNode.getScreenCTM(), b = plan.owner.getBoundingClientRect();
      const { left, width } = o.window;
      const x = m.e + left * m.a, w = width * m.a;
      if (!(b.width > w && x >= 0 && x + w <= innerWidth && b.top >= 0 && b.bottom <= innerHeight))
        return;
      const item = plan.owner.cloneNode(true);
      const spaces = item.querySelectorAll('mspace[width="1em"],mspace[width="2em"]');
      if (!spaces.length) return;
      for (const space of spaces) space.setAttribute('width', '0.4em');
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('data-fit', o.id);
      svg.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden;user-select:none';
      Object.assign(svg.style, {left: x + 'px', top: b.top + 'px', width: w + 'px', height: b.height + 'px'});
      svg.setAttribute('viewBox', [0, 0, width, b.height / m.d].join(' '));
      item.setAttribute('x', '0');
      item.setAttribute('y', '0');
      item.setAttribute('width', width);
      svg.append(item);
      copies.push(svg);
      document.body.append(svg);
      const ink = item.firstElementChild.getBoundingClientRect();
      if (!ink.width || ink.right > x + w || ink.height > b.height + 1) return clear();
      replacement = document.createElement('style');
      replacement.textContent = '#layer > [data-id="' + CSS.escape(o.id) + '"]{opacity:0!important}';
      document.head.append(replacement);
      if (Number(getComputedStyle(o.g).opacity) !== 0) clear();
    }

    function proofFor(episode, step, entry, op) {
      if (op.op !== 'refer') return;
      const tables = episode.program.boardView?.tables;
      if (op.ids.length === 2)
        return tables?.find(table => !table.room && op.ids.includes(table.id));
      if (op.ids.length !== 1 || !tables?.length) return;
      const next = step.ops[entry.opIndex + 1];
      if (next?.cue?.sentenceId !== entry.sentenceId || next.op !== 'write') return;
      const refs = inputs(next, episode);
      const cited = refs?.some(s => s.target.id === op.ids[0] && priorStatement(s, episode));
      if (cited) return tables.find(t => !t.room && t.cells.some(c => c.id === next.id) &&
        refs.some(s => s.target.id === t.id && s.target.members?.length &&
          s.target.members.every((id, i) => {
            const item = wb.objs.get(id);
            const live = item?.linked?.at(-1);
            return item?.ready && item.table?.item.id === t.id && live?.episodeId === episode.episodeId &&
              live.version === s.versions[i];
          })));
    }

    // Bridge just the silent lead-in between an explicit proof reference
    // and the very next cell citing that same still-painted statement.
    function carriesQuote(episodeId, sentenceId) {
      if (!last || copies.length !== 1 || inset || focus?.episodeId !== episodeId) return false;
      const episode = HOST_EPISODES.find(e => e.episodeId === episodeId);
      const step = episode?.program.steps.find(s => s.id === last.stepId);
      const ref = step?.ops[last.opIndex], next = step?.ops[last.opIndex + 1];
      const id = copies[0].getAttribute('data-evidence');
      if (ref?.op !== 'refer' || !ref.ids.includes(id) || next?.op !== 'write' ||
          next.cue?.sentenceId !== sentenceId || !proofFor(episode, step, last, ref)) return false;
      return inputs(next, episode)?.some(s => s.target.id === id && priorStatement(s, episode));
    }

    function draw() {
      if (
        !focus ||
        !CAMERA_CUE_LISTENER ||
        RECONSTRUCTING ||
        !HOST_CLOCK ||
        (typeof semanticCameraSettled !== 'undefined' && !semanticCameraSettled) ||
        (typeof linkedSelection !== 'undefined' && (linkedSelection || linkedShown)) ||
        document.querySelector('#native-effects > :not([visibility="hidden"]), #linked-trace > *')
      )
        return clear();
      const { episodeId, sentenceId } = focus;
      const episode = HOST_EPISODES.find(e => e.episodeId === episodeId);
      const clock = HOST_CLOCK.clock,
        state = clock.getState();
      if (!episode?.timeline || !sentenceId || !state.hasReading || state.episodeId !== episodeId)
        return clear();
      if (paused && !proofQuestion) return clear();
      const now = clock.nowMs();
      let entry;
      for (const e of episode.timeline.entries)
        if (e.sentenceId === sentenceId && e.startMs <= now && (!entry || e.startMs >= entry.startMs))
          entry = e;
      if (!entry) {
        if (!carriesQuote(episodeId, sentenceId)) clear();
        return;
      }
      const step = episode.program.steps.find(s => s.id === entry.stepId);
      const op = step?.ops[entry.opIndex];
      if (!op || op.cue?.sentenceId !== sentenceId) return clear();
      const proof = proofFor(episode, step, entry, op);
      if (!proof && op.op !== 'write' && op.op !== 'equation') return clear();
      // The caption can be inserted just before guidedTick finishes the
      // equation. Keep only the existing picture in its reserved position
      // until that hand-off. No extra ink is revealed or awaited.
      if (op === reservedCaption && last?.stepId === step.id && last.opIndex + 1 === entry.opIndex) {
        const prior = wb.objs.get(step.ops[last.opIndex].id);
        if (prior?.g.isConnected && (!prior.ready || !wb.objs.get(op.id)?.g.isConnected)) return;
      }
      const work = wb.objs.get(proof ? proof.id : op.id);
      if (!work?.g.isConnected || work.table?.item.room) return clear();
      if (last === entry) return;
      clear();
      if (work.window) {
        if (work.ready) {
          fitResult(work);
          last = entry;
        }
        return;
      }
      const groups = proof ? [] : activeSources(episode, step, entry, op);
      const quote = proof ? op.ids.find(id => id !== proof.id) : citation(episode, step, entry, op);
      if (quote && ['write','equation'].includes(wb.objs.get(quote)?.op) &&
          !groups.some(ids => ids.includes(quote))) groups.push([quote]);
      if (!groups.length) {
        last = entry;
        return;
      }
      const rect = board.getBoundingClientRect();
      const view = {
        left: Math.max(0, rect.left),
        top: Math.max(0, rect.top),
        right: Math.min(innerWidth, rect.right),
        bottom: Math.min(innerHeight, rect.bottom),
      };
      const inside = b =>
        b.width > 0 &&
        b.height > 0 &&
        b.left >= view.left - 1 &&
        b.right <= view.right + 1 &&
        b.top >= view.top - 1 &&
        b.bottom <= view.bottom + 1;
      const bounds = o => o.g.getBoundingClientRect();
      const m = board.getScreenCTM();
      const gap = Math.max(6, 14 * m.a);
      const box = work.guidedCueBox ?? work.bb;
      if (!box || !(box.w > 0 && box.h > 0) || getComputedStyle(work.g).visibility !== 'visible') return;
      // Reserve the authorized line (not later suffixes) from its first frame.
      // The guided pen points up and right. Only the nib protrudes on the left.
      const line = new DOMRect(box.x * m.a + m.e, box.y * m.d + m.f, box.w * m.a, box.h * m.d);
      if (!inside(line) || (work.ready && !inside(bounds(work)))) return;
      const reserve = {
        left: line.left - 10 * m.a,
        top: line.top - 56 * m.d,
        right: line.right + 56 * m.a,
        bottom: line.bottom + 10 * m.d,
      };
      const occupied = [...document.querySelectorAll('#layer > *, #pen, #hit > *')]
        .filter(el => el.id !== 'pen' || getComputedStyle(el).visibility === 'visible')
        .map(el => ({ el, b: el.getBoundingClientRect() }))
        .filter(({ b }) => b.bottom > view.top && b.top < view.bottom);
      let ink = [...occupied.map(({ b }) => b), reserve];
      const pending = [];
      for (const ids of groups) {
        const group = ids.map(id => wb.objs.get(id));
        if (
          !group.length ||
          group.some(
            o =>
              !o?.ready ||
              !o.g.isConnected ||
              o.id === op.id ||
              o.g.parentNode !== work.g.parentNode ||
              o.widget ||
              o.window ||
              o.table ||
              (!standalone(o) && !['rect', 'path', 'line', 'ellipse', 'connector'].includes(o.op)) ||
              (o.guidedPlan?.stages &&
                o.guidedPlan.currentLimit < Math.max(...o.guidedPlan.stages.values())) ||
              o.g.querySelector('script,iframe,video,audio,button,input,a') ||
              getComputedStyle(o.g).visibility !== 'visible',
          )
        )
          continue;
        if (!group.some(standalone) && group.length < 2) continue;
        const regions = group.map(bounds);
        if (regions.every(inside)) continue;
        const first = group[0];
        if (group.length === 1 && restated(first, work, inside)) continue;
        if (
          first.op === 'image' &&
          [...wb.objs.values()].some(
            o =>
              o.ready &&
              o.op === 'image' &&
              o.spec.src === first.spec.src &&
              JSON.stringify(o.spec.crop) === JSON.stringify(first.spec.crop) &&
              inside(bounds(o)),
          )
        )
          continue;
        const left = Math.min(...regions.map(b => b.left)) - 2,
          top = Math.min(...regions.map(b => b.top)) - 2;
        const width = Math.max(...regions.map(b => b.right)) + 2 - left;
        const height = Math.max(...regions.map(b => b.bottom)) + 2 - top;
        if (!(width > 4 && height > 4)) continue;
        pending.push({
          group,
          box: { left, top, width, height },
          raster: group.length === 1 && first.op === 'image',
        });
      }
      // A citation is optional. Reserve every existing source before trying it.
      const quoteIndex = quote ? pending.findIndex(item => item.group[0].id === quote) : -1;
      const extraQuote = quoteIndex >= 0 ? pending.splice(quoteIndex, 1)[0] : null;
      const rasters = pending.filter(item => item.raster);
      const sibling = rasters.length === 1 && !work.table && !document.querySelector('#hit > *')
        ? opposite(episode, step, op, rasters[0].group[0], groups) : null;
      const swap = sibling && occupied.some(({el, b}) => el === sibling.g && inside(b));
      // Compute a complete placement before painting. If the original order
      // fits, keep it. Otherwise try the diagram first with its other sources.
      const arrange = (items, reflow = false, extra = 0) => {
        let room = ink.slice();
        const plan = [];
        const taken = new Set();
        for (const { group, box, raster } of items) {
          if (group.some(o => taken.has(o.id))) continue;
          room.sort((a, b) => a.top - b.top);
          // Preserve standard sizes first. Only a large portrait proof
          // figure can trade a few percent for a fully visible row.
          const tight = reflow && work.table && box.width * 0.77 >= (view.right - view.left) * 0.6;
          for (const scale of raster ? (tight ? [1, 0.9, 0.8, 0.77] : [1, 0.9, 0.8]) : [1]) {
            const w = box.width * scale,
              h = box.height * scale;
            let place = extra && !plan.length ? null : space(view, room, w, h, gap);
            if (!place && scale <= 0.8 && episode.program.boardView && !plan.length) {
              if (!work.table) place = reserveStrip(view, room, reserve, work, groups, group[0], w, h, gap);
              if (!place && reflow) place = reframe(view, work, occupied, reserve, w, h + extra, gap);
            }
            if (!place) continue;
            const { dx = 0, dy = 0 } = place;
            if (dx || dy)
              room = room.map(b => ({
                left: b.left + dx,
                right: b.right + dx,
                top: b.top + dy,
                bottom: b.bottom + dy,
              }));
            plan.push({ group, box, place, scale, w, h });
            room.push(new DOMRect(place.x, place.y, w, h));
            group.forEach(o => taken.add(o.id));
            break;
          }
        }
        return plan;
      };
      // A linked caption on the very same spoken cue will need its own
      // pen clearance. Reserve a band, never the unrevealed text itself.
      const following = step.ops[entry.opIndex + 1];
      const caption = op.op === 'equation' && op.groupId && following?.op === 'write' &&
        view.right - reserve.right < (rasters[0]?.box.width ?? 0) + 2 * gap &&
        following.groupId === op.groupId && following.cue?.sentenceId === entry.sentenceId &&
        following.cue.text === op.cue.text &&
        (following.cue.occurrence ?? 1) === (op.cue.occurrence ?? 1) &&
        following.y > op.y && rasters.length === 1 &&
        inputs(following, episode)?.length === 1 &&
        inputs(following, episode)[0].target.id === op.id;
      const baseInk = ink;
      if (caption) {
        const size = following.size ?? 40;
        const foot = following.y + (size * 1.4 * following.text.split('\n').length) + 10;
        const bottom = foot * m.d + m.f;
        if (bottom <= view.bottom)
          ink = [...ink, new DOMRect(view.left, line.bottom, view.right - view.left, bottom - line.bottom)];
      }
      let plan = arrange(pending);
      if (ink !== baseInk && plan.length < pending.length) {
        ink = baseInk;
        plan = arrange(pending);
      }
      if (pending.some(o => o.raster) && plan.length < pending.length) {
        const pictures = pending.filter(o => o.raster);
        const other = pending.filter(o => !o.raster);
        const ordered = [...pictures, ...other];
        let next = arrange(ordered, true);
        if (work.table && pictures.length === 1 && other.length && next.length < ordered.length) {
          const stacked = arrange(ordered, true, other[0].box.height + 2 * gap);
          if (stacked.length > next.length && stacked[0].group === pictures[0].group) next = stacked;
        }
        if (
          next.some(o => o.group[0].op === 'image') &&
          plan.every(prev => next.some(o => o.group === prev.group))
        )
          plan = next;
      }
      if (swap && !plan.some(item => item.group === rasters[0].group)) {
        ink = [...occupied.filter(({el}) => el !== sibling.g).map(({b}) => b), reserve];
        const next = arrange([...rasters, ...pending.filter(o => !o.raster)]);
        if (next[0]?.group === rasters[0].group &&
            plan.every(prev => next.some(o => o.group === prev.group))) {
          replacement = document.createElement('style');
          replacement.textContent = '#layer > [data-id="' + CSS.escape(sibling.id) + '"]{opacity:0!important}';
          document.head.append(replacement);
          if (Number(getComputedStyle(sibling.g).opacity) === 0) plan = next;
          else replacement.remove();
        }
      }
      if (extraQuote && !plan.some(item => item.place.dx || item.place.dy)) {
        // Use the same bottom clearance for the table and its cells.
        const room = [...ink, ...plan.map(item => new DOMRect(item.place.x, item.place.y, item.w, item.h))];
        const grid = work.table && wb.objs.get(work.table.item.id);
        const {group, box} = extraQuote;
        const locate = items => space(view, items.sort((a,b) => a.top - b.top), box.width, box.height, gap);
        let place;
        if (grid && !work.table.item.room) {
          const b = bounds(grid);
          place = locate([...room, new DOMRect(b.left, b.top, b.width, b.height + 10 * m.d)]);
        }
        place ??= locate(room);
        if (place) mirror(group, box, place, 1);
      }
      for (const { group, box, place, scale } of plan) mirror(group, box, place, scale);
      if (plan[0]?.place.dx || plan[0]?.place.dy) slide(plan[0].place);
      if (caption && ink !== baseInk && !replacement && copies.length === 1 &&
          plan.length === 1 && plan[0].group === rasters[0].group)
        reservedCaption = following;
      if (proof && op.ids.length === 2 && copies.length === 1 && step.ops.at(-1) === op)
        proofQuestion = entry;
      last = work.ready || copies.length ? entry : null;
    }

    // A reference may already have a measured, readable copy beside the
    // whole proof. Report that actual visible rectangle to both hosts for
    // this cue alone. Keep original coordinates for gestures, traces and ink.
    function presentedCue(cue) {
      if (cue.phase !== 'after' || focus?.episodeId !== cue.episodeId || paused) return cue;
      const episode = HOST_EPISODES.find(e => e.episodeId === cue.episodeId);
      const step = episode?.program.steps.find(s => s.id === cue.stepId);
      const op = step?.ops[cue.opIndex];
      if (op?.op !== 'refer' || !episode.program.boardView?.tables?.length) return cue;
      draw();
      if (last?.stepId !== cue.stepId || last.opIndex !== cue.opIndex || inset ||
          copies.length !== 1 || !proofFor(episode, step, last, op)) return cue;
      const copy = copies[0];
      const id = copy.getAttribute('data-evidence');
      if (!op.ids.includes(id) || !copy.isConnected) return cue;
      const b = copy.getBoundingClientRect();
      const m = board.getScreenCTM(), view = board.viewBox.baseVal;
      if (!m || m.b || m.c || m.a <= 0 || m.d <= 0 || !b.width || !b.height) return cue;
      const x = (b.left - m.e) / m.a, y = (b.top - m.f) / m.d;
      const w = b.width / m.a, h = b.height / m.d;
      if (x < view.x || x + w > view.x + view.width || y < view.y ||
          y + h > view.y + view.height - 10) return cue;
      return { ...cue, boxes: cue.boxes.map(box => box.id === id ? { id, x, y, w, h } : box) };
    }
    const listen = wb.setCameraCueListener;
    wb.setCameraCueListener = function(listener, limit) {
      if (!listener) return listen.call(this, listener, limit);
      return listen.call(this, cue => {
        let visible = cue;
        try { visible = presentedCue(cue); } catch { clear(); }
        listener(visible);
      }, limit);
    };

    function refresh() {
      if (frame || !focus) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        try {
          draw();
        } catch {
          clear();
        }
      });
    }
    function invalidate() {
      clear();
      refresh();
    }
    // Observe the real clock and the verified player's lifecycle. Never delay
    // an acknowledgement or write to the original ink, camera or media clock.
    for (const name of [
      'loadEpisodes',
      'cancelPlayback',
      'seekTo',
      'playSentence',
      'setPaused',
      'syncClock',
      'trace',
    ]) {
      const original = wb[name];
      if (!original) continue;
      wb[name] = function (...args) {
        let carry = false;
        if (name === 'playSentence') {
          try { carry = carriesQuote(args[0], args[1]); } catch { clear(); }
        }
        if (name === 'loadEpisodes' || name === 'cancelPlayback') focus = null;
        if (name === 'seekTo' || name === 'playSentence') focus = { episodeId: args[0], sentenceId: args[1] };
        // The host maps taps through the canonical view. Translate exactly
        // once before restoring it. The temporary strip is never a trace target.
        if (name === 'trace' && args[0]?.action === 'list') return original.apply(this, args);
        if (name === 'trace' && inset && ['at', 'pan'].includes(args[0]?.action)) {
          const { dx, dy, m } = inset;
          const x = args[0].x - dx,
            y = args[0].y - dy;
          const band = board.viewBox.baseVal;
          const px = args[0].x * m.a + m.e,
            py = args[0].y * m.d + m.f;
          const onCopy = copies.some(node => {
            const b = node.getBoundingClientRect();
            return px >= b.left && px <= b.right && py >= b.top && py <= b.bottom;
          });
          if (onCopy || x < band.x || x >= band.x + band.width || y < band.y || y >= band.y + band.height)
            return { items: [] };
          const edge = dx
            ? band.x + band.width - args[0].x
            : dy > 0
              ? band.y + band.height - args[0].y
              : args[0].y - band.y;
          args[0] = {
            ...args[0],
            x,
            y,
            ...(args[0].action === 'at' && { reach: Math.min(args[0].reach, Math.max(0, edge)) }),
          };
        }
        if (!carry && name !== 'syncClock' && !(name === 'setPaused' && proofQuestion)) clear();
        const result = original.apply(this, args);
        refresh();
        return result;
      };
    }
    const changes = new MutationObserver(records => {
      if (!focus) return;
      if (
        records.some(
          r =>
            r.target === board ||
            r.target.id === 'layer' ||
            r.target.id === 'linked-trace' ||
            (r.target.parentNode?.id === 'native-effects' &&
              r.oldValue !== r.target.getAttribute('visibility')),
        )
      ) {
        // The next cell may be inserted between animation frames. Recheck
        // immediately so a valid strip does not blink off for one frame.
        try {
          const insertingCaption = reservedCaption && records.every(r =>
            r.target.id === 'layer' && !r.removedNodes.length && r.addedNodes.length === 1 &&
            r.addedNodes[0] === wb.objs.get(reservedCaption.id)?.g);
          if (!insertingCaption) clear();
          draw();
          refresh();
        } catch {
          clear();
        }
      }
    });
    changes.observe(board, {
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['viewBox', 'visibility'],
      childList: true,
    });
    new ResizeObserver(invalidate).observe(board);
  } catch {
    /* A legacy host can always continue without the optional layer. */
  }
})();
`;

export function withActiveEvidence(verifiedHtml: string): string {
  const anchor = '  attachWhiteboardBridge(window, window.__wb);';
  const offset = verifiedHtml.indexOf(anchor);
  if (offset < 0 || offset !== verifiedHtml.lastIndexOf(anchor)) return verifiedHtml;
  return verifiedHtml.slice(0, offset) + evidence + verifiedHtml.slice(offset);
}
