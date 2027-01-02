import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importFile, detect } from '../skills/seecode/scripts/lib/importers/import.mjs';
import { renderSpec } from '../skills/seecode/scripts/lib/render.mjs';
import { parseDrawio, parseExcalidraw, MAX_CELLS } from '../skills/seecode/scripts/lib/importers/canvas.mjs';
import { parseCompose } from '../skills/seecode/scripts/lib/importers/compose.mjs';
import { clean } from '../skills/seecode/scripts/lib/importers/common.mjs';

const FIX = fileURLToPath(new URL('./fixtures/', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'sc-import-'));

const EXPECT = {
  'flow.mmd': ['flowchart', 7, 6], 'seq.mmd': ['sequence', 3], 'er.mmd': ['er', 3, 2], 'class.mmd': ['uml-class', 4, 3],
  'state.mmd': ['state', 5, 5], 'gantt.mmd': ['gantt', 2], 'pie.mmd': ['bar'], 'mind.mmd': ['tree'], 'journey.mmd': ['journey'],
  'timeline.mmd': ['timeline', 3], 'quad.mmd': ['quadrant'], 'sankey.mmd': ['sankey'], 'xy.mmd': ['bar'], 'c4.mmd': ['architecture', 4, 3],
  'arch.mmd': ['architecture', 2, 1], 'deps.dot': ['dependency', 5, 4], 'seq.puml': ['sequence', 3], 'class.puml': ['uml-class', 2, 1],
  'comp.puml': ['deployment', 3, 2], 'act.puml': ['flowchart', 6], 'net.d2': ['architecture', 4, 3], 'tables.d2': ['db-schema', 2, 1],
  'board.drawio': ['architecture', 4, 3], 'sketch.excalidraw': ['flowchart', 2, 1], 'model.dsl': ['architecture', 4, 3],
  'refund.bpmn': ['swimlane', 5, 4], 'schema.sql': ['db-schema', 3, 2], 'schema.prisma': ['db-schema', 2, 1], 'schema.dbml': ['db-schema', 2, 1],
  'api.yaml': ['architecture', 4, 3], 'docker-compose.yml': ['architecture', 5, 5], 'sales.csv': ['bar'], 'flows.csv': ['sankey'], 'trend.csv': ['line'], 'readme.md': ['flowchart', 3, 2],
};

for (const f of readdirSync(FIX, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name)) {
  test(`import ${f}`, () => {
    const [type, count, edges] = EXPECT[f] || [];
    const r = importFile(join(FIX, f), { out: join(out, `${f.replace(/\W/g, '_')}.json`) });
    assert.equal(r.ok, true, JSON.stringify(r));
    if (type) assert.equal(r.type, type);
    if (count !== undefined) assert.equal(r.count, count);
    if (edges !== undefined) assert.equal(r.edges, edges);
    const spec = JSON.parse(readFileSync(r.draft, 'utf8'));
    const rr = renderSpec(spec, { specPath: r.draft });
    assert.equal(rr.ok, true, JSON.stringify(rr.problems));
    const bad = (rr.result.problems || []).filter((p) => p.code.startsWith('E_'));
    assert.deepEqual(bad, []);
  });
}

test('format detection sniffs content when the extension is generic', () => {
  assert.equal(detect('x.txt', 'digraph { a -> b }'), 'dot');
  assert.equal(detect('x.txt', '@startuml\nA -> B\n@enduml'), 'plantuml');
  assert.equal(detect('x.txt', 'sequenceDiagram\nA->>B: hi'), 'mermaid');
  assert.equal(detect('x.json', '{"openapi":"3.0.0","paths":{}}'), 'openapi');
  assert.equal(detect('x.xml', '<mxfile><diagram/></mxfile>'), 'drawio');
});

