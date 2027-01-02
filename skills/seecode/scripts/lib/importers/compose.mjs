// Docker Compose files → architecture. The file is only data: nothing it
// points to (env_file, include, extends, ${VAR}, YAML anchors) is resolved,
// and environment values never reach the draft, the notes or an error message,
// because they often hold secrets.
import { clean as cleanText, makeId } from './common.mjs';

// ---- YAML subset -------------------------------------------------------------
// Block and flow maps and lists, quoted and plain scalars. Block scalars (| >)
// read as '' and aliases as ALIAS, since nothing here needs their content.
// Maps are Map objects, so a service may be called "constructor".
const ALIAS = Symbol('alias');
const MAX_DEPTH = 60;
const isItem = (text) => text === '-' || /^-\s/.test(text);

// Reads `s` up to a comment, tracking open quotes and brackets in `st`, and in
// `st.join` whether a trailing \ in double quotes joins the next line directly.
function scan(s, st, flow) {
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (st.q) {
      if (c === '\\' && st.q === '"') { i++; st.join = i === s.length; }
      else if (c === st.q) { if (c === "'" && s[i + 1] === "'") i++; else st.q = null; }
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
    else if ((c === '"' || c === "'") && /(^|[\s:,[{])$/.test(s.slice(Math.max(0, i - 1), i))) st.q = c;
    else if (flow && (c === '[' || c === '{')) st.depth++;
    else if (flow && (c === ']' || c === '}')) st.depth--;
  }
  return s.trimEnd();
}

const unquote = (s) => {
  if (s[0] === '"') return s.slice(1, s.lastIndexOf('"')).replace(/\\(.)/g, '$1');
  if (s[0] === "'") return s.slice(1, s.lastIndexOf("'")).replace(/''/g, "'");
  return s;
};

// "key: rest" → [key, rest], or null when the text has no key.
function splitKey(text) {
  const quoted = text.match(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*:(?=\s|$)/);
  if (quoted) return [unquote(quoted[1]), text.slice(quoted[0].length).trim()];
  if (/^["'[{]/.test(text)) return null;
  const at = text.search(/:(\s|$)/);
  return at > 0 ? [text.slice(0, at).trim(), text.slice(at + 1).trim()] : null;
}

export function readYaml(src) {
  const lines = src.replace(/^\uFEFF/, '').split(/\r?\n/);
  let i = 0, started = false;
  const fail = (what) => { throw new Error(`${what} near line ${Math.min(i + 1, lines.length)}`); };

  // The next line with content, or null at the end of the first document.
  const peek = () => {
    for (; i < lines.length; i++) {
      const text = lines[i].trim();
      if (!text || text[0] === '#' || (!started && text[0] === '%')) continue;
      if (/^(---|\.\.\.)(\s|$)/.test(lines[i])) {
        if (started) return null;
        started = true;
        // "--- {a: b}": the document may start on the marker's own line
        lines[i] = lines[i].replace(/^(---|\.\.\.)/, '   ');
        i--;
        continue;
      }
      started = true;
      return { indent: lines[i].search(/\S/), text };
    }
    return null;
  };
  const skipDeeper = (indent) => { for (let l = peek(); l && l.indent > indent; l = peek()) i++; };

  // The value written after "key:" or "- "; `indent` is where that key or dash is.
  const value = (rest, indent, depth, inList) => {
    let s = rest;
    for (let m; (m = s.match(/^[&!]\S*(\s+|$)/)); ) s = s.slice(m[0].length);
    if (!s || s[0] === '#') {
      i++;
      const l = peek();
      if (l && l.indent > indent) return block(l.indent, depth + 1);
      if (l && l.indent === indent && !inList && isItem(l.text)) return block(indent, depth + 1);
      return null;
    }
    if (/^[|>][-+\d]*(\s+#.*)?$/.test(s)) { i++; skipDeeper(indent); return ''; }
    const flow = s[0] === '[' || s[0] === '{';
    const st = { q: null, depth: 0 };
    const quoted = s[0] === '"' || s[0] === "'";
    const first = i++;
    let text = scan(s, st, flow);
    while ((flow || quoted) && (st.q || st.depth > 0)) {
      if (i >= lines.length) { i = first; fail('unclosed quote or bracket'); }
      if (st.join) text = text.slice(0, -1);
      else text += ' ';
      st.join = false;
      text += scan(lines[i++].trim(), st, flow);
    }
    if (flow) return readFlow(text, fail);
    if (quoted) return unquote(text);
    skipDeeper(indent); // a plain scalar may continue on deeper lines
    return text[0] === '*' ? ALIAS : text === '~' || text === 'null' ? null : text;
  };

  const block = (indent, depth) => {
    if (depth > MAX_DEPTH) fail('nested too deeply');
    const list = isItem(peek().text);
    if (!list && !splitKey(peek().text)) return value(peek().text, indent - 1, depth, true);
    const out = list ? [] : new Map();
    for (let l = peek(); l && l.indent >= indent; l = peek()) {
      if (l.indent > indent) fail('uneven indentation');
      if (isItem(l.text) !== list) { if (list) break; fail('unexpected list item'); }
      if (list) {
        const rest = l.text.slice(1).trimStart();
        if (splitKey(rest)) {
          // "- key: v" opens a map whose indentation is where the key starts
          const at = indent + l.text.length - rest.length;
          lines[i] = ' '.repeat(at) + rest;
          out.push(block(at, depth + 1));
        } else out.push(value(rest, indent, depth, true));
      } else {
        const kv = splitKey(l.text) || fail('expected "key: value"');
        out.set(kv[0], value(kv[1], indent, depth, false));
      }
    }
    return out;
  };

  const l = peek();
  if (!l) return null;
  const root = block(l.indent, 0);
  if (peek()) fail('uneven indentation');
  return root;
}

// [a, "b", {k: v}] on one line.
function readFlow(s, fail) {
  let i = 0;
  const ws = () => { while (/\s/.test(s[i] || '')) i++; };
  const scalar = () => {
    if (s[i] === '"' || s[i] === "'") {
      const m = s.slice(i).match(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')/) || fail('unclosed quote');
      i += m[0].length;
      return unquote(m[0]);
    }
    const from = i;
    while (i < s.length && !/[,[\]{}]/.test(s[i]) && !(s[i] === ':' && /[\s,[\]{}]|^$/.test(s[i + 1] || ''))) i++;
    const t = s.slice(from, i).trim();
    return t[0] === '*' ? ALIAS : t;
  };
  const read = (depth) => {
    if (depth > MAX_DEPTH) fail('nested too deeply');
    ws();
    const open = s[i];
    if (open !== '[' && open !== '{') return scalar();
    const close = open === '[' ? ']' : '}';
    const out = open === '[' ? [] : new Map();
    for (i++, ws(); s[i] !== close; ws()) {
      const from = i;
      const item = read(depth + 1);
      ws();
      let val = null;
      if (s[i] === ':') { i++; val = read(depth + 1); ws(); }
      if (open === '[') out.push(item);
      else out.set(String(item === ALIAS ? '*' : item), val);
      if (s[i] === ',') i++;
      else if (s[i] !== close || i === from) fail('unreadable [ ] or { } value');
    }
    i++;
    return out;
  };
  return read(0);
}

// ---- detection ---------------------------------------------------------------
const FILE_NAME = /^(docker-compose[\w.-]*|compose(\.[\w.-]+)?)\.ya?ml$/i;

// By name, or by a top-level `services:` map where a service has an image or a
// build. Symfony's services.yaml has the map but neither key; in GitLab CI,
// `services:` is a list and `image:` belongs to a job.
export function isCompose(name, text) {
  if (FILE_NAME.test(name)) return true;
  if (!/^["']?services["']?[ \t]*:/m.test(text)) return false;
  try {
    const services = readYaml(text)?.get?.('services');
    return services instanceof Map && [...services.values()].some((s) => s instanceof Map && (s.has('image') || s.has('build')));
  } catch { return false; }
}

// ---- model -------------------------------------------------------------------
// Databases, caches, queues and object stores, matched on the image's whole
// name so companions such as mongo-express or kafka-ui stay plain services.
const STORE = /^(cp-)?(cp-server|postgres|postgresql|postgis|timescaledb|pgvector|pgvecto-rs|mysql|mariadb|percona|mssql|mongo|mongodb|redis|valkey|keydb|dragonfly|memcached|kafka|redpanda|rabbitmq|nats|activemq|pulsar|elasticsearch|opensearch|solr|meilisearch|typesense|cassandra|scylla|couchdb|couchbase|clickhouse|influxdb|neo4j|cockroach|dynamodb|etcd|minio|seaweedfs|azurite|qdrant|weaviate|milvus|chroma)(-(server|db|ha|local|cluster|stack|stack-server|community-server))?$/;

function isStore(image) {
  const path = image.toLowerCase().replace(/@.*$/, '').replace(/\/server(?=:|$)/, ''); // mcr…/mssql/server
  return STORE.test(path.split('/').pop().replace(/:.*$/, ''));
}

// labels are short, so don't scan a hostile megabyte-long value for markup
const clean = (s, max) => cleanText(s.slice(0, 400), max);
const text = (v) => (typeof v === 'string' ? v : '');
// names in a list (`[a, b]`) or in the long form's keys (`a: { condition: … }`)
const names = (v) => (v instanceof Map ? [...v.keys()].filter((k) => k !== '<<') : Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);
const size = (v) => (v instanceof Map ? v.size : Array.isArray(v) ? v.length : v ? 1 : 0);
const hasAlias = (v) => v === ALIAS || (v instanceof Map ? [...v.values()].some(hasAlias) : Array.isArray(v) && v.some(hasAlias));
const some = (list, max = 12) => list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');

export function parseCompose(src) {
  const root = readYaml(src);
  const services = root instanceof Map ? root.get('services') : null;
  if (!(services instanceof Map) || !services.size) {
    return { error: 'no services in this compose file', ...(root instanceof Map && root.has('include') ? { fix: 'it only includes other files: import those instead' } : {}) };
  }
  const used = new Set();
  const list = [...services].filter(([name]) => name !== '<<').map(([name, s]) => {
    const id = /^[A-Za-z_][\w-]*$/.test(name) && !used.has(name) ? name : makeId(name, used);
    used.add(id);
    return { name, label: clean(name), id, s: s instanceof Map ? s : new Map(), alias: s === ALIAS };
  });
  const idOf = new Map(list.map((x) => [x.name, x.id]));
  const groups = new Map();
  const nodes = [], edges = [];
  const shared = [], ports = [], aliased = [], extending = [], missing = new Set();
  const undrawn = { volume: 0, 'environment entry': 0, env_file: 0, healthcheck: 0, link: 0 };

  for (const { label, id, s, alias } of list) {
    const image = text(s.get('image'));
    const build = s.get('build');
    // a git build context may carry credentials: https://user:token@host/…
    const context = text(build instanceof Map ? build.get('context') : build).replace(/\/\/[^/@\s]*@/, '//');
    const sub = clean(image.replace(/@sha256:.*$/, '') || context, 48);
    const node = { id, label, ...(sub ? { sub } : {}), ...(isStore(image) ? { kind: 'store' } : {}) };

    const nets = names(s.get('networks'));
    if (nets.length === 1) {
      if (!groups.has(nets[0])) groups.set(nets[0], { id: makeId(`g_${nets[0]}`, used), label: clean(nets[0], 32) });
      node.group = groups.get(nets[0]).id;
    } else if (nets.length > 1) shared.push(`${label} (${some(nets.map((n) => clean(n, 32)))})`);
    nodes.push(node);

    for (const dep of new Set(names(s.get('depends_on')))) {
      if (idOf.has(dep)) edges.push({ from: id, to: idOf.get(dep) });
      else missing.add(clean(dep));
    }

    if (size(s.get('ports'))) ports.push(label);
    if (s.has('extends')) extending.push(label);
    if (alias || s.has('<<') || ['image', 'build', 'depends_on', 'networks', 'ports'].some((k) => hasAlias(s.get(k)))) aliased.push(label);
    undrawn.volume += size(s.get('volumes'));
    undrawn['environment entry'] += size(s.get('environment'));
    undrawn.env_file += size(s.get('env_file'));
    undrawn.healthcheck += s.has('healthcheck') ? 1 : 0;
    undrawn.link += size(s.get('links'));
  }

  const plural = (n, w) => `${n} ${n === 1 ? w : w.endsWith('y') ? `${w.slice(0, -1)}ies` : `${w}s`}`;
  const counts = Object.entries(undrawn).filter(([, n]) => n).map(([w, n]) => plural(n, w));
  const notes = [
    ports.length && `services that publish ports: ${some(ports)}`,
    shared.length && `on several networks, so left outside the groups: ${some(shared)}`,
    counts.length && `not drawn: ${counts.join(', ')}`,
    missing.size && `depends_on names services that aren't in this file: ${some([...missing])}`,
    aliased.length && `YAML anchors aren't resolved, so these may be missing an image, links or networks: ${some(aliased)}`,
    extending.length && `"extends" isn't followed: ${some(extending)}`,
    root.has('include') && 'files under "include" aren\'t read; import them separately',
  ].filter(Boolean);
  const title = text(root.get('name'));
  return { kind: 'graph', hint: 'architecture', ...(title && !title.includes('$') ? { title: clean(title, 60) } : {}), nodes, edges, groups: [...groups.values()], notes };
}
