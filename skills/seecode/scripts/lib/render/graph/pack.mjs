// Large-graph layout. Past a dozen unplaced nodes the layered placement in
// graph.mjs puts a whole rank in one column, so forty tables that point at
// `users` become one tall strip nobody can read. Here the graph is cut into
// domains (the author's groups, else communities found by greedy
// modularity), each domain becomes a compact block of cells, and the blocks
// are packed into one landscape grid with closely linked domains side by side.
// Everything stays in one diagram: this exists so big inputs need no split.

export const PACK_MIN = 13; // smaller graphs keep the layered placement
const DOMAIN_MAX = 9; // nodes per auto-found domain
const ASPECT = 1.6; // target width : height of the whole diagram
const ENTITY_TYPES = new Set(['er', 'db-schema', 'uml-class']);
const NEVER = new Set(['flowchart', 'state', 'swimlane', 'medallion', 'dp-integration', 'it-state']);

// Pack when nothing is placed by hand and either the author grouped the nodes
// or the graph is big. Types that read as a flow keep their ranks unless the
// ranks would come out as one tall column.
export function shouldPack(spec, nodes, tallestRank) {
  if ((spec.lanes && spec.lanes.length) || spec.layout === 'layered') return false;
  if (spec.layout === 'domains') return true; // row/col are ignored then
  if (NEVER.has(spec.type)) return false;
  if (nodes.some((n) => n.row !== undefined || n.col !== undefined)) return false;
  const grouped = nodes.some((n) => n.group) || (spec.groups || []).some((g) => (g.nodes || []).length);
  if (nodes.length < PACK_MIN) return grouped && ENTITY_TYPES.has(spec.type);
  if (ENTITY_TYPES.has(spec.type) || grouped) return true;
  return tallestRank() > 6;
}

// Undirected weighted pairs between node indices.
function pairsOf(index, edges) {
  const w = new Map();
  for (const e of edges) {
    const a = index.get(e.from), b = index.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    const k = a < b ? `${a},${b}` : `${b},${a}`;
    w.set(k, (w.get(k) || 0) + 1);
  }
  return [...w].map(([k, v]) => [...k.split(',').map(Number), v]);
}

// Greedy modularity (Clauset, Newman and Moore, without the heap): merge the
// two linked communities with the largest gain until no merge gains or each
// would pass the cap. Deterministic: ties keep the earlier pair.
function communities(ids, pairs, cap) {
  const inSet = new Set(ids);
  const own = pairs.filter(([a, b]) => inSet.has(a) && inSet.has(b));
  const m = own.reduce((s, p) => s + p[2], 0);
  const comm = new Map(ids.map((i) => [i, { members: [i], deg: 0 }]));
  for (const [a, b, w] of own) { comm.get(a).deg += w; comm.get(b).deg += w; }
  let between = new Map();
  for (const [a, b, w] of own) between.set(`${a},${b}`, (between.get(`${a},${b}`) || 0) + w);
  while (m) {
    let best = null;
    for (const [k, w] of between) {
      const [a, b] = k.split(',').map(Number);
      const A = comm.get(a), B = comm.get(b);
      if (A.members.length + B.members.length > cap) continue;
      const dq = w / m - (A.deg * B.deg) / (2 * m * m);
      if (!best || dq > best.dq + 1e-12) best = { a, b, dq };
    }
    if (!best || best.dq <= 0) break;
    const A = comm.get(best.a), B = comm.get(best.b);
    A.members.push(...B.members);
    A.deg += B.deg;
    comm.delete(best.b);
    const next = new Map();
    for (const [k, w] of between) {
      let [a, b] = k.split(',').map(Number);
      if (a === best.b) a = best.a;
      if (b === best.b) b = best.a;
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      next.set(key, (next.get(key) || 0) + w);
    }
    between = next;
  }
  // a lone node joins the community it links to most, even past the cap
  const out = [...comm.values()].map((c) => c.members);
  const lone = out.filter((c) => c.length === 1);
  for (const c of lone) {
    const i = c[0];
    const tally = new Map();
    for (const [a, b, w] of own) {
      const o = a === i ? b : b === i ? a : null;
      if (o === null) continue;
      const home = out.find((x) => x !== c && x.includes(o));
      if (home) tally.set(home, (tally.get(home) || 0) + w);
    }
    const home = [...tally].sort((x, y) => y[1] - x[1])[0]?.[0];
    if (home) { home.push(i); c.length = 0; }
  }
  const linked = out.filter((c) => c.length);
  // nodes with no links at all share one block per cap
  const loose = linked.filter((c) => c.length === 1 && !own.some(([a, b]) => a === c[0] || b === c[0]));
  const rest = linked.filter((c) => !loose.includes(c));
  const flat = loose.flat();
  for (let i = 0; i < flat.length; i += cap) rest.push(flat.slice(i, i + cap));
  return rest.map((c) => c.sort((a, b) => a - b));
}

