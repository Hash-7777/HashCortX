// ==============================================================
// A command the sandbox could not carry out, on Windows
//
// There the agent's commands run in a sandbox made of a restricted copy of
// the account's own access (src-tauri/src/security/windows_fence.rs), and
// Windows makes its own secure connections only for a program with the whole
// of it. So a tool that uses them (cargo, .NET, Windows' curl) fails at every
// https address, in the few words Windows has for it.
//
// A folder on a network drive, or on a drive letter given to a folder, is out
// of its reach altogether: each command runs in a sign-in of its own there,
// and such a drive belongs to the account's.
//
// Both are looked for here, in the output of a command that failed inside the
// sandbox. HashGentic then asks the person about that one command,
// outside it, every time and in every mode; the answer is never kept
// (platform/tauri/hashgentic.js, guard.js). A no leaves the command's own
// result, with a line that tells the model why it failed.
//
// Published as window.HCOutside. Checked by scripts/checks/outside.mjs.
// ==============================================================
(function () {
  'use strict';

  const REFUSED = /0x8009030e|SEC_E_NO_CREDENTIALS|No credentials are available in the security package|Could not create SSL\/TLS secure channel|The SSL connection could not be established|Authentication failed, see inner exception|The underlying connection was closed: An unexpected error occurred on a (?:receive|send)|Unsupported SSL backend/i;

  /** What the sandbox itself says of a folder it cannot reach (windows_fence.rs), with NOT_RUN as the result. */
  const ELSEWHERE = /This folder is on a network drive or on a drive letter given to a folder, which the sandbox cannot reach/;
  const NOT_RUN = 125;

  const OUTSIDE = 'Run outside the sandbox, it can reach anything your account can, except what the app refuses by name.';
  /** For each: what the person is told before the command may run outside, and what the model is told when it may not. */
  const CONNECTION = {
    ask: `It could not reach the internet from inside the sandbox: it uses Windows' own secure connections, which work only outside it. ${OUTSIDE}`,
    told: 'It failed because it uses Windows\' own secure connections, which do not work in the sandbox commands run in. The person was asked and did not allow it outside. Do not try it again: use a tool with its own connections (node, npm, python, pip, git, go), or say what they can run themselves.',
  };
  const FOLDER = {
    ask: `The sandbox cannot reach this folder: it is on a network drive or a drive letter given to a folder. ${OUTSIDE}`,
    told: 'It was not run: the sandbox commands run in cannot reach this folder, which is on a network drive or a drive letter given to a folder. The person was asked and did not allow it outside. Do not try it again: no command works here. Use the file tools, and say that the project has to be on a drive of this computer for commands to run in the sandbox.',
  };

  /** Which of the two a finished command failed for, on Windows and in the sandbox, or null. */
  function stopped(result, platform) {
    if (!result || !platform || platform.fenced !== true || !/^windows$/i.test(String(platform.os || ''))) return null;
    if (!result.code || result.code === -1 || result.timedOut || result.stopped) return null;   // -1: ended by its time limit or by Stop
    if (result.code === NOT_RUN && ELSEWHERE.test(result.stderr || '')) return FOLDER;
    return REFUSED.test(`${result.stderr || ''}\n${result.stdout || ''}`) ? CONNECTION : null;
  }

  window.HCOutside = { stopped, CONNECTION, FOLDER };
})();
