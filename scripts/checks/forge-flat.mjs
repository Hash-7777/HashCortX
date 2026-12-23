// ==============================================================
// 3D Forge without a working graphics chip — check
//
// Loads the REAL src/js/forge/flat.js with the real three.js and holds two
// things: the graphics chip's renderer is kept wherever the chip draws, and
// where it does not, the picture made instead has the part in it, the right
// way round and in the right order.
//
// Run: node scripts/checks/forge-flat.mjs
// ==============================================================
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as THREE from '../../src/js/vendor/three/three.core.min.js';

const read = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log(`  ok    ${name}`); } else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); } };

let shown = null;   // the last picture put on the canvas
const picture = { complete: true, naturalWidth: 2, naturalHeight: 2 };   // red on the left, see-through on the right
const document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData: (i) => { shown = i; }, drawImage() {},
  getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0]) }),
}) }) };
const box = vm.createContext({ window: {}, document, console });
vm.runInContext(read('js/forge/flat.js'), box, { filename: 'flat.js' });
const F = box.window.HCForgeFlat;

console.log('\nThe graphics chip is used wherever it draws:');
{
  const chip = (px, lost = false) => ({ gone: false, clear() {}, dispose() { this.gone = true; }, getContext: () => ({ RGBA: 1, UNSIGNED_BYTE: 2, isContextLost: () => lost, readPixels: (...a) => a[6].set(px) }) });
  const made = []; const three = (make) => ({ ...THREE, WebGLRenderer: function (o) { const r = make(); made.push(o); return r; } });
  const good = chip([0, 0, 0, 255]), asked = { antialias: true };
  ok('a chip that clears a pixel is the renderer, with the options it was asked for', F.open(three(() => good), asked) === good && made[0] === asked && !good.gone);
  const blank = chip([0, 0, 0, 0]);
  ok('a chip that reports no error and draws nothing is not', F.open(three(() => blank), {}).flat === true && blank.gone);
  ok('nor one whose context is lost', F.open(three(() => chip([0, 0, 0, 255], true)), {}).flat === true);
  ok('nor one that cannot start', F.open(three(() => { throw new Error('no context'); }), {}).flat === true);
  made.length = 0;
  ok('a chip that was lost for good is not asked again', F.open(three(() => good), {}, true).flat === true && made.length === 0);
}