// Lay one domain out as a compact block: the best-linked node first, then
// each next node on the free cell closest to the neighbours already placed.
// Neighbours side by side along the flow axis cost least (lines run straight
// out of the field rows), a node between two neighbours costs a detour.
function placeDomain(members, pairs, dir) {
  const k = members.length;
  const [hx, hy] = dir === 'TB' ? [1.5, 1] : [1, 1.5];
  const side = Math.ceil(Math.sqrt(k));
  const maxC = dir === 'TB' ? side + 1 : side + 1, maxR = side + 1;
  const nb = new Map(members.map((i) => [i, []]));
  for (const [a, b, w] of pairs) if (nb.has(a) && nb.has(b)) { nb.get(a).push([b, w]); nb.get(b).push([a, w]); }
  const deg = (i) => nb.get(i).reduce((s, [, w]) => s + w, 0);
  const at = new Map();
  const taken = new Map();
  const left = [...members];
  while (left.length) {
    // most links into what is placed, then most links overall, then input order
    left.sort((a, b) => {
      const pa = nb.get(a).reduce((s, [o, w]) => s + (at.has(o) ? w : 0), 0);
      const pb = nb.get(b).reduce((s, [o, w]) => s + (at.has(o) ? w : 0), 0);
      return pb - pa || deg(b) - deg(a) || a - b;
    });
    const i = left.shift();
    if (!at.size) { at.set(i, [0, 0]); taken.set('0,0', i); continue; }
    const cells = [...at.values()];
    const r0 = Math.min(...cells.map((c) => c[0])), r1 = Math.max(...cells.map((c) => c[0]));
    const c0 = Math.min(...cells.map((c) => c[1])), c1 = Math.max(...cells.map((c) => c[1]));
    const cr = cells.reduce((s, c) => s + c[0], 0) / cells.length, cc = cells.reduce((s, c) => s + c[1], 0) / cells.length;
    let best = null;
    for (let r = r0 - 1; r <= r1 + 1; r++) {
      for (let c = c0 - 1; c <= c1 + 1; c++) {
        if (taken.has(`${r},${c}`)) continue;
        if (Math.max(r1, r) - Math.min(r0, r) + 1 > maxR || Math.max(c1, c) - Math.min(c0, c) + 1 > maxC) continue;
        let cost = 0.15 * (hx * Math.abs(c - cc) + hy * Math.abs(r - cr));
        for (const [o, w] of nb.get(i)) {
          if (!at.has(o)) continue;
          const [or, oc] = at.get(o);
          const dr = Math.abs(r - or), dc = Math.abs(c - oc);
          cost += w * (hx * dc + hy * dr + (dr && dc ? 0.4 : 0) + (blocked(taken, r, c, or, oc) ? 1.2 : 0));
        }
        if (!best || cost < best.cost - 1e-9) best = { r, c, cost };
      }
    }
    if (!best) best = { r: r1 + 1, c: c0 }; // the cap leaves no free cell: open a row
    at.set(i, [best.r, best.c]);
    taken.set(`${best.r},${best.c}`, i);
  }
  const cells = [...at.values()];
  const r0 = Math.min(...cells.map((c) => c[0])), c0 = Math.min(...cells.map((c) => c[1]));
  return {
    members,
    cells: new Map([...at].map(([i, [r, c]]) => [i, [r - r0, c - c0]])),
    rows: Math.max(...cells.map((c) => c[0])) - r0 + 1,
    cols: Math.max(...cells.map((c) => c[1])) - c0 + 1,
  };
}

// a node sits strictly between two cells on one row or column
function blocked(taken, r, c, or, oc) {
  if (r === or && Math.abs(c - oc) > 1) {
    for (let x = Math.min(c, oc) + 1; x < Math.max(c, oc); x++) if (taken.has(`${r},${x}`)) return true;
  }
  if (c === oc && Math.abs(r - or) > 1) {
    for (let y = Math.min(r, or) + 1; y < Math.max(r, or); y++) if (taken.has(`${y},${c}`)) return true;
  }
  return false;
}

// Cuts the graph into domains and lays each out as a block of local cells.
// Every node gets a row/col unique across blocks (the block index rides in
// col), which only keeps graph.mjs's one-node-per-cell check meaningful;
// packGeometry places the blocks in px.
export function packLayout(spec, nodes, edges, dir) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const pairs = pairsOf(index, edges);
  const home = new Map();
  for (const g of spec.groups || []) for (const id of g.nodes || []) if (index.has(id)) home.set(index.get(id), g.id);
  nodes.forEach((n, i) => n.group && home.set(i, n.group));
  // the author's groups first, in order of appearance, then found communities
  const domains = [];
  const byGroup = new Map();
  nodes.forEach((_, i) => {
    if (!home.has(i)) return;
    const g = home.get(i);
    if (!byGroup.has(g)) { byGroup.set(g, []); domains.push(byGroup.get(g)); }
    byGroup.get(g).push(i);
  });
  const free = nodes.map((_, i) => i).filter((i) => !home.has(i));
  if (free.length) domains.push(...communities(free, pairs, DOMAIN_MAX));
  const blocks = domains.map((d) => placeDomain(d, pairs, dir));
  const of = new Map();
  blocks.forEach((b, bi) => b.members.forEach((i) => of.set(i, bi)));
  const link = new Map();
  for (const [a, b, w] of pairs) {
    const x = of.get(a), y = of.get(b);
    if (x === y) continue;
    const k = x < y ? `${x},${y}` : `${y},${x}`;
    link.set(k, (link.get(k) || 0) + w);
  }
  blocks.forEach((b, bi) => {
    for (const [i, [r, c]] of b.cells) {
      nodes[i].row = r;
      nodes[i].col = bi * 1000 + c;
    }
  });
  return { blocks: blocks.map((b) => ({ ids: b.members.map((i) => nodes[i].id), cells: new Map([...b.cells].map(([i, rc]) => [nodes[i].id, rc])) })), link };
}

