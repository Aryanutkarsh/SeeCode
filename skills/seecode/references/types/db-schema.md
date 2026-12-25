# db-schema

Physical tables, with typed columns and foreign-key lines between them.

**Nodes:** `{id,label,tag?:"TABLE",fields:[["col","type","PK|FK|UQ"],…],row,col}`. A string field such as `"col type FK"` also works.

**Edges:** `["table.col","table.col","","many-one"]`. The line attaches to those exact column rows. Use `many-one` for FK → PK.

**Placement**
- A referencing table sits beside the table it references, not stacked above it, so the lines run horizontally.
- Up to about 12 tables: place them by hand with `row`/`col`.
- **Whole database** (any size): ONE diagram, never several files. Set `"budget":"off"`, leave out `row`/`col`, give each table a `group` (its domain, e.g. `"billing"`) and list the domains in `groups` with labels. The renderer lays out each domain as a block and packs the blocks into one landscape canvas, and the viewer adds search, zoom and a minimap. Without groups it finds the domains itself. Don't add `row`/`col` later: that turns the domain layout off.

**Example**
```json
{"type":"db-schema","title":"Billing","nodes":[
 {"id":"accounts","label":"accounts","fields":[["id","uuid","PK"]],"row":0,"col":0},
 {"id":"invoices","label":"invoices","focal":true,"fields":[["id","uuid","PK"],["account_id","uuid","FK"]],"row":0,"col":1}],
 "edges":[["invoices.account_id","accounts.id","","many-one"]]}
```

From SQL, Prisma or DBML files: `SC import schema.sql` writes this spec for you.