test('YAML other than OpenAPI and Compose is not mistaken for D2', () => {
  const k8s = 'spec:\n  containers:\n    - name: redis\n      command: redis-server --appendonly yes\n';
  assert.equal(detect('deploy.yml', k8s), null);
  assert.equal(detect('ci.yaml', 'jobs:\n  test:\n    steps:\n      - run: npm test -- --coverage\n'), null);
  assert.equal(detect('api.yaml', 'openapi: 3.0.0\npaths: {}\n'), 'openapi');
  assert.equal(detect('x.txt', 'api -> db: reads'), 'd2');
  // no file name (text passed to the API): YAML is told apart by its nesting
  assert.equal(detect('', k8s), null);
  assert.equal(detect('', 'steps:\n- run: npm test -- --coverage\n'), null);
  for (const f of ['net.d2', 'tables.d2']) assert.equal(detect('', readFileSync(join(FIX, f), 'utf8')), 'd2', f);
});

test('Compose is detected by file name, or by a service with an image or a build', () => {
  const compose = 'services:\n  api:\n    build: .\n    depends_on: [redis]\n  redis:\n    image: redis:7\n    command: redis-server --appendonly yes\n';
  for (const f of ['stack.yml', 'stack.yaml', '']) assert.equal(detect(f, compose), 'compose', f);
  for (const f of ['compose.yaml', 'compose.prod.yml', 'docker-compose.yml', 'docker-compose.override.yml', 'docker-compose-dev.yaml']) assert.equal(detect(f, 'services:\n  api:\n    ports: ["80:80"]\n'), 'compose', f);

  const symfony = 'parameters:\n    locale: en\nservices:\n    _defaults:\n        autowire: true\n    App\\:\n        resource: "../src/"\n    App\\Service\\Mailer:\n        arguments:\n            image: "--logo"\n';
  const gitlab = 'image: node:22\nservices:\n  - postgres:16\n  - name: redis:7\n    alias: cache\ntest:\n  image: node:22\n  services:\n    - docker:dind\n  script:\n    - npm test -- --coverage\n';
  const github = 'jobs:\n  test:\n    services:\n      db:\n        image: postgres:16\n    steps:\n      - run: npm test -- --coverage\n';
  assert.equal(detect('services.yaml', symfony), null);
  assert.equal(detect('.gitlab-ci.yml', gitlab), null);
  assert.equal(detect('ci.yml', github), null);
  for (const t of [symfony, gitlab, github]) assert.equal(detect('', t), null);
});

test('compose: services, stores, depends_on and networks', () => {
  const m = parseCompose(readFileSync(join(FIX, 'docker-compose.yml'), 'utf8'));
  const by = Object.fromEntries(m.nodes.map((n) => [n.id, n]));
  assert.equal(m.title, 'shop');
  assert.deepEqual(m.nodes.map((n) => n.sub), ['nginx:1.27', './api', './worker', 'postgres:16', 'redis:7']);
  assert.deepEqual(m.nodes.filter((n) => n.kind === 'store').map((n) => n.id), ['db', 'cache']);
  assert.deepEqual(m.edges.map((e) => `${e.from}>${e.to}`), ['web>api', 'api>db', 'api>cache', 'worker>cache', 'worker>db']);
  assert.deepEqual(m.groups.map((g) => g.label), ['frontend', 'backend']);
  assert.equal(by.web.group, 'g_frontend');
  assert.equal(by.worker.group, 'g_backend');
  assert.equal(by.api.group, undefined, 'a service on several networks stays outside the groups');
  assert.ok(m.notes.includes('on several networks, so left outside the groups: api (frontend, backend)'), m.notes.join('\n'));
  assert.ok(m.notes.includes('services that publish ports: web'), m.notes.join('\n'));
});

