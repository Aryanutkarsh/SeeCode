// Big graphs stay one diagram: unplaced graphs past a dozen nodes (or grouped
// entity diagrams) are laid out as domain blocks packed into one canvas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render } from '../skills/seecode/scripts/lib/render/graph/graph.mjs';
import { importFile } from '../skills/seecode/scripts/lib/importers/import.mjs';

// A SaaS + shop schema: hubs (organizations, users, customers) referenced
// from every domain, like the databases people ask to see whole.
const SHOP = {
  organizations: [], users: ['organizations'], teams: ['organizations'], team_members: ['teams', 'users'],
  roles: ['organizations'], user_roles: ['users', 'roles'], permissions: [], role_permissions: ['roles', 'permissions'],
  sessions: ['users'], api_keys: ['users'], audit_logs: ['users', 'organizations'],
  customers: ['organizations'], addresses: ['customers'], categories: ['categories'], products: ['organizations', 'categories'],
  product_variants: ['products'], warehouses: ['organizations'], inventory: ['product_variants', 'warehouses'],
  carts: ['customers'], cart_items: ['carts', 'product_variants'], orders: ['customers', 'addresses'],
  order_items: ['orders', 'product_variants'], payments: ['orders'], refunds: ['payments'], shipments: ['orders', 'warehouses'],
  coupons: ['organizations'], order_coupons: ['orders', 'coupons'], reviews: ['products', 'customers'],
  plans: ['organizations'], subscriptions: ['customers', 'plans'], invoices: ['subscriptions'], invoice_lines: ['invoices'],
  webhooks: ['organizations'], webhook_deliveries: ['webhooks'], notifications: ['users'], files: ['users'],
  tags: [], product_tags: ['products', 'tags'], support_tickets: ['customers', 'users'], ticket_messages: ['support_tickets', 'users'],
};

function schema(tables, extra = {}) {
  const nodes = Object.entries(tables).map(([id, refs]) => ({
    id, label: id, fields: [['id', 'uuid', 'PK'], ...refs.map((r, i) => [`${r}_id${i ? i : ''}`, 'uuid', 'FK']), ['created_at', 'timestamptz']],
  }));
  const edges = Object.entries(tables).flatMap(([id, refs]) => refs.map((r, i) => [`${id}.${r}_id${i ? i : ''}`, `${r}.id`, '', 'many-one']));
  return { type: 'db-schema', title: 'Whole database', budget: 'off', nodes, edges, ...extra };
}

// n-box rect of every node, parsed from the SVG
function boxes(body) {
  const out = new Map();
  for (const m of body.matchAll(/data-sc-node="([^"]+)"[^>]*><rect class="n-mask" x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g)) {
    out.set(m[1], { x: +m[2], y: +m[3], w: +m[4], h: +m[5] });
  }
  return out;
}
const overlaps = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
const codes = (r) => r.problems.map((p) => p.code);

test('a 40-table schema renders as one landscape diagram with no warnings', () => {
  const r = render(schema(SHOP));
  assert.ok(codes(r).includes('I_DOMAINS'), codes(r).join());
  assert.deepEqual(r.problems.filter((p) => !p.code.startsWith('I_')), []);
  const b = boxes(r.body);
  assert.equal(b.size, 40);
  const list = [...b.values()];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) assert.ok(!overlaps(list[i], list[j], 24), 'tables keep apart');
  const [, , w, h] = r.viewBox;
  assert.ok(w / h > 1.2 && w / h < 2.6, `landscape, not a strip: ${w}x${h}`);
  assert.equal((r.body.match(/data-sc-edge=/g) || []).length, r.graph.edges.length, 'every FK is drawn');
});

test('the same input packs the same way every time', () => {
  assert.equal(render(schema(SHOP)).body, render(schema(SHOP)).body);
});

test('groups become domain blocks whose boxes hold only their own tables', () => {
  const dom = (id) => (/^(users|teams|team_members|roles|user_roles|permissions|role_permissions|sessions|api_keys|audit_logs|organizations|notifications|files)$/.test(id) ? 'identity'
    : /^(customers|addresses|orders|order_items|payments|refunds|order_coupons|coupons|carts|cart_items)$/.test(id) ? 'orders'
      : /^(plans|subscriptions|invoices|invoice_lines)$/.test(id) ? 'billing' : 'catalog');
  const spec = schema(SHOP);
  spec.nodes.forEach((n) => (n.group = dom(n.id)));
  spec.groups = ['identity', 'orders', 'billing', 'catalog'].map((id) => ({ id, label: id }));
  const r = render(spec);
  assert.deepEqual(r.problems.filter((p) => p.code === 'W_GROUP_OVERLAP' || p.code.startsWith('E_')), []);
  const groupBoxes = [...r.body.matchAll(/data-sc-group="([^"]+)"[^>]*><rect class="g-box[^"]*" x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g)]
    .map((m) => ({ id: m[1], x: +m[2], y: +m[3], w: +m[4], h: +m[5] }));
  assert.equal(groupBoxes.length, 4);
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) assert.ok(!overlaps(groupBoxes[i], groupBoxes[j]), `${groupBoxes[i].id} and ${groupBoxes[j].id} apart`);
});

