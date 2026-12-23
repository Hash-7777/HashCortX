// ==============================================================
// 3D Forge — checks on the properties that cannot be unit-tested
//
// Forge is a WebGL scene driven by a multi-agent run. Its geometry needs a GPU
// and its pipeline needs providers, so neither can be exercised here. What can
// be pinned is the shape of the source, and the three defects worth pinning
// were all the same kind: the panel said one thing while the scene did
// another, and nothing failed.
//
//   • Re-entering Forge reset the header to "Void ready · 0 mesh parts" while
//     the model was still on screen.
//   • The GPU reclaiming the drawing context left the canvas white for good,
//     because nothing listened for it. Everything else kept working, which is
//     what made it look like the preview had simply stopped.
//   • A refinement agent that failed was marked done, and the run reported
//     "Forge complete" — so a model missing its whole surface pass looked
//     finished, and the user went to fix a prompt that was never the problem.
//
// Same approach as native-surface.mjs: read the real source and assert on it.
//
// Run with: npm run check:forge
// ==============================================================
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', '..', 'src', 'modes', 'forge', 'mode.js'), 'utf8');
const panel = readFileSync(join(here, '..', '..', 'src', 'modes', 'forge', 'panel.html'), 'utf8');
const css = readFileSync(join(here, '..', '..', 'src', 'modes', 'forge', 'mode.css'), 'utf8');
const vars = readFileSync(join(here, '..', '..', 'src', 'css', 'vars.css'), 'utf8');
const modelPlan = readFileSync(join(here, '..', '..', 'src', 'js', 'model-plan.js'), 'utf8');
// The selection panel's markup lives here now. What it SAYS is checked in
// forge-panel.mjs, against the strings it produces; this file only needs to
// know that the field a handler here reads is still offered somewhere.
const panelHtml = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'panel-html.js'), 'utf8');
const normalizeSrc = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'plan-normalize.js'), 'utf8');
/** Forge code that used to sit in mode.js and now has its own file. */
const prepareSrc = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'prepare.js'), 'utf8');
const extractedForgeSources = [normalizeSrc, prepareSrc];

let pass = 0, fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

/** The body of a named function, to the matching closing brace at its indent. */
/**
 * The body of a Forge function, wherever it now lives.
 *
 * Functions keep moving out of mode.js into js/forge/*.js, and a search of
 * mode.js alone returns nothing once one has moved — which reads as "the code
 * is gone" and failed fourteen checks at once the first time it happened.
 * Falling through to the extracted modules keeps these checks pointed at the
 * code rather than at where the code used to be.
 */
function bodyOf(name) {
  for (const text of [src, ...extractedForgeSources]) {
    const start = text.search(new RegExp(`^  (?:async )?function ${name}\\(`, 'm'));
    if (start < 0) continue;
    const end = text.indexOf('\n  }\n', start);
    return end < 0 ? text.slice(start) : text.slice(start, end);
  }
  return '';
}

console.log('\nThe panel is seeded from what is actually loaded:');
{
  const mount = bodyOf('mount');
  check('mount() reads the live plan', /updatePlanList\(activePlan\)/.test(mount));
  // The exact regression: entering Forge a second time blanked a header that
  // described a model still sitting in the scene.
  check('mount() does not blank the panel', !/updatePlanList\(null\)/.test(mount),
    'a fresh mount must describe the plan it already has, not nothing');
}