test('compose: environment values, build args and URL credentials never leave the file', () => {
  const r = importFile(join(FIX, 'docker-compose.yml'), { out: join(out, 'secrets.json') });
  assert.doesNotMatch(JSON.stringify(r) + readFileSync(r.draft, 'utf8'), /s3cret|NPM_TOKEN|DATABASE_URL|POSTGRES_PASSWORD/);
  const git = parseCompose('services:\n  a:\n    build: https://bot:s3cret@example.com/acme/app.git\n');
  assert.equal(git.nodes[0].sub, 'https://example.com/acme/app.git');
  assert.throws(() => parseCompose('services:\n  a:\n    environment:\n      KEY: "s3cret\n'), (e) => !/s3cret/.test(e.message) && /line 4/.test(e.message));
});

test('compose: indentation is read from the file', () => {
  const doc = ['services:', '>web:', '>>image: nginx', '>>depends_on:', '>>>- db', '>db:', '>>image: mysql:8', ''].join('\n');
  const want = parseCompose(doc.replaceAll('>', '  '));
  assert.equal(want.edges.length, 1);
  for (const pad of [' ', '   ', '    ', '        ']) assert.deepEqual(parseCompose(doc.replaceAll('>', pad)), want);
  assert.deepEqual(parseCompose(doc.replaceAll('>', '  ').replaceAll('\n', '\r\n')), want);
  assert.throws(() => parseCompose('services:\n    web:\n        image: nginx\n  db:\n    image: mysql\n'), /uneven indentation near line 4/);
});

test('compose: only databases, caches, queues and object stores are stores', () => {
  const kind = (image) => parseCompose(`services:\n  x:\n    image: ${image}\n`).nodes[0].kind;
  for (const i of ['postgres', 'postgres:16-alpine', 'docker.io/bitnami/postgresql:16', 'localhost:5000/mysql', 'redis/redis-stack-server', 'confluentinc/cp-kafka:7.6.0', 'mcr.microsoft.com/mssql/server:2022-latest', 'rabbitmq:3-management', '"mongo:7"', 'redis@sha256:0a1b']) assert.equal(kind(i), 'store', i);
  for (const i of ['nginx', 'mongo-express', 'provectuslabs/kafka-ui', 'postgres-exporter', 'acme/server', 'redis/app:1']) assert.equal(kind(i), undefined, i);
});

test('compose: anchors, extends, include and unknown dependencies are noted, not resolved', () => {
  const m = parseCompose('include: [infra.yml]\nx-app: &app\n  image: acme/app\nservices:\n  api:\n    <<: *app\n    depends_on: [db, queue]\n  job:\n    extends: { file: base.yml, service: job }\n  db: { image: "postgres:16", ports: ["5432:5432"] }\n');
  assert.deepEqual(m.nodes.map((n) => [n.id, n.sub]), [['api', undefined], ['job', undefined], ['db', 'postgres:16']]);
  assert.deepEqual(m.edges, [{ from: 'api', to: 'db' }]);
  const notes = m.notes.join('\n');
  for (const re of [/ports: db/, /aren't in this file: queue/, /anchors .*: api$/m, /"extends" isn't followed: job/, /"include"/]) assert.match(notes, re);
});

test('compose: content on the "---" line is read, and only the first document', () => {
  const ids = (src) => parseCompose(src).nodes.map((n) => n.id);
  assert.deepEqual(ids('--- {services: {web: {image: nginx}}}\n'), ['web']);
  assert.deepEqual(ids('%YAML 1.2\n--- # shop\nservices:\n  web:\n    image: nginx\n---\nservices:\n  other:\n    image: nginx\n'), ['web']);
});

test('compose: hostile input fails or finishes quickly', () => {
  const start = performance.now();
  assert.throws(() => parseCompose(`services: ${'['.repeat(1e5)}`), /unclosed/);
  assert.throws(() => parseCompose(`services: ${'{a: '.repeat(1e5)}${'}'.repeat(1e5)}`), /nested too deeply/);
  assert.equal(parseCompose(`services:\n  a:\n    image: ${'<'.repeat(1e5)}\n`).nodes.length, 1);
  assert.ok(performance.now() - start < 3000);
});

