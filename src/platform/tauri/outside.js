// ==============================================================
// A command the sandbox could not carry out, on Windows
//
// There the agent's commands run in a sandbox made of a restricted copy of
// the account's own access (src-tauri/src/security/windows_fence.rs), and
// Windows makes its own secure connections only for a program with the whole
// of it. So a tool that uses them (cargo, .NET, Windows' curl) fails at every
// https address, in the few words Windows has for it.
//
// Those words are looked for here, in the output of a command that failed
// inside the sandbox. HashGentic then asks the person about that one command,
// outside it, every time and in every mode; the answer is never kept
// (platform/tauri/hashgentic.js, guard.js). A no leaves the command's own
// result, with a line that tells the model why it failed.
//
// Published as window.HCOutside. Checked by scripts/checks/outside.mjs.
// ==============================================================
(function () {
  'use strict';

  const REFUSED = /0x8009030e|SEC_E_NO_CREDENTIALS|No credentials are available in the security package|Could not create SSL\/TLS secure channel|The SSL connection could not be established|Authentication failed, see inner exception|The underlying connection was closed: An unexpected error occurred on a (?:receive|send)|Unsupported SSL backend/i;

  /** What the person is told before the command may run outside the sandbox. */
  const ASK = 'It could not reach the internet from inside the sandbox: it uses Windows\' own secure connections, which work only outside it. Run again outside the sandbox, it can reach anything your account can, except what the app refuses by name.';
  /** What the model is told when it is not run again. */
  const TOLD = 'It failed because it uses Windows\' own secure connections, which do not work in the sandbox commands run in. The person was asked and did not allow it outside. Do not try it again: use a tool with its own connections (node, npm, python, pip, git, go), or say what they can run themselves.';

  /** Whether a finished command failed for that reason: on Windows, in the sandbox, with those words. */
  function stopped(result, platform) {
    if (!result || !platform || platform.fenced !== true || !/^windows$/i.test(String(platform.os || ''))) return false;
    if (!result.code || result.code === -1 || result.timedOut || result.stopped) return false;   // -1: ended by its time limit or by Stop
    return REFUSED.test(`${result.stderr || ''}\n${result.stdout || ''}`);
  }

  window.HCOutside = { stopped, ASK, TOLD };
})();
