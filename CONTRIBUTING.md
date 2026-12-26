# Contributing to HashCortx

Thanks for considering a contribution. HashCortx is a local-first desktop AI app, and contributions that respect that principle (no telemetry, no required cloud services, user data stays local) are the most welcome.

## Before you start

- **Open an issue first** for anything non-trivial. A 5-minute conversation about the approach saves both of us hours of rework if your PR isn't a fit.
- Bug fixes with a clear repro can skip straight to a PR.
- Cosmetic-only changes (formatting, renaming, doc tweaks) are unlikely to be merged unless they fix something concretely confusing.

## Development setup

```bash
git clone https://github.com/Hash-7777/HashCortX.git
cd HashCortX
npm install
npm run tauri dev
```

Requirements: Node 18+ and Rust through `rustup`, and for your system:

- **macOS:** Xcode Command Line Tools
- **Windows:** the MSVC build tools and WebView2
- **Linux:** Ubuntu 24.04 or newer, with the Tauri v2 system libraries

On an Intel Mac, or a processor without AVX2, build without the search model, as the [README](README.md#install) shows.

Build a distributable:
```bash
npm run tauri build
# → src-tauri/target/release/bundle/
```

## Code style

- **JS:** match what's already there — no new linter, no new formatter. The codebase is plain JS, no TypeScript, no bundler.
- **Rust:** `cargo fmt` before committing.
- **No emoji — anywhere.** Not in the UI, the code, a comment, a prompt the app
  sends a model, the docs, a commit message or a PR description. Where a mark is
  needed, draw it: an inline SVG on `currentColor`, sized and aligned with the
  icon set it joins, so it takes the colour around it and renders the same on
  every machine. Where one isn't, use the word. `npm run check:no-emoji` reads
  every text file in the repository and names the file, the line and the
  character; the `commit-msg` hook applies the same rule to your message. Turn
  both on once per clone with `git config core.hooksPath .githooks`.
- **HTML/CSS:** use the tokens in `src/css/vars.css`. Don't introduce new fonts or colour systems — there are already three, which is two too many. See [docs/BRAND.md](docs/BRAND.md) before picking a colour.

## Architecture rules

- `src/platform/` is the only place allowed to touch `window.__TAURI__`. Mode files reach native code through it, never directly. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) says what every folder holds.
- Modes, one folder each in `src/modes/`, must not import one another. Cross-module access goes through the `window._H` bridge.
- Every filesystem or shell call from a tool must go through `HC.guard.request()` — no exceptions — and is independently re-checked against the Rust denylist.
- API keys currently live in a plain-text JSON bundle in the app's own local store, **not** in the Keychain. That is a deliberate trade tied to the build being unsigned. Read [docs/SECURITY.md](docs/SECURITY.md) before changing anything about key handling.
- No telemetry. No analytics. No "phone home." Ever.

## Pull requests

- Keep PRs focused. One feature or one fix per PR.
- Update `README.md` or `MODES_GUIDE.txt` if your change affects user-visible behavior.
- Include a "How I tested this" section in the PR description.
- Run `npm run check` (it reads the source, several checks at a time, and
  prints each one's output whole and in order; `npm run check:one-by-one` runs
  the same list one after another) and, for anything that touches a
  mode's controls, `npm run sweep` — which opens each mode in a headless browser,
  clicks every control that is visible from a cold start, and reports whatever
  throws. The checks cannot see a handler that fails only when it runs, and that
  is where the defects here have actually been. `npm run align` is the same
  idea for how a control looks: it measures every button in every mode and
  reports any whose mark or label does not sit on the button's own centre line.
  For a change to HashGentic's tools, instructions or loop, run
  `npm run bench:coder -- --model <a local model>` before and after it and
  compare the two with `--compare`, or `--compare last` for the latest
  earlier run of the same model: a change there is kept when more tasks
  pass, or as many pass for less, and the comparison names any cost (steps,
  tool calls, tokens, minutes) that rose with no more passes. `--place gpu`
  or `--place cpu` runs a local model on the graphics chip or the processor. A cloud model runs the same way, as
  `--model cloud:<provider>:<model>`, with its key in
  `HASHCORTX_BENCH_KEY_<PROVIDER>` in your terminal; its requests are billed
  as any other. `npm run bench:coder -- --smoke` checks the
  loop itself in seconds, with no model.
  `npm run models` asks each provider whether the models listed in
  `src/data/cloud-models.js` still exist. It needs no key: OpenRouter,
  SambaNova and NVIDIA answer without one, and the rest are read from the page
  each publishes about its models, or from its list when its key is in the
  environment. Run it before a release: that list is other people's decisions
  and it goes stale on their schedule.
- Expect review feedback. Drive-by PRs that ignore the architecture rules above will be closed.

## What I'm *not* looking for

- Switching to a different framework (React, Vue, Svelte, etc.) — the plain-JS choice is deliberate.
- Bundlers, transpilers, or build steps beyond what Tauri already does.
- Telemetry of any kind, including "anonymous" or "opt-in" analytics.
- AI-generated PRs that don't show evidence of human review and testing.

## Questions

Open a [Discussion](https://github.com/Hash-7777/HashCortX/discussions) instead of an issue.
