// ==============================================================
// A backup file of each system, every day it changes — checks
//
// Loads the real src/js/systems/auto-backup.js into a Node VM with a stand-in
// for the desktop app and holds it to its word: a backup is written a little
// after a change, once for a run of changes, with the records as they are
// when it is written; under the system's id and this computer's day; a failed
// write is said in the menu and a later one clears it; in a browser nothing is
// asked of anything and the menu item stays hidden. Then where the mode and
// the native side use it.
//
// Run with: npm run check:systems-auto-backup
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const src = (...p) => readFileSync(join(root, 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ''}`); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function load() {
  const box = { console: { warn: () => {}, log: console.log }, setTimeout, clearTimeout, Promise, Date };
  box.window = box;
  vm.createContext(box);
  vm.runInContext(src('js', 'systems', 'auto-backup.js'), box, { filename: 'auto-backup.js' });
  return box.HCSystemsAutoBackup;
}
const desktop = (refuse = () => '') => {
  const calls = [];
  const invoke = async (cmd, args) => { calls.push({ cmd, args }); const why = refuse(cmd, args); if (why) throw new Error(why); return cmd === 'erp_backup_write' ? `${args.day}.json` : undefined; };
  // The same shape as HC.erpBackups in src/platform/index.js.
  return { calls, write: (system, day, content) => invoke('erp_backup_write', { system, day, content }), reveal: () => invoke('erp_backups_reveal') };
};
const item = () => { const meta = { textContent: '' }; return { hidden: true, meta, querySelector: (s) => (s === '[data-backup-status]' ? meta : null) }; };

console.log('Writing:');
{
  const A = load(), HC = desktop();
  A.use({ native: HC, wait: 20, now: () => new Date(2026, 11, 12, 14, 5) });
  let records = 1;
  const spec = { id: 'sys_ab12' };
  A.soon(spec, () => ({ format: 'hashcortx.erp.backup', records }));
  records = 2; A.soon(spec, () => ({ format: 'hashcortx.erp.backup', records }));
  records = 3;
  ok('nothing is written at once', HC.calls.length === 0);
  await wait(60);
  ok('a run of changes is one write, a little after the last', HC.calls.length === 1 && HC.calls[0].cmd === 'erp_backup_write');
  const args = HC.calls[0].args;
  ok('under the system\'s id and this computer\'s day', args.system === 'sys_ab12' && args.day === '2026-12-12');
  ok('holding the records as they are when it is written', JSON.parse(args.content).records === 3);
  ok('a system id with other characters is written to a folder name the native side takes', A.folderOf('shop.v2 é/../x') === 'shop_v2______x' && A.folderOf('sys_ab-12') === 'sys_ab-12');
  ok('the day is written with leading zeros', A.dayOf(new Date(2027, 0, 5)) === '2027-01-05');
  A.soon({ id: 's1' }, () => ({ a: 1 })); A.soon({ id: 's2' }, () => ({ a: 2 }));
  await A.flush();
  ok('two systems changed are two backups, and flush writes what was waiting now', HC.calls.filter((c) => c.cmd === 'erp_backup_write').length === 3);
  A.soon({ id: 's3' }, () => null); await A.flush();
  ok('a system with nothing to back up writes nothing', HC.calls.length === 3);
}

console.log('\nWhat the menu says:');
{
  let refuse = 'no room left on the disk';
  const A = load(), HC = desktop(() => refuse), it = item();
  A.use({ native: HC, wait: 5, now: () => new Date(2026, 11, 12, 9, 30) });
  A.attach(it);
  ok('shown in the desktop app, saying what it does', it.hidden === false && /a little after each change/.test(it.meta.textContent));
  A.soon({ id: 's1' }, () => ({ x: 1 })); await A.flush();
  ok('a write that failed is said, with why', /Last backup not written: no room left on the disk/.test(it.meta.textContent));
  refuse = ''; A.soon({ id: 's1' }, () => ({ x: 1 })); await A.flush();
  ok('the next one written says when, and the failure goes', /^Last written /.test(it.meta.textContent) && !/not written/.test(it.meta.textContent));
  await A.reveal();
  ok('the item opens the folder', HC.calls.some((c) => c.cmd === 'erp_backups_reveal'));
}

console.log('\nIn a browser, or an exported system:');
{
  const A = load(), it = item();
  A.use({ native: null, wait: 5 });
  A.attach(it);
  let made = 0;
  A.soon({ id: 's1' }, () => { made++; return {}; }); await wait(20); await A.flush(); await A.reveal();
  ok('nothing is asked for and nothing is made', made === 0);
  ok('the menu item stays hidden', it.hidden === true);
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), boot = src('boot.js'), panel = src('modes', 'systems', 'panel.html'), exp = src('js', 'systems', 'export-app.js');
  const rust = readFileSync(join(root, 'src-tauri', 'src', 'commands', 'erp_backup.rs'), 'utf8'), lib = readFileSync(join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
  ok('every save asks for a backup, of the system as it is when written', /window\.HCSystemsAutoBackup\?\.soon\(spec, \(\) => \{ const s = systems\.find\(x => x\.id === spec\.id\) \|\| spec; return window\.HCSystemsBackup\.make\(s, getRuntimeData\(s\)\); \}\)/.test(mode) && mode.indexOf('HCSystemsAutoBackup?.soon(') > mode.indexOf('KEEP.setItem(dataKey(spec.id)'));
  ok('the backup is the same file Restore reads', /HCSystemsBackup\.make\(/.test(mode));
  ok('a change to the system itself, a tax rate or a design, asks for one too', /function saveSystems\(\) \{[\s\S]{0,200}if \(getActive\(\)\) backupSoon\(getActive\(\)\);/.test(mode) && /function backupSoon\(spec\)/.test(mode));
  ok('the Export menu shows the item and opens the folder', /HCSystemsAutoBackup\?\.attach\(\$\("sysBackupsItem"\)\)/.test(mode) && /host\.addEventListener\('click', \(\) => \{ reveal\(\); \}\)/.test(src('js', 'systems', 'auto-backup.js')) && /id="sysBackupsItem" data-preview-export="backups"[^>]*hidden/.test(panel) && /data-backup-status/.test(panel));
  ok('the native side names no caller path, keeps 30 days, and is registered', /const KEEP_DAYS: usize = 30;/.test(rust) && /join\("erp-backups"\)/.test(rust) && /fn system_ok/.test(rust) && /fn day_ok/.test(rust) && /erp_backup_write,\s*\n\s*erp_backups_reveal,/.test(lib));
  ok('loaded before the mode, and carried in an exported system where it does nothing', boot.indexOf("'/js/systems/auto-backup.js'") > 0 && boot.indexOf("'/js/systems/auto-backup.js'") < boot.indexOf("'/modes/boot.js'") && exp.indexOf("'/js/systems/auto-backup.js'") > 0);
  const platform = src('platform', 'index.js');
  ok('the desktop is reached only through the platform\'s bridge, which names no path', !/HC\.invoke|__TAURI/.test(src('js', 'systems', 'auto-backup.js')) && /HC\.erpBackups = HC\.isTauri/.test(platform) && /HC\.invoke\("erp_backup_write", \{ system, day, content \}\)/.test(platform) && /HC\.invoke\("erp_backups_reveal"\)/.test(platform));
  ok('it is part of npm run check', /npm run check:systems-auto-backup\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/auto-backup.js)`);
process.exit(fail ? 1 : 0);