console.log('\nLosing the drawing context is survivable:');
{
  check('the context-lost event is handled', /addEventListener\("webglcontextlost"/.test(src));
  check('the context-restored event is handled', /addEventListener\("webglcontextrestored"/.test(src));
  // Without preventDefault the browser never offers a restore, so the handler
  // would observe the loss and be unable to do anything about it.
  const lost = src.slice(src.indexOf('webglcontextlost'), src.indexOf('webglcontextrestored'));
  check('the default is prevented, so a restore is possible',
    /preventDefault\(\)/.test(lost),
    'without this the canvas stays blank for the rest of the session');
  check('the loop stops while the context is gone', /stopLoop\(\)/.test(lost));
  check('the scene is rebuilt on restore',
    /webglcontextrestored[\s\S]{0,900}buildPlan\(/.test(src),
    'every buffer and texture is gone, so the scene cannot be assumed to survive');

  // The power handler restarts the loop whenever the window becomes visible,
  // so the guard has to be inside startLoop rather than at its callers.
  const start = bodyOf('startLoop');
  check('startLoop refuses while the context is gone', /contextLost/.test(start),
    'a visibility change would otherwise resume drawing into a dead context');
  check('the render loop itself checks too', /function canDraw\(\) \{ return !!\(renderer && scene && camera && mounted && !contextLost && window\.HCPower\?\.isVisible\(\)\); \}/.test(src) && /ready: canDraw/.test(src));
}

console.log('\nA run that failed does not report success:');
{
  // The property these used to hold — a partial run must not read as a
  // finished one — still matters; what can be partial has changed. There is no
  // three-pass pipeline to lose a pass from any more, so the equivalent is that
  // the one design call failing ends the run as failed and says so.
  check('a design that fails ends the run',
    /failForgeRun\("Parameter Agent", "Model generation failed/.test(src) ||
    /failForgeRun\([\s\S]{0,120}generation failed/i.test(src),
    'the design call must route into failForgeRun, not fall through to the success line');
  check('a plan that produced nothing ends the run',
    /failForgeRun\([\s\S]{0,160}No model plan was produced/.test(src));
  check('"Forge complete" is not claimed for an empty scene',
    /partCount = renderableNodes\(plan\.nodes\)\.length/.test(src),
    'the closing message must count what actually reached the viewport');

  // The appending passes are gone on purpose. If one comes back, it should be a
  // decision rather than a drift, so their absence is pinned.
  check('the three appending passes stay gone',
    !/ROLE_PIPELINE/.test(src) && !/askRoleAgentWithFailover/.test(src),
    'Structure, Surface and Detail grew a pile rather than refining a model');
  check('the Audit Agent stays gone', !/id: "audit"/.test(src));
}

console.log('\nThe measurements are done in code, not asked of a model:');
{
  // An ordering, stated as one. Counting characters between the two made this
  // fail the moment anything was written in the gap, which says nothing about
  // whether the order is still right.
  check('the deterministic stage runs before anything is drawn', (() => {
    const run = bodyOf('forgeRun');
    return run.indexOf('assembleDeterministically(plan') >= 0
      && run.indexOf('buildPlan(plan)') > run.indexOf('assembleDeterministically(plan');
  })());
  check('it reports what it corrected', /log\("Assemble"/.test(src));
  check('it never hands back an empty scene',
    /if \(out\.empty\)[\s\S]{0,220}return plan;/.test(bodyOf('assembleDeterministically')) &&
    /if \(!out\.parts\.length\)[\s\S]{0,220}empty: true/.test(prepareSrc));
  check('one floor height, read from the constant',
    /const FLOOR_Y = 0;/.test(src) && /grid\.position\.y = FLOOR_Y/.test(src) && /floor\.position\.y = FLOOR_Y/.test(src));
}

console.log('\nA generated model is not replaced by a built-in one:');
{
  // Six branches used to test a generated plan against a hand-written idea of
  // the subject and serve a template when it disagreed — so the app paid for a
  // design and then quietly substituted its own, which also made the design
  // prompt impossible to judge.
  check('the override chain is gone',
    !/reconstructPhoneStructure|reconstructLaptopStructure|reconstructKnownObjectStructure/.test(src));
  check('the animal and skull rebuilds are gone',
    !/reconstructMeshStructure|reconstructSkullStructure/.test(src));
  check('the plan-shape predicates that fed it are gone',
    !/isAnimalPlanSane|isPhonePlanSane|isLaptopPlanSane|isDronePlanSane|isToolPlanSane/.test(src));
  check('one subject is still enforced, and only that',
    /const single = keepOneSubject\(out\.parts[\s\S]{0,120}centreOnAxis\(single\.parts\)/.test(bodyOf('preparePlan')) &&
    /prep\.preparePlan\(plan/.test(bodyOf('assembleDeterministically')),
    'it should keep and centre a single subject, not rebuild it');
  check('no padding pass tops a plan up to a node count',
    !/ensurePlanRichness/.test(src),
    'padding a good twelve-part model up to forty is the opposite of what the prompt asks for');

  // The one button that needs no model loads one real part, a bracket
  // (src/data/forge-sample.js). For a long time it loaded the mark the Forge
  // opens on, which cannot be measured or saved. The built-in templates —
  // spoons, swords, drones, a skeleton — were unreachable from any button while
  // reading as a working feature.
  check('Load a sample model loads a real part, not the opening mark',
    /if \(useSample\) \{[\s\S]{0,60}HCForgeSample\.plan\(\)/.test(src) && !/useSample[\s\S]{0,40}hLogoPlan\(\)/.test(src));
  check('and the unreachable subject templates are gone',
    !/function (fallbackPlan|genericPlan|spoonPlan|swordPlan|dronePlan|personPlan|humanSkeletonLibraryNodes)\(/.test(src));
  check('...and a button reaches it', /frgMockBtn/.test(src));
}

console.log('\nThe inspector asks one question at a time:');
{
  check('three tabs', /data-frg-tab="parts"/.test(panel) && /data-frg-tab="properties"/.test(panel) && /data-frg-tab="run"/.test(panel));
  // Each pane's own markup, so a check cannot be satisfied by something that
  // happens to sit in the next one.
  const paneOf = (name) => {
    const parts = panel.split(/data-frg-pane="/).slice(1);
    const found = parts.find((chunk) => chunk.startsWith(`${name}"`));
    return found ? found.split(/data-frg-pane="/)[0] : '';
  };
  check('the parts of the model are under Parts',
    /id="frgPlanList"/.test(paneOf('parts')));
  check('and nothing else competes with them there',
    !/id="frgProjectsList"/.test(paneOf('parts')));
  check('saved models have a tab of their own',
    /data-frg-tab="saved"/.test(panel) && /id="frgProjectsList"/.test(paneOf('saved')));
  check('every tab has the pane it names',
    (panel.match(/data-frg-tab="(\w+)"/g) || []).every((t) =>
      panel.includes(t.replace('data-frg-tab=', 'data-frg-pane='))));
  check('the selection is under Properties',
    /id="frgSelectionCard"/.test(paneOf('properties')));
  check('the agents and pipeline are under Run',
    /id="frgAgents"/.test(paneOf('run')));
  check('a list that grows without limit scrolls inside its own section',
    /\.frg-plan-list,\s*\n\.frg-project-list \{[\s\S]{0,160}overflow-y: auto/.test(css));
  check('panel rows are the height of what is in them',
    /\.frg-plan-list \{[\s\S]{0,400}align-content: start/.test(css) ||
    /align-content: start/.test(css.split('.frg-agent-list')[1] || ''));
  // Forge had a mint accent of its own, and a second off-white, and a second
  // gold, and panel grounds tinted green — which is what made walking into it
  // feel like leaving the app. The hues it used are named here so they cannot
  // come back one rule at a time.
  check('Forge is on the app accent, not a palette of its own',
    /body\.forge-studio-mode \{[\s\S]{0,240}--accent: var\(--gold\)/.test(vars));
  check('no mint is left in the mode stylesheet',
    !/75,\s*210,\s*190|159,\s*244,\s*231|180,\s*255,\s*245|#9ff4e7|#4bd2be/.test(css));
  check('and no second off-white or second gold',
    !/223,\s*251,\s*245|245,\s*201,\s*122/.test(css));
  check('the header is three groups, not six columns',
    /grid-template-columns: auto minmax\(0, 1fr\) auto/.test(css));
  check('the prompt, Generate and Options are one group',
    /class="frg-command"[\s\S]{0,1200}id="frgGodBtn"/.test(panel) &&
    /class="frg-command"[\s\S]{0,2000}id="frgMoreBtn"/.test(panel));
  check('the particle count is gone from the bar',
    !/frgParticleCount/.test(panel));
  check('and nothing still looks for it',
    !/frgParticleCount/.test(src));
  // The scene itself was lit mint — the rim light, the ambient and the sky —
  // so a model came out tinted whatever colour it had been given.
  check('the scene is not lit in a colour of its own',
    /DirectionalLight\(0xf6efe3/.test(src) && /DirectionalLight\(0xc9a96e/.test(src) &&
    /AmbientLight\(0x8a857e/.test(src) && !/0xdffbf5|0x6a8f8a|0xb0d9d2|0x4bd2be/.test(src));
  // A part used to be coloured by its role, over whatever colour the design
  // call had picked for it. So a fish read as a beige body beside a gold fin
  // beside a grey tail: the joins were the loudest thing on screen, and three
  // objects stood where one animal was asked for.
  check('every part of a model is the same material, never coloured by its role',
    /PRINT_COLOR = 0xd7d2c8/.test(src) && !/ROLE_COLORS/.test(src));
  check('in the colour the plan gives it, as a plain hex value, or the neutral print colour',
    /function partColor\(node\) \{/.test(src) && /\^#\(\?:\[0-9a-f\]\{3\}\)\{1,2\}\$\/i\.test\(c\) \? c : PRINT_COLOR/.test(src) && /const color = partColor\(node\);/.test(src));
  check('the design call is asked for the real colour, shared by parts of one material',
    /"color": "#8a9aa8"/.test(bodyOf("askModelForPlan")) && /Give every part the "color" the real object has there/.test(bodyOf("askModelForPlan")) && /Parts of one material in life share the exact same value/.test(bodyOf("askModelForPlan")) && !/Do not give parts colours/.test(src));
  check('the fused solid takes the colour of the part that carries it, and an imported file keeps its own',
    /color: partColor\(renderableNodes\(activePlan\?\.nodes \|\| \[\]\)\.find\(\(n\) => !n\.op \|\| n\.op === "union"\)\)/.test(src) && /color: color \? `#\$\{color\}` : undefined/.test(src));
  check('it is matte, so no part shines like a different material',
    /roughness: 0\.72/.test(src) && /metalness: 0\.04/.test(src));
  check('a finished part is solid, not slightly see-through',
    !/targetOpacity: node\.opacity \?\? \(node\.type === "mesh" \? 0\.98 : 0\.86\)/.test(src));
  check('and stops being drawn as glass once it has arrived',
    /mat\.transparent = false/.test(bodyOf('updateReveal')));
  check('the floor is a faint neutral reference, not part of the palette',
    /GridHelper\(18, 36, 0xffffff, 0xffffff\)/.test(src) && /grid\.material\.opacity = 0\.16/.test(src));
  check('nothing decorative is left drifting behind the model',
    !/starField|makeStarField/.test(src));
  // A twelve-part model spent about two seconds assembling itself on screen,
  // part by part, each one trailing its own cloud of motes — a picture of an
  // assembly of pieces, in front of the one object that had been asked for.
  check('nothing is assembled on screen any more',
    !/spawnFlightsTo|updateFlights|HCAssemblyMotes|particleGroup/.test(src));
  check('and the module that laid the motes out is gone with it',
    !existsSync(join(here, '..', '..', 'src', 'js', 'assembly-motes.js')));
  check('the model fades up whole, in a quarter of a second',
    /REVEAL_MS = 260/.test(src));
  check('every part on the same clock, not one after another',
    /start: revealStart/.test(src) && !/GATHER_STAGGER_MS/.test(src));
  check('and that clock is read once, before the parts are made',
    /const revealStart = performance\.now\(\);[\s\S]{0,120}addNodeMesh\(node, revealStart\)/.test(bodyOf('buildPlan')));
  check('the floating mark is not set on the floor',
    /if \(activePlan\?\._introLogo\) return;/.test(bodyOf('groundBuiltModel')));
  check('and the flag that says so survives being normalised',
    /_introLogo: src\._introLogo === true/.test(normalizeSrc));
  check('the old scatter-from-anywhere helper is gone',
    !/randomSpherePoint/.test(src));
  check('the intro mark has no halo layer',
    !/hcx_teal_halo/.test(src));
  check('grounding moves the floating mark for good',
    /logoBaseY \+= dy/.test(src));
  check('the menu styles its own controls',
    /\.frg-more-menu select \{/.test(css));
  check('a run does not throw the trace open over the model',
    !/classList\.add\("expanded"\)/.test(src));
  check('but the collapsed bar still names the latest line',
    /frgTraceSummary[\s\S]{0,120}textContent = `\$\{label\}: \$\{message\}`/.test(src));
  check('the keyboard caption carries the keys, not just the words',
    /class="frg-help"[\s\S]{0,400}<b>W<\/b>/.test(panel) && /\.frg-help b \{/.test(css));
  check('the options menu is labelled, not three dots',
    /id="frgMoreBtn"[\s\S]{0,600}<span>Options<\/span>/.test(panel));
  check('style, detail and export target moved into the menu',
    /id="frgMoreMenu"[\s\S]{0,1400}id="frgOutputTarget"/.test(panel));
  check('the menu closes on an outside click', /if \(e\.target\.closest\("\.frg-more-wrap"\)\) return;/.test(src));
}

// The mode rebuilds every part from a fixed list of fields before handing it to
// the assembler. A field missing from that list is not an error and not a
// crash — it is silently dropped, and whatever depended on it stops happening.
// That is how symmetry died: the design prompt asks the model to build one side
// and mark the part mirrored, the model does, and the flag was thrown away on
// the way through. Every generated model arrived as the half that was asked for.
console.log('\nA shape the app cannot build is read, and said out loud:');
{
  const body = normalizeSrc;
  // The old line turned every unrecognised type into a one-unit box with no
  // trace of it having happened.
  check('a part takes its type from the resolver, not an inline list',
    /type: resolved\.type/.test(body) && !/type: SHAPE_NAMES\.includes\(node\.type\) \? node\.type/.test(
      body.replace(/const resolved[\s\S]*?\n    \};/, '')));
  check('and the resolver is the tested one',
    /MP\?\.resolveType/.test(body) && /function resolveType/.test(modelPlan));
  check('and every substitution is carried on the plan',
    /shapeSubstitutions/.test(body));
  check('the run says how many parts were substituted',
    /named a shape this app does not build/.test(src));
  check('and lists which ones', /swapped\.join/.test(src));
  // A design answered entirely in blocks and balls is the model's doing. Saying
  // nothing about it made it look like the app's.
  check('a design of plain blocks and balls is called out',
    /plain boxes or balls/.test(bodyOf('reportShapeQuality')));
  check('it is a warning, not a failure', /stand-ins/.test(src) && !/failForgeRun\("Design"/.test(src));
  check('and Improve is told the same thing',
    /plain boxes or spheres/.test(bodyOf('describeBuiltModel')));
  check('the report runs on everything that reaches the screen',
    /reportShapeQuality\(activePlan, nodes\)/.test(bodyOf('buildPlan')));
}

console.log('\nA model knows how big it is, and says so in millimetres:');
{
  const build = bodyOf('buildPlan');
  // Every tolerance downstream is an absolute number, so it is only correct at
  // one scale — and models were arriving between 1.2 and 4.8 units across.
  check('the assembler is told what span the scene runs at',
    /targetSize: U\(\)\?\.WORKING_SPAN/.test(src));
  // Measured after the meshes exist, because normalising works from declared
  // parameters and lands near the span rather than on it.
  check('the intro mark is not measured, so opening 3D Forge does not ask for its size to be set', /\|\| activePlan\?\._introLogo\) return;/.test(bodyOf('measureRealSize')) && /_introLogo/.test(bodyOf('hLogoPlan') + src));
  check('the size is measured from the built geometry, of the parts that add material',
    /window\.HCForgeRuntime\.solidBox\(THREE, modelGroup\)/.test(bodyOf('measureRealSize'))
    && ['modelSizeMm', 'groundBuiltModel', 'describeBuiltModel'].every((f) => /window\.HCForgeRuntime\.solidBox\(THREE, modelGroup\)/.test(bodyOf(f))));
  check('and measured before anything shows a dimension',
    /measureRealSize\(\);[\s\S]{0,200}updatePlanList\(activePlan\)/.test(build),
    'measuring after the badge labels the first model with the previous scale');
  check('the panel is redrawn for the new model too',
    /renderSelection\(\);/.test(build));
  check('the badge carries the size, not only the part count',
    /part\$\{nodes\.length === 1 \? "" : "s"\}`[\s\S]{0,80}measured\.text/.test(src));
  // The markup itself is checked in forge-panel.mjs, against what it produces.
  // What matters here is that this mode still wires it up.
  check('the whole model size is editable where nothing is selected',
    /data-frg-model-size/.test(panelHtml) && /function setModelSizeMm/.test(src)
    && /dataset\.frgModelSize/.test(src));
  check('changing it rebuilds nothing',
    !/buildPlan\(/.test(bodyOf('setModelSizeMm')));
  check('a part position is read back through the lens it was shown through',
    /units\.fromMm\(Number\(value\) \|\| 0, mmPerUnit\)/.test(bodyOf('updateSelectedPosition')));
  // The panel is a function from a plain description of the selection to a
  // string now, so it can be built and read in a check rather than matched
  // against its own source.
  check('the panel markup lives where it can be checked',
    /window\.HCForgePanelHtml/.test(bodyOf('renderSelection'))
    && !/frg-edit-field/.test(src));
  check('a written file carries the units its format is read in',
    /units\.exportScale\(kind, mmPerUnit\)/.test(bodyOf('exportableObject')));
  // Our own writer, so the bytes a person gets are the bytes a check reads
  // back — see scripts/checks/forge-io.mjs.
  check('STL is written by this app rather than by a generic mesh exporter',
    /window\.HCForgeSTL/.test(bodyOf('exportForgeAsset')) && !/STLExporter/.test(src));
  check('and so is OBJ',
    /window\.HCForgeOBJ/.test(bodyOf('exportForgeAsset')) && !/OBJExporter/.test(src));
  check('and 3MF, which is the one that states its own unit',
    /window\.HCForge3MF/.test(bodyOf('exportForgeAsset')) && /data-frg-export-kind="3mf"/.test(panel));
  check('and STEP, which is a solid rather than a surface',
    /window\.HCForgeSTEP/.test(bodyOf('exportForgeAsset')) && /data-frg-export-kind="step"/.test(panel));
  // A person opening a STEP expecting to fillet a curve and finding a
  // many-sided prism is the over-claim this repository exists to prevent.
  // Writing four formats and being able to open only a scene file is a dead
  // end for anyone who exports a part and wants it back.
  check('the formats this app writes, it can also open',
    /HCForgeImportIO/.test(bodyOf('meshNodeFromOwnFormat'))
    && /accept="[^"]*\.stl[^"]*\.obj[^"]*\.3mf[^"]*\.step/.test(panel));
  check('and its own reader is tried before the scene loader', (() => {
    const body = bodyOf('importForgeAsset');
    const ours = body.indexOf('meshNodeFromOwnFormat(file)');
    const loader = body.indexOf('ensurePipelineModule("gltfLoader")');
    return ours >= 0 && loader > ours;
  })());
  // A part added to a model that already states a size must not restate it.
  check('an opened file sets the model size only when it is the whole model',
    /current\.nodes\.length === 1 && own\.sizeMm > 0/.test(bodyOf('importForgeAsset')));
  check('the faceted limitation is said plainly, in the panel and on every write',
    /faceted solid/.test(bodyOf('exportForgeAsset')) && /Faces are flat/.test(panel));
  // The mode gathers; the placing, joining and mirrored-part winding are done
  // where they are plain arithmetic and can be measured.
  check('the scene is gathered here and merged there',
    /HCForgeSceneIO\.merge\(/.test(bodyOf('meshForExport'))
    && !/determinant\(\)/.test(src));
  check('and the format is known before the copy is made',
    /const object = exportableObject\(kind\)/.test(src));
  // The GLB writer copies `opacity` into the material's base colour as its
  // alpha, so this is not a screen setting — anything under 1 describes a
  // solid part, in the file, as not quite solid.
  check('a written part is described as fully solid',
    /mat\.opacity = 1;/.test(bodyOf('exportableObject'))
    && !/Math\.max\(mat\.opacity/.test(src));
  check('the design is asked for a real size', /Set "sizeMm" to how long/.test(src));
  // The run log is cleared on the next run; a saved project outlives it.
  check('a generated model records what made it',
    /plan\.madeBy = \{/.test(bodyOf('forgeRun')) && /data-frg-hollow|Asked for/.test(panelHtml));
  check('and the record survives the rebuilder',
    /madeBy: src\.madeBy/.test(normalizeSrc));
  // A model asked the same question twice does not answer the same way, and
  // the providers offering a seed call it best effort rather than a promise.
  check('and nothing anywhere offers to make it again',
    !/make (it|that) again/i.test(src) && !/make (it|that) again/i.test(panelHtml));
  check('a sample model records nothing, having been asked for by nobody',
    /if \(!useSample\) \{[\s\S]{0,400}plan\.madeBy/.test(bodyOf('forgeRun')));
  // Resizing is not the same edit: scaling a cylinder on two axes gives an
  // oval prism, while changing its radius gives a wider cylinder.
  check("a part's own dimensions can be changed, not only its size on screen",
    /data-frg-param/.test(panelHtml) && /function updateSelectedParam/.test(src)
    && /dataset\.frgParam/.test(src));
  // Only the geometry is replaced — never the mesh — so a part keeps its place,
  // its turn, its material and the selection. A whole-plan rebuild here would
  // move the model onto the floor and swing the camera on every keystroke.
  check('only the geometry is replaced, so nothing moves or loses selection',
    /mesh\.geometry = next/.test(bodyOf('rebuildMeshGeometry'))
    && /rebuildMeshGeometry\(selectedMesh\)/.test(bodyOf('updateSelectedParam'))
    && !/buildPlan\(/.test(bodyOf('updateSelectedParam')));
  // A snapshot of parts that have since changed shape is worse than no
  // snapshot, and the badge would otherwise report the size from before.
  check('the fused solid is dropped and the model measured again',
    /dropSolid\(\)/.test(bodyOf('updateSelectedParam'))
    && /measureRealSize\(\)/.test(bodyOf('updateSelectedParam')));
  check('a dimension typed by mistake can be taken back like any other edit',
    /recordEdit\(`change \$\{paramKey\}`/.test(src));
}

console.log('\nThe app says which models can do geometry, before the run:');
{
  const fitness = bodyOf('renderModelFitness');
  // Designing a part is not chatting. Plenty of models that write good prose
  // hand back a pile of disconnected boxes, and somebody watching that has no
  // way to tell whether the model or the app let them down.
  check('the panel has somewhere to say it', /id="frgModelFitness"/.test(panel));
  check('and it is filled from the capability module',
    /HCForgeCapability/.test(fitness) && /surveyOf\(/.test(fitness));
  check('it is said before a run, not after a disappointing one',
    /renderModelFitness\(\)/.test(bodyOf('syncModelSelectors')));
  // Dressing a guess up as a measurement is the thing these rules exist to
  // stop. There is no capability list to query and no benchmark being run.
  check('and it says the judgement comes from the name rather than from trying it',
    /Judged from the model's name, not from trying it/.test(fitness));
  // The heuristics themselves moved somewhere they can be read and checked.
  check('the judgements live where they can be checked',
    /window\.HCForgeCapability/.test(src)
    && !/score \+= 95/.test(src) && !/:free\|\\bfree/.test(bodyOf('modelStrengthScore')));
}

console.log('\nA run that stops looks stopped:');
{
  const fail = bodyOf('failForgeRun');
  const stage = bodyOf('updateStage');
  // A stage used to have two looks: working, or done. A failed run was left in
  // the working colour with the word "failed" in it, and the picture beat the
  // words.
  check('a stage can say it failed, not only that it is busy',
    /classList\.toggle\("failed", state === "failed"\)/.test(stage)
    && /\.frg-stage\.failed/.test(css));
  check('and being busy means being busy, not merely not-done',
    /classList\.toggle\("active", state === "active"\)/.test(stage));
  check('the stage that failed says so', /updateStage\("generate", "failed"/.test(fail));
  // Lighting the later stages as though they were waiting their turn is the
  // half state this is here to prevent.
  check('and the ones after it are not left looking like they are waiting',
    /updateStage\("refine", "idle", "not started"\)/.test(fail)
    && /updateStage\("export", "idle", "not started"\)/.test(fail));
  // A failed run leaves the previous model on screen, and somebody who has
  // just watched one fail needs telling which object they are looking at.
  check('and the run says what is left on screen',
    /the ones that were there before/.test(fail) && /nothing was built/.test(fail));
}

console.log('\nThe parts list is the build order, and the order can be changed:');
{
  const list = bodyOf('updatePlanList');
  const move = bodyOf('moveNodeInOrder');
  check('every part shows where it falls in the order',
    /frg-plan-order/.test(list) && /\$\{i \+ 1\}/.test(list));
  check('and can be moved earlier or later',
    /data-frg-node-move="up"/.test(list) && /data-frg-node-move="down"/.test(list));
  check('the ends of the list offer no move that would do nothing',
    /i === 0 \? " disabled"/.test(list) && /i === nodes\.length - 1 \? " disabled"/.test(list));
  // The list hides audit parts. Swapping by visible position would move a part
  // past something invisible and land it somewhere the arrow did not point.
  check('a move is made among all the parts, not only the shown ones',
    /const nodes = activePlan\?\.nodes/.test(move) && /renderableNodes\(nodes\)/.test(move)
    && /nodes\.indexOf\(neighbour\)/.test(move));
  // Nothing about the parts changed, only the order they are folded in, so
  // every mesh on screen is still correct. Rebuilding them anyway took about
  // two seconds on a model of two dozen parts.
  const applyOrder = bodyOf('applyNewOrder');
  check('a reorder rebuilds nothing, because nothing about the parts changed',
    /applyNewOrder\(id\)/.test(move) && !/restoreParts/.test(move)
    && !/addNodeMesh/.test(applyOrder) && !/clearScene/.test(applyOrder));
  check('the scene is put in the same order as the plan',
    /modelGroup\.children\.sort/.test(applyOrder));
  // A snapshot of parts folded in the old order is not this model.
  check('and the fused solid is dropped', /dropSolid\(\)/.test(applyOrder));
  check('a reorder can be undone', /recordEdit\("reorder"/.test(src));

  const before = bodyOf('moveNodeBefore');
  check('a part can also be dragged to a new place',
    /draggable="true"/.test(list) && /addEventListener\("dragstart"/.test(src)
    && /addEventListener\("drop"/.test(src));
  // The arrows are the only way to do this from a keyboard, and a long list is
  // faster to nudge than to drag.
  check('and the arrows are kept rather than replaced',
    /data-frg-node-move="up"/.test(list));
  check('a drop lands among all the parts, not among the shown ones',
    /const nodes = activePlan\?\.nodes/.test(before) && /rest\.findIndex/.test(before));
  // Dropping a part back where it was would otherwise put a step into the
  // history that undoes to the same thing.
  check('and a drop that changes nothing is not recorded as an edit',
    /rest\.every\(\(node, i\) => node === nodes\[i\]\)/.test(before));
  check('which half of a row the pointer is over decides where it lands',
    /e\.clientY < box\.top \+ box\.height \/ 2 \? "drop-before" : "drop-after"/.test(src));
  // The move arrows inside a row carry a node id too, so a plain attribute
  // selector returns each part three times and the part after the target
  // reads as the target itself.
  check('the drop reads the rows, not everything carrying a node id',
    /querySelectorAll\("\.frg-plan-item\[data-node-id\]"\)/.test(src));
  // Tidying up first leaves the marker element with its classes stripped, so
  // which side of the row the drop was on always reads as "before" and a part
  // dragged below another lands above it.
  check('and reads which side it was on before clearing the marker', (() => {
    const drop = src.slice(src.indexOf('planList?.addEventListener("drop"'));
    const body = drop.slice(0, drop.indexOf('\n    });'));
    return body.indexOf('classList.contains("drop-after")') < body.lastIndexOf('endDrag()');
  })());
  // The arrows sit inside the row, so without this every reorder is also read
  // as a click on the row behind it.
  check('pressing an arrow does not also count as clicking the row',
    /const move = e\.target\.closest\("\[data-frg-node-move\]"\)[\s\S]{0,240}stopPropagation\(\)/.test(src));

  const rename = bodyOf('renameSelectedPart');
  check('a part can be renamed', /data-frg-name/.test(src) && !!rename);
  // Redrawing the panel would replace the input being typed into and put the
  // caret back at the start after every keystroke.
  check('and renaming does not redraw the field being typed into',
    /updatePlanList\(activePlan\)/.test(rename) && !/renderSelection\(\)/.test(rename));
  check('an empty name falls back rather than leaving a blank row',
    /\|\| node\.id \|\| "Part"/.test(rename));
}

console.log('\nA person can make a hole, not only a design:');
{
  const setRole = bodyOf('setSelectedMaterialRole');
  const look = bodyOf('applyMaterialRoleLook');

  check('a part can be told to cut away or to keep only what overlaps',
    /data-frg-op/.test(panelHtml) && /function setSelectedMaterialRole/.test(src)
    && /hasAttribute\("data-frg-op"\)/.test(src));
  check('and the choice reaches the part the fuse reads',
    /node\.op = value === "subtract" \|\| value === "intersect"/.test(setRole));
  // A number that does nothing is worse than no number. Which fields appear is
  // checked in forge-panel.mjs; what matters here is that a blend left behind
  // on a cut does not sit in the saved plan waiting to reappear.
  check('a blend is removed when a part becomes a cut, not left in the plan',
    /delete node\.blend/.test(setRole));
  // Otherwise a bore and a boss are identical on screen and the only way to
  // tell them apart is to fuse the model and see what happened.
  check('a cutting part is drawn as an outline rather than a lump',
    /mat\.wireframe = cuts/.test(look) && /applyMaterialRoleLook\(mesh, node\)/.test(bodyOf('addNodeMesh')));
  check('the fused solid is dropped, since it no longer describes this model',
    /dropSolid\(\)/.test(setRole));
  check('changing what a part does can be undone',
    /recordEdit\("change what a part does"/.test(src));

  const twin = bodyOf('applyToTwin');
  const param = bodyOf('updateSelectedParam');
  check('a mirrored pair can find its other half from either side',
    /n\.mirroredFrom === node\.id \|\| \(twinId && n\.id === twinId\)/.test(bodyOf('twinMeshOf')));
  // A pair whose two halves have different radii is not a pair, and nothing
  // anywhere would say the symmetry had been lost.
  check("changing what a part IS follows to its twin",
    /applyToTwin\(selectedMesh/.test(param)
    && /applyToTwin\(selectedMesh/.test(setRole)
    && /applyToTwin\(selectedMesh/.test(bodyOf('setSelectedBlend')));
  check('and the twin is rebuilt and redrawn, not only edited in the plan',
    /rebuildMeshGeometry\(twin\)/.test(twin) && /applyMaterialRoleLook\(twin/.test(twin));
  // Every path that moves, turns or resizes a part goes through the one sync,
  // so the handles in the scene and the panel's fields behave the same.
  const mirrorTransform = bodyOf('mirrorTransformToTwin');
  check('and so does where it sits, through the one place every move goes',
    /mirrorTransformToTwin\(selectedMesh\)/.test(bodyOf('syncSelectedNodeFromMesh')));
  check('the twin is placed at the mirror of the part, not at the same spot',
    /position\[k\] = -position\[k\]/.test(mirrorTransform) && /scale\[k\] = -scale\[k\]/.test(mirrorTransform));
  // A turn about the mirror axis looks the same from either side; the other
  // two reverse. Getting this wrong gives a pair that is placed symmetrically
  // and visibly wrong in orientation.
  check('and the two rotations that are not about that axis are the ones that flip',
    /\(i === k \? v : -v\)/.test(mirrorTransform));
  check('a pair can be separated when the halves really should differ',
    /function separateSelectedFromTwin/.test(src) && /recordEdit\("separate a mirrored pair"/.test(src));
  check('and separating clears the link on both halves',
    /for \(const n of \[node, twin\.userData\.node\]\)/.test(bodyOf('separateSelectedFromTwin')));

  // The file itself looks perfectly fine. It is simply not the object asked
  // for, which is the only kind of wrong worth stopping someone about.
  const exportBody = bodyOf('exportForgeAsset');
  check('exporting cuts that were never fused says so before writing',
    /has not been fused/.test(exportBody) && /press Solidify first/.test(exportBody));
}

console.log('\nSaved projects live in a file, and a save that fails says so:');
{
  const load = bodyOf('loadForgeProjects');
  const save = bodyOf('persistForgeProjects');
  const platform = readFileSync(join(here, '..', '..', 'src', 'platform', 'index.js'), 'utf8');

  check('there is a named door for them in the platform layer',
    /HC\.forgeProjects = \{/.test(platform)
    && /forge_projects_read/.test(platform) && /forge_projects_write/.test(platform));
  // The mode is driven by a language model's output, so it reaches the machine
  // only through the platform layer — never by naming a command itself.
  check('and the mode uses it rather than reaching Rust directly',
    /HC\.forgeProjects\.read\(\)/.test(load) && /HC\.forgeProjects\.write\(/.test(save)
    && !/HC\.invoke/.test(src));
  check('the store is no longer written to browser storage in the app',
    !/localStorage\.setItem\(PROJECT_STORE_KEY/.test(save.replace(/if \(!window\.HC\?\.isTauri\)[\s\S]*?\n    \}/, '')));

  // The exact defect: `catch {}` around the write meant a full quota produced
  // a panel saying "Saved" with nothing on disk.
  check('a write answers whether it happened', /return true;/.test(save) && /return false;/.test(save));
  check('and nothing about the failure is swallowed', !/catch \{\}/.test(save));
  check('a design run saves a new project, so the one open keeps its model and its name, while Improve and edits save into the open one',
    /buildPlan\(plan\);\n\s*activeProjectId = null; saveCurrentProject\(false\);/.test(bodyOf('forgeRun')) && !/activeProjectId = null/.test(bodyOf('improveModel')) && /queueProjectSave\(\)/.test(src));
  check('a save only claims success when it had it',
    /const written = await persistForgeProjects\(\)/.test(bodyOf('saveCurrentProject'))
    && /if \(written\)/.test(bodyOf('saveCurrentProject')));

  // A read that failed is not a read that found nothing. Writing an empty list
  // over a store that could not be opened would delete everything in it.
  check('a store that could not be read is not overwritten',
    /projectStoreWritable = false/.test(load) && /if \(!projectStoreWritable\) return false/.test(save));
  check('projects saved by an older version are carried across',
    /localStorage\.getItem\(PROJECT_STORE_KEY\)/.test(load) && /persistForgeProjects\(\)/.test(load));
}

console.log('\nThe parts can be fused into one solid, and cut:');
{
  const fuse = bodyOf('solidifyModel');
  check('there is an action that fuses them', /data-frg-tool="solidify"/.test(panel) && /function solidifyModel/.test(src));
  check('it asks the tested modules rather than doing geometry here',
    /HCForgeField/.test(fuse) && /HCForgeSurface/.test(fuse) &&
    !/function polygonDistance|function extractOnce/.test(src));
  // A person is about to print this. A count of nothing is the only reading
  // that means watertight, and it is never assumed.
  check('it reports watertight only when nothing is open or folded',
    /if \(info\.boundaryEdges \|\| info\.nonManifoldEdges\)[\s\S]{0,260}watertight/.test(fuse));
  check('and it says the volume in something a person uses', /ml`/.test(fuse));
  // A wall the geometry has, rather than a lattice a slicer was asked for.
  check('a model can be hollowed to a wall when it is fused',
    /function setHollowMm/.test(src) && /data-frg-hollow/.test(panelHtml)
    && /hollow: wall/.test(fuse));
  check('and the number is turned into scene units first, not passed as millimetres',
    /units\.fromMm\(Number\(activePlan\.hollowMm\), mmPerUnit\)/.test(fuse));
  check('the wall survives the rebuilder rather than being dropped in silence',
    /hollowMm: Number\(src\.hollowMm\)/.test(normalizeSrc));
  check('the fused mesh is a snapshot, thrown away when the parts change',
    /dropSolid\(\)/.test(bodyOf('buildPlan')) && /dropSolid\(\)/.test(bodyOf('restoreParts')));
  check('an export writes the solid when there is one',
    /if \(!solidMesh\) syncSelectedNodeFromMesh\(\)/.test(bodyOf('exportableObject')));
  check('the yield before walking is there, so the window does not look frozen',
    /await new Promise\(\(resolve\) => setTimeout\(resolve, 0\)\)/.test(fuse));
  check('what a part does to the material survives normalising',
    /op: node\.op === ['"]subtract['"]/.test(normalizeSrc));
  const print = bodyOf('reportPrintability');
  check('the fuse says whether the thing could be made',
    /HCForgePrintable/.test(print) && /summarise/.test(print));
  check('and every finding carries the number it was judged against',
    /finding\.detail/.test(print));
  check('a note is not shouted about', /finding\.level === "note"/.test(print));
  check('the printability rules are not in this file',
    !/minWallMm|maxOverhangDegrees/.test(src), 'they belong in the tested module');
  check('the design is told how to cut a hole', /To take material away/.test(src));
  check('and that order matters when it does', /put the material in before cutting it/.test(src));
}

console.log('\nA design may do arithmetic, and say a thing once:');
{
  const body = normalizeSrc;
  // Every field on this list was once missing from it, and each time the
  // feature simply stopped happening without a word.
  check('the named values survive normalising', /vars: src\.vars/.test(body));
  check('and so does a request to repeat', /repeat: node\.repeat/.test(body));
  check('and the pairing repeating leaves behind', /repeatedFrom: typeof node\.repeatedFrom/.test(body));
  check('the run says how many parts a repeat made',
    /part\(s\) made by repeating/.test(src));
  check('the design is told it may write a sum instead of a number',
    /Any number may be written as a sum/.test(src));
  check('and told never to write a ring out by hand',
    /NEVER write out a ring of teeth/.test(src));
  check('a size written as arithmetic reaches the model',
    /sizeMm: out\.sizeMm \?\? gate\.sizeMm/.test(bodyOf('preparePlan')),
    'the assembler is the only place arithmetic is resolved');
  check('the arithmetic itself is not in this file',
    !/function tokenise|function resolveVars/.test(src),
    'it belongs in the tested module, not in the mode');
}

console.log('\nThe design prompt asks for shape, not stand-ins:');
{
  check('the biggest part must carry the silhouette',
    /The largest part carries the silhouette/.test(src));
  check('a body answered with a box is named as a placeholder',
    /is a placeholder, not a design/.test(src));
  check('and the type names are stated as a closed list',
    /Use only the type names in the schema/.test(src));
}

console.log('\nWhat the assembler reads survives being normalised:');
{
  const planSrc = readFileSync(join(here, '..', '..', 'src', 'js', 'model-plan.js'), 'utf8');
  const body = normalizeSrc;
  // Fields the assembler takes off a part it is given.
  const read = new Set([...planSrc.matchAll(/\b(?:raw|part)\.([a-zA-Z_]\w*)/g)].map((m) => m[1]));
  // Fields the mode writes onto the part it hands over.
  const written = new Set([...body.matchAll(/^\s{4,}([a-zA-Z_]\w*):/gm)].map((m) => m[1]));
  const ignore = new Set(['map', 'filter', 'slice', 'length', 'push', 'forEach', 'toFixed']);
  const missing = [...read].filter((k) => !written.has(k) && !ignore.has(k));
  check('every field the assembler reads is one the mode passes on',
    missing.length === 0, `dropped: ${missing.join(', ')}`);
  check('the mirror request in particular', /mirror: mirrorAxis\(node\.mirror\)/.test(body));
  check('and the pairing the assembler writes back', /mirroredFrom/.test(body));
  // Without the plane, a repair pass moves a twin along x whatever it was
  // mirrored across, which separates the pair it is meant to be protecting.
  check('and the plane the pair was made across', /mirroredOn: mirrorAxis\(node\.mirroredOn\)/.test(body));
}

console.log('\nImprove is a patch, not another design:');
{
  check('it asks for a patch shape', /"remove":\[/.test(src) && /"replace":\[/.test(src) && /"add":\[/.test(src));
  check('it is told to change as little as possible', /Change as little as possible/.test(src));
  check('it is given what the model measures, not the prompt again',
    /function describeBuiltModel/.test(src) && /Measured size in millimetres: width/.test(src));
  check('the plan it is shown and the answer it gives are both millimetres',
    /HCForgeImprove\.toMillimetres\(n, mmPerUnit\)/.test(bodyOf('improveModel')) &&
    /HCForgeImprove\.applyPatch\(activePlan\?\.nodes \|\| \[\], patch, mmPerUnit\)/.test(bodyOf('improveModel')));
  check('the measurements come from the built geometry',
    /new THREE\.Box3\(\)\.setFromObject\(modelGroup\)[\s\S]{0,400}getSize/.test(src));
  check('a patch that changes nothing is not applied',
    /reported nothing to change/.test(src));
  check('it refuses to run over a generation in progress',
    /wait for the run to finish/.test(src));
  check('the button is off until there is something to improve',
    /function syncImproveAvailability[\s\S]{0,300}btn\.disabled = !count/.test(src));
}

// A run is "in flight" only while it is running. That sounds too obvious to
// pin, and it is exactly what broke: the controller a run created was never
// put back, so it answered "a run is happening" for the rest of the session
// and Improve refused every time it was offered — button enabled, note
// inviting the click, and not one call ever made.
console.log('\nA finished run stops counting as one in flight:');
{
  const owner = bodyOf('runGodAgent');
  const body = bodyOf('forgeRun');
  const improve = bodyOf('improveModel');
  check('the run puts the controller back when it ends',
    /finally \{[\s\S]{0,120}abortCtrl = null/.test(owner));
  check('and only while it is still its own',
    /if \(abortCtrl === ctrl\) abortCtrl = null/.test(owner));
  check('a superseded run does not read the controller that replaced it',
    body.length > 0 && !/abortCtrl/.test(body));
  check('Improve holds the controller while it is in flight',
    /abortCtrl = ctrl/.test(improve));
  check('Improve puts it back too',
    /if \(abortCtrl === ctrl\) abortCtrl = null/.test(improve));
  check('a patch is not applied over the run that replaced it',
    /if \(abortCtrl !== ctrl\)[\s\S]{0,120}return;[\s\S]{0,200}parseJsonPayload/.test(improve));
}

console.log('\nA run reaches for nothing but a model:');
{
  const body = bodyOf('forgeRun');
  check('no reference brief is gathered', !/gatherReferenceBrief/.test(src));
  check('the run runs no web search', !/web_search/.test(src));
  check('the run fetches no page', !/fetch_url/.test(src));
  check('and the design call is not handed one', !/referenceBrief/.test(src));
  // Two model calls now, where there used to be one. The first asks what the
  // object IS, so the second designs against that rather than against a page of
  // general instruction alone — js/forge/subject.js. It is never fatal, which is
  // what makes it affordable: a run that cannot reach a model for it carries on.
  check('the run works out what the thing is first',
    /updateStage\("generate", "active", "working out what this is"\)[\s\S]{0,200}askForSubjectBrief/.test(body));
  check('and then goes straight to the design call, with only the retry\'s wording between',
    /updateStage\("generate", "active", "parameter agent"\);\s*const ask = [^\n]*\n\s*plan = await requestForgePlan\(ask/.test(body));
  // A run growing a third call is how the Forge got to four of them last time.
  // The design call may be made a second time, and only for a design that does
  // not hold together (js/forge/prepare.js faultsOf); it is the same call.
  const asked = [...body.matchAll(/await\s+([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1])
    .filter((n) => /^(ask|request|fetch|gather|get)/i.test(n));
  check('and those two are the only calls a run makes',
    asked.join(',') === 'askForSubjectBrief,requestForgePlan', asked.join(',') || 'none found');
}

console.log('\nThe model is grounded once, by one estimator:');
{
  check('the horizontal centring no longer touches height',
    /function centreOnAxis[\s\S]{0,700}position: \[p\.position\[0\] \+ dx, p\.position\[1\], p\.position\[2\] \+ dz\]/.test(prepareSrc),
    'it used to ground to FLOOR_Y + 0.015 and then be overruled by the assembler');
  check('nothing grounds twice', !/centerAndGroundPlan/.test(src));
  check('grounding is left to the tested stage',
    /assembleDeterministically/.test(src) &&
    !/const dy = FLOOR_Y \+ 0\.015/.test(src),
    'the second grounding must be gone from the code, not just from the comment');
  // Parts within the contact tolerance passed as connected and were never
  // moved, so a fin could sit a visible line clear of the body it belonged to.
  check('and the seams are closed by it too',
    /seated: seated\.seams\.length/.test(modelPlan) && /seatParts\(joined\.parts, opts\)/.test(modelPlan));
  check('the run says how many seams it closed',
    /seam\(s\) closed/.test(bodyOf('assembleDeterministically')));
}

console.log('\nOpening the Forge shows the mark at once:');
{
  // The 3D view can take a second to start the first time a new build opens
  // it, and the view was dark for all of it; then the 3D mark's fade ran out
  // while its picture was still loading, so the mark appeared all at once.
  check('the mark is in the markup as a plain image, so it shows before the 3D starts',
    /<img id="frgIntroMark"[^>]*src="\/assets\/hashcortx-logo\.png"/.test(panel) && /\.frg-intro-mark \{[\s\S]{0,400}animation: frg-intro-mark-in/.test(css));
  check('and it respects reduced motion', /prefers-reduced-motion: reduce\)[\s\S]{0,120}\.frg-intro-mark \{ animation: none/.test(css));
  check('the 3D mark reuses that image rather than loading it again',
    /new THREE\.Texture\(shown\)/.test(bodyOf('makeImageLogoMaterial')));
  check('its fade waits for its picture to be ready',
    /if \(ready && !ready\.done\) \{ going = true; continue; \}/.test(bodyOf('updateReveal')) && /item\.start = Math\.max\(item\.start, now\)/.test(bodyOf('updateReveal')));
  check('the plain image steps aside as the 3D mark arrives, or at once for any other model',
    /classList\.add\("gone"\)/.test(bodyOf('updateReveal')) && /if \(!plan\._introLogo\) \{ \$\("frgIntroMark"\)\?\.classList\.add\("gone"\); makeEnvironment\(\); \}/.test(bodyOf('buildPlan')));
}

console.log('\nThe first frame does not wait:');
{
  const runtime = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'runtime.js'), 'utf8');
  const boot = readFileSync(join(here, '..', '..', 'src', 'boot.js'), 'utf8');
  check('the runtime\'s four files are read together, once, and may be read again after a failure',
    /loading = loading \|\| Promise\.all\(\[/.test(runtime) && ['three.module.min.js', 'OrbitControls.js', 'TransformControls.js', 'RoomEnvironment.js'].every((f) => runtime.includes(f)) && /\.catch\(\(err\) => \{ loading = null; throw err; \}\)/.test(runtime));
  check('reading starts when the pointer first reaches the 3D Forge tab, with one listener that removes itself',
    /e\.target\.closest\('#tabForge'\)/.test(runtime) && /document\.removeEventListener\('pointerover', warm, true\)/.test(runtime));
  check('the mode takes the runtime from there, loaded before the modes',
    /await window\.HCForgeRuntime\.load\(\)/.test(bodyOf('startThree')) && boot.indexOf("'/js/forge/runtime.js'") > 0 && boot.indexOf("'/js/forge/runtime.js'") < boot.indexOf("'/modes/boot.js'"));
  check('the scene starts before the saved projects are read, and waits for neither',
    (() => { const m = bodyOf('mount'); const a = m.indexOf('const three = initThree()'), b = m.indexOf('await loadForgeProjects()'); return a > 0 && b > a && /await three;/.test(m); })());
  check('one start at a time, so a second open waits for the first',
    /threeStarting = threeStarting \|\| startThree\(\)\.finally/.test(src));
  check('reflections are made after the first frame, at once for a model, and again after the context comes back',
    !/PMREMGenerator/.test(bodyOf('startThree')) && /requestAnimationFrame\(\(\) => setTimeout\(makeEnvironment, 0\)\)/.test(bodyOf('startThree')) && /environmentMade = false; makeEnvironment\(\);/.test(src) && /new THREE\.PMREMGenerator\(renderer\)/.test(runtime));
}

console.log('\nFrames are drawn only when something changes:');
{
  const vm = await import('node:vm');
  const runtime = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'runtime.js'), 'utf8');
  const box = { window: {}, Promise };
  vm.createContext(box);
  vm.runInContext(runtime, box, { filename: 'runtime.js' });
  const R = box.window.HCForgeRuntime;
  const make = (moving = () => false, ready = () => true) => {
    const queue = [], drawn = [];
    const loop = R.onDemand({ step: (now, last) => { drawn.push(last); return moving(drawn.length); }, ready, raf: (f) => { queue.push(f); return queue.length; }, cancel: () => { queue.length = 0; } });
    const flush = (most = 50) => { let n = 0; while (queue.length && n++ < most) queue.shift()(n); return n; };
    return { loop, drawn, flush, queue };
  };
  { const t = make(); t.loop.want(); const n = t.flush(); check('asked once, it draws the frames it was owed and stops', t.drawn.length === 2 && n === 2 && !t.loop.running && t.drawn.join() === 'false,true', t.drawn.join()); }
  { const t = make(); t.flush(); check('asked for nothing, it draws nothing', t.drawn.length === 0 && !t.loop.running); }
  { const t = make((n) => n < 10); t.loop.want(1); t.flush(); check('it goes on while the frame just drawn says something moves, then stops', t.drawn.length === 10 && !t.loop.running, String(t.drawn.length)); }
  { const t = make(); t.loop.want(); t.loop.want(); t.loop.want(5); check('asking again while it runs starts no second loop', t.queue.length === 1); t.flush(); check('...and the largest request is drawn', t.drawn.length === 5); }
  { let ok = false; const t = make(() => false, () => ok); t.loop.want(); check('it does not start while drawing is not possible', t.queue.length === 0); ok = true; t.loop.want(); t.flush(); check('...and starts when asked again once it is', t.drawn.length === 2); }
  { const t = make(() => true); t.loop.want(); t.flush(3); t.loop.stop(); check('stop ends it at once', !t.loop.running && t.queue.length === 0); }
  {
    const queue = []; let drawn = 0, most = 0, loop;
    loop = R.onDemand({ step: () => { drawn++; if (drawn <= 20) loop.want(); return false; }, ready: () => true, raf: (f) => { queue.push(f); return queue.length; }, cancel: () => {} });
    loop.want(); let n = 0; while (queue.length && n++ < 200) { queue.shift()(n); most = Math.max(most, queue.length); }
    check('a frame that asks for frames while it is drawn starts no second loop', most === 1 && queue.length === 0 && drawn === 21, `drawn ${drawn}, most waiting ${most}`);
  }
  const draw = bodyOf('drawFrame');
  check('a frame reports movement from the camera settling, a part fading in and the mark floating',
    /let moving = !!controls\?\.update\(\);/.test(draw) && /moving = updateReveal\(now \|\| performance\.now\(\)\) \|\| moving;/.test(draw) && /moving = moving \|\| logoBobT < BOB_END;/.test(draw) && /return moving;/.test(draw) && /return going;/.test(bodyOf('updateReveal')));
  check('the mark settles still after one rise and fall, and starts still with reduced motion',
    /const BOB_END = Math\.PI \* 2, BOB_FADE = 1\.5;/.test(src) && /prefers-reduced-motion: reduce\)"\)\.matches \? BOB_END/.test(draw) && /const k = Math\.min\(1, \(BOB_END - logoBobT\) \/ BOB_FADE\);/.test(draw) && /m\.position\.y = m\.userData\.logoBaseY \+ bob \* k;/.test(draw));
  check('the parts below the floor are marked on the last frame too, so a drag ends marked right', /if \(\+\+underfloorTick % 8 === 0 \|\| last\) updateUnderfloorHighlights\(\);/.test(draw));
  check('the camera, the gizmo, a resize, the reflections and every recorded step ask for frames',
    /controls\.addEventListener\("change", \(\) => startLoop\(\)\)/.test(src) && /transformControls\.addEventListener\("change", \(\) => startLoop\(\)\)/.test(src) && /renderer\.setSize\(w, h, false\);\n    startLoop\(\);/.test(src) && /window\.__forgeRoomEnv\); startLoop\(\); \}/.test(src) && /function log\(label, message, kind, tokens\) \{\n    startLoop\(\);/.test(src));
  check('and so does anything done in the studio, or a key pressed while it is open',
    /for \(const type of \["pointerdown", "pointerup", "click", "wheel", "input", "change"\]\) \$\("forge-mode-wrap"\)\?\.addEventListener\(type, \(\) => startLoop\(\), \{ capture: true, passive: true \}\);/.test(src) && /document\.addEventListener\("keydown", \(\) => \{ if \(mounted\) startLoop\(\); \}, true\);/.test(src));
  check('coming back to the tab draws the view again', /await three; startLoop\(\);/.test(bodyOf('mount')));
  check('nothing schedules a frame of its own', !/requestAnimationFrame\(animate\)/.test(src) && !/function animate\(/.test(src));
}

console.log('\nThe 3D context is handed back while 3D Forge is left:');
{
  const vm = await import('node:vm');
  const runtime = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'runtime.js'), 'utf8');
  const timers = new Map(); let seq = 0;
  const box = { window: {}, Promise, setTimeout: (f, ms) => { timers.set(++seq, { f, ms }); return seq; }, clearTimeout: (id) => timers.delete(id) };
  vm.createContext(box);
  vm.runInContext(runtime, box, { filename: 'runtime.js' });
  const R = box.window.HCForgeRuntime;
  const fire = () => { for (const [id, t] of [...timers]) { timers.delete(id); t.f(); } };
  const renderer = () => {
    const on = {}, calls = [];
    return { calls, forceContextLoss: () => calls.push('lose'), forceContextRestore: () => { calls.push('restore'); (on.webglcontextrestored || []).forEach((f) => f()); },
      domElement: { addEventListener: (type, f) => { (on[type] = on[type] || []).push(f); } } };
  };
  const r = renderer();
  R.away(r);
  check('left, nothing is handed back at once, and the wait is half a minute', r.calls.length === 0 && [...timers.values()][0]?.ms === 30000 && R.AWAY_MS === 30000);
  R.back(r);
  check('back within it, the context is kept and nothing waits', r.calls.length === 0 && timers.size === 0 && !R.gaveBack(r));
  R.away(r); R.away(r);
  check('left twice, one wait', timers.size === 1);
  fire();
  check('after the wait the context is handed back, and its loss is known to be on purpose', r.calls.join() === 'lose' && R.gaveBack(r) === true);
  R.away(r);
  check('...and not handed back twice', timers.size === 0);
  R.back(r);
  check('back, it is asked for again, and once restored a later loss counts as the system\'s', r.calls.join() === 'lose,restore' && R.gaveBack(r) === false);
  R.away(null); R.back(null);
  check('before the view exists, nothing happens', timers.size === 0 && R.gaveBack(null) === false);
  check('the mode hands it back on leaving and asks for it on return, and says nothing of a loss it caused',
    /window\.HCForgeRuntime\.away\(renderer\);/.test(bodyOf('destroy')) && /mounted = true; window\.HCForgeRuntime\.back\(renderer\);/.test(bodyOf('mount'))
    && /if \(!window\.HCForgeRuntime\.gaveBack\(renderer\)\) \{ setStatus\("Paused"\); log\("Viewport", "The system took the 3D context back/.test(src)
    && /if \(!window\.HCForgeRuntime\.gaveBack\(renderer\)\) log\("Viewport", "3D context restored", "ok"\);/.test(src));
}

console.log('\nA part that cuts a hole is not measured as the object:');
{
  const vm = await import('node:vm');
  const runtime = readFileSync(join(here, '..', '..', 'src', 'js', 'forge', 'runtime.js'), 'utf8');
  const box = { window: {}, Promise };
  vm.createContext(box);
  vm.runInContext(runtime, box, { filename: 'runtime.js' });
  const R = box.window.HCForgeRuntime;
  // A stand-in for three's Box3: a box grows by the bounds each child carries.
  class Box3 { constructor() { this.min = [Infinity, Infinity, Infinity]; this.max = [-Infinity, -Infinity, -Infinity]; }
    isEmpty() { return this.min[0] > this.max[0]; }
    expandByObject(o) { for (let k = 0; k < 3; k++) { this.min[k] = Math.min(this.min[k], o.b[k]); this.max[k] = Math.max(this.max[k], o.b[k + 3]); } return this; }
    setFromObject(g) { for (const c of g.children) this.expandByObject(c); return this; } }
  const part = (b, op) => ({ b, userData: { node: { op } } });
  const pot = { children: [part([-55, 0, -55, 55, 110, 55]), part([-6, -15, -6, 6, 15, 6], 'subtract'), part([-52, 8, -52, 52, 118, 52], 'subtract')] };
  const solid = R.solidBox({ Box3 }, pot);
  check('a drain hole below the floor and a cut above the rim leave the pot as tall as it is', solid.min[1] === 0 && solid.max[1] === 110);
  const allCuts = R.solidBox({ Box3 }, { children: [part([0, 0, 0, 1, 1, 1], 'subtract')] });
  check('...and a group of cuts alone is measured whole', allCuts.max[1] === 1);
}

console.log('\nThe intro mark floats above the floor:');
{
  const y = Number((src.match(/const INTRO_LOGO_Y = FLOOR_Y \+ ([\d.]+) \/ 2 \+ ([\d.]+);/) || []).slice(1).reduce((a, b) => a / 2 + Number(b), 0));
  const [, h] = src.match(/type: "logo_img",[\s\S]{0,200}?height: ([\d.]+)/) || [];
  const [, bob] = src.match(/const bob\s+= Math\.sin\(logoBobT\) \* ([\d.]+);/) || [];
  const [, pulse] = src.match(/const pulse = 1 \+ Math\.sin\(logoBobT \* 1\.3\) \* ([\d.]+);/) || [];
  const lowest = y - (Number(h) / 2) * (1 + Number(pulse)) - Number(bob);
  check('its lowest point stays above the floor through the bob and the pulse', Number.isFinite(lowest) && lowest > 0, `lowest ${lowest}`);
  check('it is placed at that height, and the camera looks at its middle from the same distance',
    /position: \[0, INTRO_LOGO_Y, 0\]/.test(src) && /camera\.position\.set\(0, INTRO_LOGO_Y \+ 0\.15, 4\.8\);/.test(src) && /controls\.target\.set\(0, INTRO_LOGO_Y, 0\);/.test(src));
}

console.log('\nThe design prompt asks for a model, not a part count:');
{
  check('no node-count demand', !/\b24 to 56\b|\b38 to 86\b/.test(src),
    'asking for dozens of parts is what produced a pile of shards');
  check('symmetry is delegated to the app', /set "mirror" on it/.test(src));
  // The prompt tells a design to lay an object along X or Z. Offering only the
  // x plane meant every object laid along X had a symmetry that could be
  // described and not asked for.
  check('and any of the three planes can be named',
    /"mirror": "x", "y" or "z"/.test(src));
  check('audit markers are forbidden rather than requested',
    /Do not add audit markers/.test(src));
  check('few parts that read correctly is stated', /FEW PARTS THAT READ CORRECTLY/.test(src));
  // One unit, stated once, with nothing beside it saying otherwise. The prompt
  // used to ask for sizeMm in millimetres, show example sizes around one, tell
  // the design to build at whatever scale suited it and to keep coordinates
  // within -3..3 — so models picked a unit each, and the unit they picked
  // decided what the app did to them.
  const design = bodyOf('askModelForPlan');
  check('the design is told every length is in millimetres',
    /Write every length in millimetres at the object's real size/.test(design));
  check('and nothing tells it to keep to a small range or pick its own scale',
    !/-3\.\.3/.test(design) && !/whatever scale suits/.test(design));
  check('the example sizes are millimetres too', /"width":40/.test(design) && !/"radius":0\.5/.test(design));
  check('the schema offers no audit role while the rules forbid audit markers',
    !/structure\|surface\|detail\|audit/.test(src));
  check('the repair pass keeps a colour in the shape the design gives it',
    /"color":"#8a9aa8"/.test(bodyOf('repairForgeJson')) && !/"color":"#9b7a46"/.test(bodyOf('repairForgeJson')));
  // A real run returned a fish standing on its tail. The prompt had never said
  // which way is up, so the model had no reason to lay it down.
  check('the axis convention is stated', /\+Y is up/.test(src));
  check('length-wise objects are told to lie down', /HORIZONTAL axis/.test(src));
}

console.log(`\n${pass} passed, ${fail} failed  (src/modes/forge/mode.js)`);
process.exit(fail ? 1 : 0);