console.log('\nWithout it the part is drawn:');
const W = 80, H = 60;
const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 100); camera.position.set(0, 0, 6); camera.lookAt(0, 0, 0);
const mesh = (size, colour, z = 0, more = {}) => { const m = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial({ color: colour, ...more })); m.position.z = z; return m; };
function draw(...things) {
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x050505); things.forEach((t) => scene.add(t));
  const r = F.renderer(THREE); r.setSize(W, H); r.render(scene, camera);
  const at = (fx, fy) => { const x = Math.floor(shown.width * fx), y = Math.floor(shown.height * fy), i = (y * shown.width + x) * 4; return [...shown.data.slice(i, i + 3)]; };
  let lit = 0; for (let i = 0; i < shown.data.length; i += 4) if (Math.max(shown.data[i], shown.data[i + 1], shown.data[i + 2]) > 90) lit++;
  return { at, mid: at(0.5, 0.5), corner: at(0.02, 0.02), lit: lit / (shown.data.length / 4) };
}
const is = (a, b, by = 2) => a.every((v, i) => Math.abs(v - b[i]) <= by);
{
  const a = draw(mesh(2, 0xff8000));
  ok('a box is in the middle in its own colour, over the background', is(a.mid, [255, 128, 0]) && is(a.corner, [5, 5, 5]), JSON.stringify(a));
  const near = mesh(1, 0x00ff00, 1.5), far = mesh(2, 0xff0000, -1);
  ok('what is nearer hides what is behind, whichever is drawn first', is(draw(near, far).mid, [0, 255, 0]) && is(draw(far.clone(), near.clone()).mid, [0, 255, 0]));
  const through = mesh(2, 0x0000ff); through.rotation.y = Math.PI / 4;
  const both = draw(mesh(2.2, 0xff0000), through);
  ok('parts that go through each other each show where they come out', is(both.mid, [0, 0, 255]) && is(both.at(0.36, 0.5), [255, 0, 0]), JSON.stringify([both.mid, both.at(0.36, 0.5)]));
  const up = mesh(1, 0xffffff); up.position.y = 1.6; const right = mesh(1, 0xff0000); right.position.x = 2;
  const way = draw(up, right);
  ok('up is up and right is right', is(way.at(0.5, 0.2), [255, 255, 255]) && is(way.at(0.5, 0.8), [5, 5, 5]) && is(way.at(0.76, 0.5), [255, 0, 0]) && is(way.at(0.24, 0.5), [5, 5, 5]));
  const hidden = mesh(2, 0xffffff); hidden.visible = false;
  ok('what is hidden stays hidden', draw(hidden).lit === 0);
  const half = draw(mesh(2, 0xffffff, 0, { transparent: true, opacity: 0.5, side: THREE.FrontSide }));
  ok('a part that is fading in is seen through', is(half.mid, [130, 130, 130], 4), JSON.stringify(half.mid));
  const wire = draw(mesh(2, 0xffffff, 0, { wireframe: true })), solid = draw(mesh(2, 0xffffff));
  ok('a part that cuts a hole is an outline', wire.lit > 0.01 && wire.lit < solid.lit * 0.7, `${wire.lit} of ${solid.lit}`);
  ok('a handle is drawn over the part it stands in', is(draw(mesh(2, 0xffffff), mesh(0.4, 0xff0000, 0, { depthTest: false, depthWrite: false })).mid, [255, 0, 0]));
  const flip = mesh(2, 0x00ffff); flip.scale.x = -1;
  ok('a mirrored part is not turned inside out', is(draw(flip).mid, [0, 255, 255]));
  ok('no background shows through the seam between two triangles', draw(flip).lit === draw(mesh(2, 0x00ffff)).lit);
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(4, 3), new THREE.MeshBasicMaterial({ map: { image: picture }, transparent: true, side: THREE.DoubleSide }));
  const mark = draw(plane);
  ok('a picture is laid on its part, and its see-through half is', is(mark.at(0.35, 0.5), [255, 0, 0]) && is(mark.at(0.65, 0.5), [5, 5, 5]), JSON.stringify([mark.at(0.35, 0.5), mark.at(0.65, 0.5)]));
}
{
  const sun = new THREE.DirectionalLight(0xffffff, 3); sun.position.set(0, 0, 5);
  const part = () => new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0x808080 }));
  const behind = new THREE.DirectionalLight(0xffffff, 3); behind.position.set(0, 0, -5);
  const facing = draw(part(), sun).mid[0], away = draw(part(), behind).mid[0];
  ok('the side towards the light is brighter, and the other side is not black', facing > away + 25 && away > 60, `${facing} and ${away}`);
  const floor = new THREE.GridHelper(18, 36, 0xffffff, 0xffffff); floor.position.y = -1;
  camera.position.set(0, 0.4, 3); camera.lookAt(0, 0, 0);
  const grid = draw(floor);
  ok('the floor is drawn where it runs under and behind the eye', grid.lit > 0.03 && grid.at(0.5, 0.1).every((v) => v < 10), String(grid.lit));
  camera.position.set(0, 0, 0.2); camera.lookAt(0, 0, -1);
  ok('from inside a part nothing is thrown', (() => { try { draw(mesh(2, 0xffffff), floor); return true; } catch { return false; } })());
}
{
  const r = F.renderer(THREE); r.setSize(4000, 3000);
  ok('a very large window is drawn smaller, to stay quick', r.domElement.width * r.domElement.height < 4000 * 3000 * 0.5);
  r.setSize(400, 300);
  ok('a small one at twice its size, for smooth edges', r.domElement.width === 800 && r.domElement.height === 600);
}

console.log('\n3D Forge uses it:');
{
  const mode = read('modes/forge/mode.js'), boot = read('boot.js'), runtime = read('js/forge/runtime.js');
  ok('the view is started through it, and says so when the chip does not draw', /renderer = window\.HCForgeFlat\.open\(THREE, \{/.test(mode) && !/new THREE\.WebGLRenderer/.test(mode) && /if \(renderer\.flat\) log\("Viewport"/.test(mode));
  ok('it is loaded before the mode', boot.indexOf("'/js/forge/flat.js'") > 0);
  ok('a context that does not come back starts the view again without it', /setTimeout\(drawWithoutChip, CHIP_WAIT_MS, renderer\)/.test(mode) && /chipGone = true; contextLost = false; initialized = false;/.test(mode) && /if \(!contextLost \|\| renderer !== lost\) return;/.test(mode));
  ok('...but not while the window is out of sight', /if \(!window\.HCPower\?\.isVisible\(\)\) \{ setTimeout\(drawWithoutChip/.test(mode));
  ok('there is no context to make reflections in, or to hand back on leaving', /renderer\.flat \|\| !scene/.test(mode) && /!renderer \|\| renderer\.flat \|\| awayTimers/.test(runtime));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/forge/flat.js)`);
// Not process.exit: drawing has Node compiling in the background, and it can wait on that for ever.
process.exitCode = fail ? 1 : 0;
