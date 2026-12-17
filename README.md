# Caption Assistant 1.3.7 for Windows

## Updating from 1.2 or 1.1

Close the old overlay and run the new installer. In chrome://extensions reload Caption Assistant, approve the scripting permission if prompted and confirm extension version 1.3.4 (unchanged in desktop 1.3.7). If it still shows an older build, disable the old copy and load the new resources/extension folder as described below. Refresh Meet and the saved ChatGPT tab after saving drafts. Use both updated components. Version 1.1 only inserted drafts.

## Install once

1. Close the old app. Double-click **release\\Caption Assistant Setup.exe**. This unsigned x64 installer creates desktop and Start menu shortcuts for the current Windows user. No Node.js or terminal is needed.
2. At the welcome prompt, click **Show folder**. Explorer highlights the bundled **extension** folder. Open it and copy its address from the Explorer address bar.
3. In Chrome 130 or newer open **chrome://extensions**. If you already use the old pairing-based extension, disable that copy. Enable **Developer mode**, click **Load unpacked**, paste the folder address and select that folder. Use one Chrome profile. Chrome requires your authorization. A managed browser may restrict unpacked extensions or native messaging.
4. Refresh existing Meet and ChatGPT tabs after saving any drafts. Leave the extension installed and enabled. No pairing, API key, popup or connection button is required. If you missed the prompt, right-click the desktop shortcut, choose **Open file location** and look under **resources\\extension** beside the installed executable.

## Every day

Double-click **Caption Assistant**. Open Google Meet and turn on captions (CC). The window stays on top. Drag the header, resize the edges, scroll up to read and scroll back down to follow. Alt+F4 closes the overlay. Its receiver runs while the app is open.

- **Copy** copies the selected session including the current live line and speaker names. Live view renders the newest 150 segments.
- **Send to ChatGPT** submits the prompt and all unsent captions for the selected session, including speaker names. The first send includes the conversation so far. Later sends include new lines and continuations since the last confirmed submission. A revised caption is marked as a correction. Progress survives restarts and follows the Meet session even if you change ChatGPT tabs. If the message limit is reached, use Send again for the remaining captions to an existing saved conversation in the same Chrome profile. When multiple saved chats are open, choose once. A single chat is selected automatically. The chosen tab and path stay selected while valid in that browser session. Close the selected tab to change destinations. No chat is created. A new matching user turn confirms submission in the page, not server acceptance or answer completion. Drafts and busy conversations are protected. If submission is uncertain, inspect the thread before retrying. Only Copy writes to the clipboard.
- **History** shows full sessions by date and time. Choose a session to review it or select text and press Ctrl+C. Back returns to live captions. Separate Meet tabs and page reloads create separate sessions.

LIVE indicates recognized captions, WAITING indicates a connected browser without an active caption row, CONNECTING means the receiver is listening without an authenticated extension, and OFFLINE means the receiver is unavailable. For persistent OFFLINE, check Chrome extensions, refresh the tabs and reopen the app. Load the installed copy if an earlier unpacked version is still active. Avoid running multiple copies in different profiles.

## SwiftBridge Answer Document

Run one SwiftBridge Mentor instance on the same Windows desktop and integrity level. Click **Send to ChatGPT** as usual. The extension arms the observer before clicking Send and associates the reply with the newly verified user turn.

To diagnose a missing response, run this PowerShell command immediately after sending, while the overlay is open.

```powershell
(Invoke-RestMethod http://127.0.0.1:37641/health).answerTrace | Format-Table -AutoSize
```

The last 400 events are held in memory. They contain timestamps, fixed stage names and numeric values such as character counts or sequence numbers. Look for worker.selected, dom.armed, dom.question, dom.snapshot, worker.forwarded, electron.received, sync.started, helper.received, helper.located and sync.confirmed. An early snapshot can be replayed after submission verification. A nonzero dom.draft_length before dom.armed means the existing draft blocked submission. Save your draft yourself before retrying.

 The Windows helper locates the AnswerPopout window and its exact RichDocEdit control via UI Automation. It can invoke the named Answer document button when the window is closed. It never targets the main question box.

The first words of the next reply replace the previous synchronized answer in place. Subsequent chunks append to the new answer. Unrelated text already in the editor when the helper starts stays above the answer. For answers at the very top, start with an empty document. A local SHA-256 fingerprint and start offset let the writer recognize an unchanged prior answer after a restart. The checkpoint contains no document text. Paragraphs use one line break. Manual edits pause replacement to protect your changes. A 100 ms mutation timer groups growing text. The worker keeps the latest snapshot in Chrome session memory for local connection recovery. Electron serializes writes and advances its cursor only after UI Automation reads back the expected document. Growth adds only the suffix. A revision replaces the smallest differing span between a shared prefix and suffix. The helper sends targeted Unicode input without using the clipboard or replacing the document. SwiftBridge may briefly take keyboard focus. The helper attempts to restore the previous window if the user has not changed focus.

Avoid typing into the document while a reply is streaming. A changed document, ambiguous target, missing focus, unsupported selection or failed readback pauses that answer and displays a reason. Check SwiftBridge before continuing. A new verified send starts a fresh answer. Leave the ChatGPT tab on the same conversation. A browser navigation, desktop restart, or new turn can end tracking. The observer expires after 30 minutes. The application transfers rendered answer text, not rich formatting. SwiftBridge may separately save or share its document according to its own behavior.

For an opt-in real-editor test, open an empty Answer Document and run `node tests/packaged.cjs --swiftbridge` with Caption Assistant closed. This writes short synthetic samples and removes them only after an exact match. The browser pages are locally simulated. The standard packaged test does not write to SwiftBridge.

## Connection diagnostics

While the app is open, run this PowerShell command on the same computer.

    Invoke-RestMethod http://127.0.0.1:37641/health | Format-List

The loopback endpoint returns counters and connection state. It omits text, tab URLs, session IDs and credentials. A healthy connection has listening and authenticated True. A legacy version means an older extension is connected. Reload the extension in chrome://extensions and refresh both tabs. If the version remains old, check the extension folder. The standard installed location is %LOCALAPPDATA%\Programs\caption-assistant\resources\extension.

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
