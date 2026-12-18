# Caption Assistant 1.3.9 for Windows

## Set up a new Windows computer

The repository contains the source code. Build the installer once on each new computer, or copy a trusted installer you already built and skip to [Install and connect Chrome](#install-and-connect-chrome). After installation, use the desktop shortcut.

### Prerequisites

- Windows x64 and [Google Chrome](https://www.google.com/chrome/) 130 or newer.
- [Git for Windows](https://git-scm.com/downloads/win) and [Node.js](https://nodejs.org/) 24 or newer with npm for building from source.
- [.NET Framework 4.8](https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48) or newer with the Windows .NET Framework compiler. The build uses `%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`.
- SwiftBridge Mentor for streaming answers into its **Answer Document**.

### Clone, build and launch the installer

Open PowerShell in the folder where you want to keep the project. Run these commands in order. If a command fails, fix the error before continuing.

```powershell
git clone https://github.com/kundanchaudhary7657/caption-assistant.git
cd caption-assistant
npm.cmd ci
npm.cmd run package
& ".\release\Caption Assistant Setup.exe"
```

If you already cloned the repository, open PowerShell inside `caption-assistant` and start with `npm.cmd ci`. The package command builds the desktop app, Windows helpers and Chrome extension. The last command opens the unsigned installer and creates desktop and Start menu shortcuts for your Windows account.

### Install and connect Chrome

1. If you copied the installer from another computer, double-click **Caption Assistant Setup.exe**. Once installed, open **Caption Assistant**.
2. At the welcome prompt, click **Show folder** and open the highlighted **extension** folder. If you missed the prompt, right-click the desktop shortcut, choose **Open file location**, then open `resources\extension` beside the executable.
3. In the Chrome profile you use for Meet and ChatGPT, open `chrome://extensions`. Enable **Developer mode**, click **Load unpacked** and select that **extension** folder.
4. Alternatively, select the generated `extension` folder at the root of your clone. Keep that folder in place while Chrome uses it. Enable only one copy of Caption Assistant in one profile.
5. Save any drafts and refresh open Meet and ChatGPT tabs. No API key or pairing code is required. Managed browsers may restrict unpacked extensions or native messaging.

## Daily use

1. Start **Caption Assistant** from the desktop shortcut and leave it running.
2. Open Google Meet and enable captions (**CC**). Check that the overlay shows **LIVE** when someone speaks.
3. Sign in to ChatGPT in the same Chrome profile and open your saved conversation with your initial prompt, résumé and job description. Leave the composer empty.
4. For answer streaming, open SwiftBridge Mentor and its **Answer Document**.
5. Click **Send to ChatGPT**. Choose a conversation if prompted. Each new answer replaces the previous synchronized answer as soon as its first words arrive.

Drag the overlay header to move it. Scroll up to read earlier captions and back down to follow live speech. **Alt+F4** closes the overlay and its local receiver.

## Update an existing installation

Close Caption Assistant. Open PowerShell inside your existing `caption-assistant` clone and run these commands in order.

```powershell
git pull --ff-only
npm.cmd ci
npm.cmd run package
& ".\release\Caption Assistant Setup.exe"
```

Reopen Caption Assistant. In `chrome://extensions`, reload Caption Assistant and approve any requested scripting permission. Desktop 1.3.9 uses extension 1.3.9. If upgrading from 1.1 or 1.2 and Chrome still shows an older extension, disable the old copy and load the installed folder as described above. Save drafts and refresh Meet and ChatGPT.

## Toolbar and connection status

- **Copy** copies the selected session including the current live line and speaker names. Live view renders the newest 150 segments.
- **Send to ChatGPT** submits the prompt and all unsent captions for the selected session, including speaker names. The first send includes the conversation so far. Later sends include new lines and continuations since the last confirmed submission. A revised caption is marked as a correction. Progress survives restarts and follows the Meet session even if you change ChatGPT tabs. If the message limit is reached, use Send again for the remaining captions. When multiple saved chats are open, choose once. A single chat is selected automatically. The chosen tab and path stay selected while valid in that browser session. Close the selected tab to change destinations. No chat is created. A new matching user turn confirms submission in the page, not server acceptance or answer completion. Drafts and busy conversations are protected. If submission is uncertain, inspect the thread before retrying. Only Copy writes to the clipboard.
- **History** shows full sessions by date and time. Choose a session to review it or select text and press Ctrl+C. Back returns to live captions. Separate Meet tabs and page reloads create separate sessions.

LIVE indicates recognized captions, WAITING indicates a connected browser without an active caption row, CONNECTING means the receiver is listening without an authenticated extension, and OFFLINE means the receiver is unavailable. For persistent OFFLINE, check Chrome extensions, refresh the tabs and reopen the app. Load the installed copy if an earlier unpacked version is still active. Avoid running multiple copies in different profiles.

## SwiftBridge Answer Document

Run one SwiftBridge Mentor instance on the same Windows desktop and integrity level. Click **Send to ChatGPT** as usual. The extension arms the observer before clicking Send and associates the reply with the newly verified user turn.

To diagnose a missing response, run this PowerShell command immediately after sending, while the overlay is open.

```powershell
(Invoke-RestMethod http://127.0.0.1:37641/health).answerTrace | Format-Table -AutoSize
```

The last 400 events persist across restarts in `answer-trace.json` in the desktop app’s user data folder. They contain timestamps, fixed stage names and numeric values such as character counts or sequence numbers. Look for worker.selected, dom.armed, dom.question, dom.snapshot, worker.forwarded, electron.received, sync.started, helper.received, helper.located and sync.confirmed. An early snapshot can be replayed after submission verification. A nonzero dom.draft_length before dom.armed means the existing draft blocked submission. Save your draft yourself before retrying.

 The Windows helper locates the AnswerPopout window and its exact RichDocEdit control via UI Automation. It can invoke the named Answer document button when the window is closed. It never targets the main question box.

The first words of the next reply replace the previous synchronized answer in place. Subsequent chunks append to the new answer. Unrelated text already in the editor when the helper starts stays above the answer. For answers at the very top, start with an empty document. The checkpoint records the answer ID, exact start, length and SHA-256 fingerprints of the range and document. After an outside edit, only a unique matching block on line boundaries can be relocated. If the answer changed or matches multiple ranges, restore it or save notes elsewhere and empty the editor yourself before choosing Retry verified edit. The checkpoint contains no document text. Paragraphs use one line break. Manual edits pause replacement to protect your changes. A 100 ms mutation timer groups growing text. The worker keeps the latest snapshot in Chrome session memory for local connection recovery. Electron serializes writes and advances its cursor only after UI Automation reads back the expected document. Growth adds only the suffix. A revision replaces the smallest differing span between a shared prefix and suffix. The helper sends targeted Unicode input without using the clipboard or replacing the document. When the verified editor retains local focus, the helper writes directly to the SwiftBridge window in the background. SwiftBridge may briefly take keyboard focus if the editor is not focused. The helper attempts to restore the previous window if the user has not changed focus.

Avoid typing into the document while a reply is streaming. A changed document, ambiguous target, missing focus, unsupported selection or failed readback pauses that answer and displays a reason. Check SwiftBridge before continuing. A new verified send starts a fresh answer. Leave the ChatGPT tab on the same conversation. A busy or rejected Send leaves the current reply active. Tracking has no fixed stop timer. Within two hours of the latest verified activity, the app can reattach after a restart when the original tab, conversation and latest submitted message still match. The local recovery file stores IDs, hashes, lengths, sequence numbers and timestamps. Changing conversations or starting a new turn ends tracking. The application transfers rendered answer text, not rich formatting. SwiftBridge may separately save or share its document according to its own behavior.

For an opt-in real-editor test, open an empty Answer Document and run `node tests/packaged.cjs --swiftbridge` with Caption Assistant closed. This writes short synthetic samples and removes them only after an exact match. The browser pages are locally simulated. Add `--recovery` to check desktop restart and extension reload and `--soak` to stream beyond ten minutes. The standard packaged test does not write to SwiftBridge.

## Connection diagnostics

While the app is open, run this PowerShell command on the same computer.

    Invoke-RestMethod http://127.0.0.1:37641/health | Format-List

The loopback endpoint returns counters and connection state. It includes a random answer request ID and omits message text, tab URLs, meeting identifiers and credentials. Inspect the current pipeline with `(Invoke-RestMethod http://127.0.0.1:37641/health).answer | Format-List`. Compare observerAt and snapshotAt with workerSeq, lastReceivedSeq and lastConfirmedSeq. Check queue, helper, editor, lastFailure, recoveryAttempts and msSinceSuccess for stalled writes. Times ending in At are Unix milliseconds. Editor status describes the last write attempt. A matching prompt is required before any answer is forwarded. A worker heartbeat checks recovery every 18 seconds. Temporary editor failures retry with backoff. Run `powershell.exe -NoProfile -File tests/region.ps1` after building to test the compiled checkpoint code. A healthy connection has listening and authenticated True. A legacy version means an older extension is connected. Reload the extension in chrome://extensions and refresh both tabs. If the version remains old, check the extension folder. The standard installed location is %LOCALAPPDATA%\Programs\caption-assistant\resources\extension.

With the updated extension, meetTabs counts visible Meet tabs, scripts counts attached capture scripts, activeSessions counts tabs reporting caption rows. During speech, received counts incoming revisions and forwarded counts database changes dispatched to the overlay. Duplicate replays do not increment forwarded. If scripts is zero, verify site permissions and refresh Meet. If scripts is positive but received stays flat, check captions and the current Meet markup. WAITING never loads historical rows. Use History for past text.

While the desktop is closed, refused connections can appear in Chrome. Retry starts at 500 ms and caps at 10 seconds, with a Chrome alarm to wake a suspended worker. For development logs run npm.cmd run diagnostics and load the generated extension. Launch the debug build with node_modules\.bin\electron.cmd . in a terminal with ELECTRON_RUN_AS_NODE unset. Logs use event names and counts. Normal builds omit debug output.

## Privacy and storage

Get participant consent and check meeting, employer and interview rules before using transcription or AI assistance. The enabled extension captures Meet caption text even with the overlay closed. Unacknowledged revisions are queued in local Chrome storage for replay. Disable the extension when capture is inappropriate. The local SQLite transcript is retained across restarts in Electron userData, normally %APPDATA%\\Caption Assistant. Development builds can have a different profile. History and queued captions are unencrypted. There is no cloud history service. Sending explicitly places the selected question and recent context in ChatGPT, which may synchronize drafts. Clipboard history may retain copied text.

The app registers a per-user native messaging helper restricted to the bundled extension ID. Windows DPAPI protects its connection key. The extension obtains it in memory at connection time. Both ends authenticate via HMAC on 127.0.0.1 port 37641. There is no Windows boot service. Uninstall through Windows Apps and remove the extension separately. Local transcript history is retained.

## Developer checks

On Windows x64 with Node 24+ and the Windows .NET Framework compiler, run these in the project directory.

```powershell
npm.cmd ci
npm.cmd run extension
npm.cmd test
npm.cmd run smoke
$env:ELECTRON_RUN_AS_NODE = $null
.\node_modules\.bin\electron.cmd tests/composer.cjs
npm.cmd run package
.\node_modules\.bin\playwright-core.cmd install chromium --no-shell
npm.cmd run test:packaged
```

Close the normal app before testing. The packaged test launches the Windows executable and Chrome for Testing with isolated profiles, locally intercepted fixture pages and a temporary native host registration. It changes only the native host name in a temporary extension copy. The build runs TypeScript, esbuild and Vite. The smoke test uses an isolated profile, the compiled Windows helper, simulated Chrome messaging, tabs and storage, synthetic Meet and ChatGPT pages, real WebSocket, SQLite, and the Electron UI. It skips user registry registration. Packaging uses electron-builder and NSIS. The standalone folder build is in release\\win-unpacked. Keep all companion files together.

Before deployment verify installation and shortcut creation, Chrome's native messaging permissions, live Meet captions while backgrounded, captions off/on, speaker changes, Chrome and app restarts, multi-monitor position, and historical copy. With a saved ChatGPT conversation verify one automatic submission, prior messages and generation. Try multiple windows, an unsent draft, and a busy chat. Browser markup, localization, suspended tabs and organization policy can affect capture and insertion. No real signed-in browser interaction is part of the automated tests.