// Bottom-left packing into a frame `width` px wide: the most-linked domain
// first, each next one at the lowest spot that fits, pulled toward the
// domains it links to. Returns each block's x/y and the bounding size.
function packInto(blocks, width, gutter, weight) {
  const total = (i) => blocks.reduce((s, _, j) => s + (i === j ? 0 : weight(i, j)), 0);
  const pos = new Array(blocks.length);
  const done = [];
  const left = blocks.map((_, i) => i);
  while (left.length) {
    left.sort((a, b) => {
      const pa = done.reduce((s, d) => s + weight(a, d), 0), pb = done.reduce((s, d) => s + weight(b, d), 0);
      return pb - pa || total(b) - total(a) || blocks[b].nodes.length - blocks[a].nodes.length || a - b;
    });
    const i = left.shift();
    const b = blocks[i];
    let best = null;
    for (const x of new Set([0, ...done.map((d) => pos[d].x + blocks[d].w + gutter)])) {
      if (x > 0 && x + b.w > width + 0.5) continue;
      let y = 0;
      for (const d of done) {
        if (pos[d].x < x + b.w + gutter && x < pos[d].x + blocks[d].w + gutter) y = Math.max(y, pos[d].y + blocks[d].h + gutter);
      }
      let reach = 0;
      for (const d of done) {
        reach += weight(i, d) * (Math.abs(x + b.w / 2 - (pos[d].x + blocks[d].w / 2)) + Math.abs(y + b.h / 2 - (pos[d].y + blocks[d].h / 2)));
      }
      const cost = y * 2 + reach * 0.35;
      if (!best || cost < best.cost - 1e-9) best = { x, y, cost };
    }
    pos[i] = { x: best.x, y: best.y };
    done.push(i);
  }
  return { pos, w: Math.max(...blocks.map((b, i) => pos[i].x + b.w)), h: Math.max(...blocks.map((b, i) => pos[i].y + b.h)) };
}

// Place the blocks in px. Each block gets its own column widths and row
// heights (geometry() is graph.mjs's grid pass), then the blocks are packed
// at a range of frame widths and the packing that comes out nearest ASPECT
// with the least empty space wins. A gutter wider than any inner gap keeps
// the domains reading apart.
export function packGeometry(layout, byId, edges, { grouped, geometry }) {
  const gutter = grouped ? 128 : 112;
  const blocks = layout.blocks.map((b) => {
    const set = new Set(b.ids);
    const nodes = b.ids.map((id) => byId.get(id));
    for (const n of nodes) { n.row = b.cells.get(n.id)[0]; n.col = b.cells.get(n.id)[1]; }
    const g = geometry(nodes, edges.filter((e) => set.has(e.from) && set.has(e.to)));
    return { nodes, w: g.lastX, h: g.lastY, xs: g.channels.xs.slice(1, -1), ys: g.channels.ys.slice(1, -1) };
  });
  const weight = (a, b) => layout.link.get(a < b ? `${a},${b}` : `${b},${a}`) || 0;
  const used = blocks.reduce((s, b) => s + b.w * b.h, 0);
  const lo = Math.max(...blocks.map((b) => b.w));
  const hi = blocks.reduce((s, b) => s + b.w + gutter, -gutter);
  let best = null;
  for (let k = 0; k <= 24; k++) {
    const p = packInto(blocks, lo + ((hi - lo) * k) / 24, gutter, weight);
    const score = ((p.w * p.h) / used) * (1 + 2 * Math.abs(Math.log(p.w / p.h / ASPECT)));
    if (!best || score < best.score - 1e-9) best = { ...p, score };
  }
  blocks.forEach((b, i) => { b.x = best.pos[i].x; b.y = best.pos[i].y; });
  const xs = new Set(), ys = new Set();
  for (const b of blocks) {
    for (const n of b.nodes) { n.x += b.x; n.y += b.y; }
    b.xs.forEach((x) => xs.add(x + b.x));
    b.ys.forEach((y) => ys.add(y + b.y));
    xs.add(b.x - gutter / 2).add(b.x + b.w + gutter / 2);
    ys.add(b.y - gutter / 2).add(b.y + b.h + gutter / 2);
  }
  return {
    lastX: Math.max(...blocks.map((b) => b.x + b.w)),
    lastY: Math.max(...blocks.map((b) => b.y + b.h)),
    channels: { xs: [...xs].sort((a, b) => a - b), ys: [...ys].sort((a, b) => a - b) },
    domains: blocks.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, ids: b.nodes.map((n) => n.id) })),
  };
}
