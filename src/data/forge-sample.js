// ==============================================================
// The part 3D Forge loads for "Load a sample model"
//
// A real part, to turn, measure, change and export before any model is asked
// for one. It is the bracket the shape checks already hold
// (scripts/corpus/bracket.json), and scripts/checks/forge-prepare.mjs keeps
// the two the same.
//
// Published as window.HCForgeSample. A fresh copy each time, since the Forge
// changes the plan it is given.
// ==============================================================
(function () {
  'use strict';

  const PLAN = {
    "name": "Bracket",
    "nodes": [
      {"id": "base", "name": "base plate", "type": "box", "role": "structure", "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "params": {"width": 1.2, "height": 0.12, "depth": 0.8}},
      {"id": "upright", "name": "upright", "type": "box", "role": "structure", "position": [-0.54, 0.5, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "params": {"width": 0.12, "height": 1.0, "depth": 0.8}},
      {"id": "gusset", "name": "gusset", "type": "extrude", "role": "surface", "position": [-0.42, 0.06, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "params": {"points": [[0, 0], [0.5, 0], [0, 0.5]], "depth": 0.1}},
      {"id": "boss", "name": "boss", "type": "cylinder", "role": "detail", "position": [0.36, 0.06, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], "params": {"radius": 0.16, "height": 0.1, "segments": 32}},
    ],
  };

  window.HCForgeSample = { plan: () => JSON.parse(JSON.stringify(PLAN)) };
})();