test('compose: odd service names keep their links and still render', () => {
  const f = join(out, 'compose.yml');
  writeFileSync(f, 'services:\n  constructor:\n    image: a\n    depends_on: [api.v1, __proto__, 1st]\n  api.v1: { image: b }\n  api_v1: { image: c }\n  __proto__: { image: d }\n  1st:\n');
  const r = importFile(f, { out: join(out, 'odd.json') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.count, r.edges, r.problems], [5, 3, undefined]);
  // a quoted name folded over two lines
  assert.equal(parseCompose('services:\n  a b: { image: x }\n  c:\n    image: y\n    depends_on: ["a\\\n      \\ b"]\n').edges.length, 1);
  assert.equal(parseCompose('services: {}\n').error, 'no services in this compose file');
});

test('notes drawn on a sequence diagram are not repeated as import notes', () => {
  const f = join(out, 'noted.mmd');
  writeFileSync(f, 'sequenceDiagram\n  A->>B: GET /orders\n  Note over A,B: TLS only\n');
  const r = importFile(f, { out: join(out, 'noted.json') });
  assert.equal(r.notes, undefined);
  assert.equal(JSON.parse(readFileSync(r.draft, 'utf8')).notes[0].text, 'TLS only');
});

test('labels from imported files are data: tags stripped, length capped', () => {
  const r = importFile(join(FIX, 'board.drawio'), { out: join(out, 'b.json') });
  const spec = JSON.parse(readFileSync(r.draft, 'utf8'));
  assert.ok(spec.nodes.every((n) => !/[<>]/.test(n.label) && n.label.length <= 40));
});

const cell = (id, attrs, geo = 'x="0" y="0" width="80" height="40"') => `<mxCell id="${id}" ${attrs}><mxGeometry ${geo} as="geometry"/></mxCell>`;
const board = (cells) => `<mxfile><diagram><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}</root></mxGraphModel></diagram></mxfile>`;

test('draw.io: a cyclic parent chain imports instead of hanging', () => {
  const m = parseDrawio(board([cell('a', 'value="A" vertex="1" parent="b"'), cell('b', 'value="B" vertex="1" parent="a"')]));
  assert.equal(m.error, undefined);
  assert.equal(m.nodes.length, 2);
});

test('draw.io: repeated ids, bad geometry and oversized pages are clear errors', () => {
  assert.match(parseDrawio(board([cell('a', 'value="A" vertex="1" parent="1"'), cell('a', 'value="B" vertex="1" parent="1"')])).error, /repeats cell id "a"/);
  assert.match(parseDrawio(board([cell('a', 'value="A" vertex="1" parent="1"', 'x="1e400" y="0" width="80" height="40"')])).error, /geometry/);
  const many = Array.from({ length: MAX_CELLS + 1 }, (_, i) => `<mxCell id="c${i}" parent="1"/>`);
  assert.match(parseDrawio(board(many)).error, /limit/);
});

test('draw.io: edge direction follows the arrowheads', () => {
  const m = parseDrawio(board([
    cell('a', 'value="A" vertex="1" parent="1"'), cell('b', 'value="B" vertex="1" parent="1"', 'x="200" y="0" width="80" height="40"'),
    '<mxCell id="e1" edge="1" source="a" target="b" style="startArrow=classic;endArrow=none;" parent="1"/>',
    '<mxCell id="e2" edge="1" source="a" target="b" style="endArrow=none;" parent="1"/>',
  ]));
  assert.deepEqual(m.edges.map((e) => [e.from, e.to, e.kind]), [['b', 'a', undefined], ['a', 'b', 'muted']]);
});

test('excalidraw: repeated element ids are rejected; containerId text still labels a shape', () => {
  const rect = (id, x) => ({ id, type: 'rectangle', x, y: 0, width: 100, height: 50 });
  assert.match(parseExcalidraw({ elements: [rect('r', 0), rect('r', 200)] }).error, /repeats element id "r"/);
  const m = parseExcalidraw({ elements: [rect('r', 0), { id: 't', type: 'text', text: 'Hello', containerId: 'r', x: 0, y: 0, width: 40, height: 20 }] });
  assert.deepEqual(m.nodes.map((n) => n.label), ['Hello']);
});

