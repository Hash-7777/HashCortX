// ==============================================================
// Every change to a system's records — checks
//
// Loads the real src/js/systems/changes.js and changes-view.js into a Node
// VM and holds them to their word: a save is compared with what was kept
// before it and every record added, changed or removed is written down, with
// who and when, and the books left out; a first save writes nothing; the
// list is capped; a change put back restores a removed record whole, undoes
// an edit only where the field still holds what the change gave it, and
// takes an added record out; the list draws escaped, newest first; and the
// mode notes every save and names who made the agent's, the import's and the
// undo's.
//
// Run with: npm run check:systems-changes
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ''}`); }
}

const box = { console }; box.window = box; vm.createContext(box);
vm.runInContext(src('js', 'systems', 'changes.js'), box, { filename: 'changes.js' });
vm.runInContext(src('js', 'systems', 'changes-view.js'), box, { filename: 'changes-view.js' });
const C = box.HCSystemsChanges, V = box.HCSystemsChangesView;
const plain = (v) => JSON.parse(JSON.stringify(v));
const memory = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

const spec = { id: 'sys_1', entities: { products: { name: 'Products', fields: [{ id: 'name', label: 'Product Name' }, { id: 'price', label: 'Price' }, { id: 'stock', label: 'Stock' }] }, invoices: { name: 'Invoices', fields: [] } } };
const before = { products: [{ id: 'p1', name: 'Blue Shirt', price: 120, stock: 4 }, { id: 'p2', name: 'Red Scarf', price: 60, stock: 2 }], invoices: [{ id: 'i1', total: 10 }] };

console.log('What a save changed:');
{
  const after = { products: [{ id: 'p1', name: 'Blue Shirt', price: 135, stock: 3 }, { id: 'p3', name: 'Green Cap', price: 40, stock: 9 }], invoices: [{ id: 'i1', total: 99 }] };
  const d = plain(C.diff(before, after, ['invoices']));
  const by = (a) => d.filter((e) => e.action === a);
  ok('an edit names only the fields that moved, each from what to what', by('edit').length === 1 && JSON.stringify(by('edit')[0].fields) === JSON.stringify({ price: [120, 135], stock: [4, 3] }) && by('edit')[0].name === 'Blue Shirt');
  ok('an added record is kept whole', by('add').length === 1 && by('add')[0].record.name === 'Green Cap');
  ok('a removed record is kept whole, so it can come back', by('delete').length === 1 && by('delete')[0].record.price === 60 && by('delete')[0].name === 'Red Scarf');
  ok('the books are left out: they are worked out, not edited', !d.some((e) => e.table === 'invoices'));
  ok('nothing changed, nothing written', C.diff(before, plain(before)).length === 0);
  const moved = plain(before); moved.products[0].stock = 3; moved.products[0].price = 125;
  const onlyPrice = plain(C.diff(before, moved, { tables: [], fields: { products: ['stock'] } }));
  ok('a field the app works out is left out of an edit: it follows from another change', onlyPrice.length === 1 && JSON.stringify(onlyPrice[0].fields) === JSON.stringify({ price: [120, 125] }));
  const onlyStock = plain(before); onlyStock.products[0].stock = 1;
  ok('...and a record whose only change is worked out is no change at all', C.diff(before, onlyStock, { tables: [], fields: { products: ['stock'] } }).length === 0);
  ok('a field that appears or goes is a change from or to empty', JSON.stringify(plain(C.diff({ t: [{ id: 'a', x: 1 }] }, { t: [{ id: 'a', y: 2 }] }))[0].fields) === JSON.stringify({ x: [1, null], y: [null, 2] }));
  ok('a record\'s name is what a person knows it by', C.nameOf({ id: 'o9', order_number: 'INV-1043' }) === 'INV-1043' && C.nameOf({ id: 'z' }) === 'z');
  ok('a stock move or a line by its product and what it was', C.nameOf({ id: 'm1', product: 'Shirt', reason: 'Count' }) === 'Shirt (Count)' && C.nameOf({ id: 'l1', product: 'Shirt', sale: 'S-000004' }) === 'Shirt (S-000004)');
}

console.log('\nKeeping them:');
{
  const st = memory();
  ok('a new system\'s first save writes nothing: there was nothing before it', C.note(st, spec, null, before).length === 0 && st.m.size === 0);
  const at = Date.UTC(2026, 11, 12, 9, 30);
  const after = plain(before); after.products[0].price = 99;
  const added = plain(C.note(st, spec, JSON.stringify(before), after, 'agent', ['invoices'], at));
  ok('each change says who made it, and when', added.length === 1 && added[0].by === 'agent' && added[0].at === '2026-12-12T09:30:00.000Z' && added[0].seq === 1);
  ok('...kept under the system\'s own key', C.read(st, 'sys_1').length === 1 && st.m.has('hashui_system_log_sys_1'));
  ok('one nobody knows is said to be the person\'s own', plain(C.note(st, spec, JSON.stringify(after), before, 'someone', []))[0].by === 'you');
  ok('numbers keep counting up', plain(C.read(st, 'sys_1')).map((e) => e.seq).join() === '1,2');
  const big = memory();
  let was = { t: [] };
  for (let i = 0; i < 30; i++) { const next = { t: [...was.t, { id: `r${i}` }] }; C.note(big, spec, JSON.stringify(was), next); was = next; }
  const many = { t: Array.from({ length: C.MAX_ENTRIES + 10 }, (_, i) => ({ id: `n${i}` })) };
  C.note(big, spec, JSON.stringify({ t: [] }), many);
  const kept = C.read(big, 'sys_1');
  ok('the list is capped, the oldest going first', kept.length === C.MAX_ENTRIES && kept[kept.length - 1].id === `n${C.MAX_ENTRIES + 9}`);
  C.forget(big, 'sys_1');
  ok('a system\'s changes can be forgotten with it', C.read(big, 'sys_1').length === 0);
}

console.log('\nPutting one back:');
{
  const del = plain(C.diff(before, { products: [before.products[0]] }))[0];
  const now = { products: [before.products[0]] };
  const r = plain(C.putBack(del, now));
  ok('a removed record comes back whole', r.ok && r.data.products.some((p) => p.id === 'p2' && p.price === 60 && p.stock === 2));
  ok('...without touching the records it was given', now.products.length === 1);
  ok('...and not twice', !C.putBack(del, r.data).ok && /already there/.test(C.putBack(del, r.data).reason));

  const after = plain(before); after.products[0].price = 135; after.products[0].stock = 3;
  const edit = plain(C.diff(before, after))[0];
  const back = plain(C.putBack(edit, after));
  ok('an edit is undone field by field', back.ok && back.data.products[0].price === 120 && back.data.products[0].stock === 4 && back.skipped.length === 0);
  const later = plain(after); later.products[0].stock = 7;
  const part = plain(C.putBack(edit, later));
  ok('a field changed again since is left alone, and named', part.ok && part.data.products[0].price === 120 && part.data.products[0].stock === 7 && part.skipped.join() === 'stock');
  const all = plain(later); all.products[0].price = 1;
  ok('when every field has moved since, nothing is put back, and it says so', !C.putBack(edit, all).ok && /changed again since/.test(C.putBack(edit, all).reason));

  const add = plain(C.diff({ products: [] }, { products: [{ id: 'p9', name: 'Hat' }] }))[0];
  const gone = plain(C.putBack(add, { products: [{ id: 'p9', name: 'Hat' }, { id: 'p1' }] }));
  ok('an added record is taken out', gone.ok && gone.data.products.length === 1 && gone.data.products[0].id === 'p1');
  ok('a record no longer there cannot be changed back', !C.putBack(edit, { products: [] }).ok && /not there any more/.test(C.putBack(edit, { products: [] }).reason));
  ok('a broken entry is refused, not guessed at', !C.putBack(null, {}).ok && !C.putBack({ table: 't', id: 'x', action: 'rename' }, { t: [{ id: 'x' }] }).ok);
}

console.log('\nA sale and its lines, put back together:');
{
  const st = memory();
  const empty = { sales: [], sale_lines: [] };
  const sold = { sales: [{ id: 's9', number: 'S-000009', total: 30 }], sale_lines: [{ id: 'l1', sale: 'S-000009', product: 'Mug' }, { id: 'l2', sale: 'S-000009', product: 'Cup' }, { id: 'l3', sale: 'S-000001', product: 'Old' }] };
  const beforeOther = { sales: [], sale_lines: [{ id: 'l3', sale: 'S-000001', product: 'Old' }] };
  C.note(st, spec, JSON.stringify(beforeOther), sold, 'you', [], Date.UTC(2026, 11, 12, 10));
  const all = C.read(st, 'sys_1');
  const saleEntry = all.find((e) => e.table === 'sales');
  const group = plain(C.withLines(all, saleEntry));
  ok('removing an added sale takes its lines with it, made in the same save', group.length === 3 && group.filter((e) => e.table === 'sale_lines').map((e) => e.id).sort().join() === 'l1,l2');
  const r = plain(C.putBackAll(C.withLines(all, saleEntry), plain(sold)));
  ok('...and leaves no line naming a sale that is not there, nor another sale\'s line', r.ok && r.data.sales.length === 0 && r.data.sale_lines.length === 1 && r.data.sale_lines[0].id === 'l3');
  ok('a line on its own is put back on its own', C.withLines(all, all.find((e) => e.id === 'l1')).length === 1);
  ok('when nothing can be put back, it says why', /not there any more/.test(C.putBackAll([{ action: 'edit', table: 'sales', id: 'zz', fields: {} }], empty).reason));
}

console.log('\nThe list:');
{
  const st = memory();
  const a1 = plain(before); a1.products[0].price = 135;
  C.note(st, spec, JSON.stringify(before), a1, 'you', [], Date.UTC(2026, 11, 12, 8));
  const a2 = plain(a1); a2.products.push({ id: 'p5', name: '<img src=x onerror=alert(1)>' });
  C.note(st, spec, JSON.stringify(a1), a2, 'agent', [], Date.UTC(2026, 11, 12, 9));
  const html = V.render(C.read(st, 'sys_1'), spec, C.WHO);
  ok('newest first', html.indexOf('Agent added') < html.indexOf('You changed Blue Shirt in Products'));
  ok('fields by their labels, from what to what', /Price: 120 → 135/.test(html));
  ok('every value escaped', !/<img/.test(html) && /&lt;img/.test(html));
  ok('a button on each: Put back, or Remove for an added record', /data-change-seq="1">Put back</.test(html) && /data-change-seq="2">Remove</.test(html));
  ok('with nothing yet, it says what it will hold', /No changes yet/.test(V.render([], spec, C.WHO)));
  ok('a note is said above the list, announced', /role="status">Done\.</.test(V.render([], spec, C.WHO, 'Done.')));
  const lots = Array.from({ length: V.SHOWN + 5 }, (_, i) => ({ seq: i + 1, action: 'add', table: 'products', name: `P${i}`, at: '2026-12-12T09:00:00Z', by: 'you' }));
  ok('a long list draws the newest and counts the rest', (V.render(lots, spec, C.WHO).match(/data-change-seq=/g) || []).length === V.SHOWN && /and 5 earlier, kept\./.test(V.render(lots, spec, C.WHO)));
  ok('a value too long to read in a line is cut', V.line({ action: 'edit', table: 'products', fields: { name: ['x'.repeat(90), 'y'] } }, spec, C.WHO).fields[0].length < 70);
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), boot = src('boot.js'), panel = src('modes', 'systems', 'panel.html'), exp = src('js', 'systems', 'export-app.js'), store = src('js', 'systems', 'store.js');
  ok('every save of records is compared with what was kept, the books left out', /const kept = KEEP\.getItem\(dataKey\(spec\.id\)\)/.test(mode) && /HCSystemsChanges\?\.note\(KEEP, spec, kept, data \|\| \{\}, by, \{ tables: financeIds\(\), fields: shop\?\.workedFields\(spec\) \|\| \{\} \}\)/.test(mode) && mode.indexOf('HCSystemsChanges?.note(') < mode.indexOf('KEEP.setItem(dataKey(spec.id)'));
  ok('the agent\'s work, a brought-in record, an import and an undo each say who made them', /function saveAgentWork[\s\S]{0,400}saveRuntimeData\(spec, after, "agent"\)/.test(mode) && (mode.match(/saveAgentWork\(spec, \(now\)/g) || []).length === 2 && /saveRuntimeData\(spec, data, "import"\)/.test(mode) && /saveRuntimeData\(spec, data, "undo"\)/.test(mode));
  ok('putting back the records a system was built with asks first, and is a change like any other', /themedConfirm\(`Replace the \$\{now\} record/.test(mode) && /saveRuntimeData\(spec, structuredCloneSafe\(spec\.mockData \|\| \{\}\), "reset"\)/.test(mode) && !/function resetRuntimeData/.test(mode));
  ok('deleting a whole system asks first', /if \(!sys \|\| !await window\._H\.themedConfirm\(`Delete "\$\{sys\.name\}" and every record in it\?/.test(mode));
  ok('the Changes menu is one of the bar\'s menus, and putting back saves through the same path', /\["sysChangesBtn", "sysChangesMenu"\]/.test(mode) && /HCSystemsChangesView\?\.wire\(\{ button: \$\("sysChangesBtn"\), list: \$\("sysChangesList"\)/.test(mode) && /r = CH\.putBackAll\(CH\.withLines\(CH\.read\(KEEP, spec\.id\), entry\), getRuntimeData\(spec\)\); if \(r\.ok\) \{ saveRuntimeData\(spec, r\.data\);/.test(mode));
  ok('the menu is in the bar', /id="sysChangesBtn"/.test(panel) && /id="sysChangesMenu" role="menu" hidden/.test(panel) && /id="sysChangesList"/.test(panel));
  ok('the store keeps the record of changes', /hashui_system_log_/.test(store));
  ok('both are loaded before the mode, and carried in an exported system', boot.indexOf("'/js/systems/changes.js'") > 0 && boot.indexOf("'/js/systems/changes-view.js'") > boot.indexOf("'/js/systems/changes.js'") && exp.indexOf("'/js/systems/changes-view.js'") > 0 && exp.indexOf("'/js/systems/changes-view.js'") < exp.indexOf("'/modes/systems/mode.js'"));
  ok('it is part of npm run check', /npm run check:systems-changes\b/.test(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/changes.js)`);
process.exit(fail ? 1 : 0);