test('a 114-table schema routes every link without a diagonal, fast', () => {
  const tables = { organizations: [], users: ['organizations'] };
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const d of ['identity', 'catalog', 'orders', 'billing', 'shipping', 'support', 'analytics', 'marketing', 'content', 'hr', 'finance', 'inventory']) {
    const own = [];
    if (d !== 'identity') { tables[`${d}_root`] = ['organizations']; own.push(`${d}_root`); } else own.push('users');
    for (let i = 0, k = 7 + Math.floor(rnd() * 4); i < k; i++) {
      const t = `${d}_t${i}`;
      const refs = [own[Math.floor(rnd() * own.length)]];
      if (rnd() < 0.25) refs.push('users');
      if (rnd() < 0.08) refs.push(Object.keys(tables)[Math.floor(rnd() * Object.keys(tables).length)]);
      tables[t] = [...new Set(refs)];
      own.push(t);
    }
  }
  const t0 = Date.now();
  const r = render(schema(tables));
  assert.ok(Date.now() - t0 < 8000, `rendered in ${Date.now() - t0}ms`);
  assert.deepEqual(r.problems.filter((p) => p.code.startsWith('E_') || p.code.startsWith('W_')), []);
  assert.ok(codes(r).includes('I_DOMAINS'));
});

test('small or hand-placed diagrams keep the layered layout', () => {
  const small = schema({ a: [], b: ['a'], c: ['a'], d: ['b'] });
  assert.ok(!codes(render(small)).includes('I_DOMAINS'));
  const placed = schema(SHOP);
  placed.nodes.forEach((n, i) => { n.row = Math.floor(i / 8); n.col = i % 8; });
  assert.ok(!codes(render(placed)).includes('I_DOMAINS'));
  assert.ok(!codes(render(schema(SHOP, { layout: 'layered' }))).includes('I_DOMAINS'));
  // layout:"domains" packs even a small, hand-placed one
  const forced = schema({ a: [], b: ['a'], c: ['a'], d: ['b'] }, { layout: 'domains' });
  forced.nodes.forEach((n, i) => { n.row = 0; n.col = i; });
  assert.ok(codes(render(forced)).includes('I_DOMAINS'));
});

test('flowcharts keep their ranks however long', () => {
  const nodes = Array.from({ length: 16 }, (_, i) => ({ id: `s${i}`, label: `Step ${i}` }));
  const edges = nodes.slice(1).map((n, i) => [`s${i}`, n.id]);
  assert.ok(!codes(render({ type: 'flowchart', nodes, edges })).includes('I_DOMAINS'));
});

test('foreign keys that reference one primary key share its row without a crowding warning', () => {
  const spec = schema({ users: [], sessions: ['users'], api_keys: ['users'], files: ['users'] }, { budget: undefined });
  spec.nodes.find((n) => n.id === 'users').row = 1;
  spec.nodes.find((n) => n.id === 'users').col = 1;
  spec.nodes.filter((n) => n.id !== 'users').forEach((n, i) => { n.row = i; n.col = 0; });
  assert.deepEqual(render(spec).problems.filter((p) => p.code === 'W_ROUTE_PORTS'), []);
});

test('importing a whole schema keeps it whole and says so', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-pack-'));
  const sql = Object.entries(SHOP).map(([t, refs]) => `create table ${t} (\n  id uuid primary key${refs.map((r, i) => `,\n  ${r}_id${i ? i : ''} uuid references ${r}(id)`).join('')}\n);`).join('\n\n');
  writeFileSync(join(dir, 'shop.sql'), sql);
  const r = importFile(join(dir, 'shop.sql'), { out: join(dir, 'shop.json') });
  assert.equal(r.ok, true);
  assert.equal(r.count, 40);
  assert.match(r.notes.join(' '), /ONE diagram/);
  assert.doesNotMatch(r.notes.join(' '), /pick a detail level|refine layout/);
  assert.doesNotMatch(r.next, /row\/col/);
});