test('imported labels decode HTML entities the way a browser would', () => {
  assert.equal(clean('A &mdash; B &rarr; C &hellip;'), 'A — B → C …');
  assert.equal(clean('Tom &amp; Jerry &copy; 2026'), 'Tom & Jerry © 2026');
  assert.equal(clean('&#x2014;&#X41;&#65;&#39;'), '—AA\'');
  assert.equal(clean('&#128;5'), '€5', '128–159 are windows-1252');
  assert.equal(clean('&unknown; stays'), '&unknown; stays');
});

test('a malformed numeric entity cannot fail the import', () => {
  assert.equal(clean('&#99999999;x'), '�x');
  assert.equal(clean('&#xD800;y'), '�y');
  assert.equal(clean('&#0;z'), '�z');
});

test('draw.io: an edge label cell labels its edge instead of becoming a node', () => {
  const m = parseDrawio(board([
    cell('a', 'value="API" vertex="1" parent="1"'), cell('b', 'value="DB" vertex="1" parent="1"', 'x="300" y="0" width="80" height="40"'),
    '<mxCell id="e" edge="1" source="a" target="b" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>',
    '<mxCell id="l" value="calls" style="edgeLabel;" vertex="1" connectable="0" parent="e"><mxGeometry x="-0.2" relative="1" as="geometry"><mxPoint as="offset"/></mxGeometry></mxCell>',
  ]));
  assert.deepEqual(m.nodes.map((n) => n.label), ['API', 'DB']);
  assert.equal(m.edges[0].label, 'calls');
});

test('draw.io: relative geometry resolves against the parent, plus its offset', () => {
  const m = parseDrawio(board([
    cell('p', 'value="Server" vertex="1" parent="1"', 'x="600" y="400" width="100" height="40"'),
    '<mxCell id="port" value="Port" vertex="1" parent="p"><mxGeometry x="1" y="0.5" width="10" height="10" relative="1" as="geometry"><mxPoint x="-5" y="-5" as="offset"/></mxGeometry></mxCell>',
  ]));
  const port = m.nodes.find((n) => n.label === 'Port');
  assert.deepEqual([port.x, port.y], [695, 415]);
});

test('mermaid state: repeated descriptions accumulate; an alias starts fresh', async () => {
  const { parseMermaid } = await import('../skills/seecode/scripts/lib/importers/mermaid.mjs');
  const m = parseMermaid('stateDiagram-v2\n[*] --> idle\nidle : First\nidle : Second\nbusy : Old\nstate "Busy" as busy\nbusy : New\nidle --> busy');
  const by = Object.fromEntries(m.nodes.map((n) => [n.id, n]));
  assert.equal(by.idle.sub, 'First · Second');
  assert.equal(by.busy.label, 'Busy');
  assert.equal(by.busy.sub, 'New');
});

test('mermaid state: a composite becomes a group, and its edges reach the inner entry and exit', async () => {
  const { parseMermaid } = await import('../skills/seecode/scripts/lib/importers/mermaid.mjs');
  const m = parseMermaid('stateDiagram-v2\n[*] --> Idle\nstate "Checking out" as Checkout {\n[*] --> Cart\nCart --> Payment\nPayment --> [*]\n}\nIdle --> Checkout\nCheckout --> Done');
  assert.deepEqual(m.groups, [{ id: 'g_Checkout', label: 'Checking out' }]);
  assert.deepEqual(m.nodes.filter((n) => n.group).map((n) => n.id), ['Cart', 'Payment']);
  assert.ok(!m.nodes.some((n) => n.id === 'Checkout'), 'the composite is not also a leaf box');
  const pairs = m.edges.map((e) => `${e.from}>${e.to}`);
  assert.ok(pairs.includes('Idle>Cart') && pairs.includes('Payment>Done'), pairs.join(' '));
});
