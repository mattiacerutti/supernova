# Changelog

All notable changes to Supernova are documented in this file.

## [Unreleased]

### Breaking Changes

### Added

- Added code mode so the agent can combine tool calls in a script and return only the output it needs.
- Added subagents so the main agent can delegate tasks that run in parallel.
- Added steering with Enter and a follow-up queue with Option/Alt + Enter while the agent works. You can swap these shortcuts in Settings → Chat, edit or remove pending messages, reorder queued tasks and change the model for the next request.

### Changed

- Changed agent replies and reasoning to format Markdown as it arrives instead of waiting for the next paragraph.
- Changed open chats to pick up edits to instructions and skill descriptions on the next model request and refresh the `$` menu automatically.

### Fixed

- Fixed extra line breaks, incorrect list numbering, duplicate checklist markers, ignored table alignment and unstyled subheadings in agent replies.
- Fixed code blocks with blank lines splitting during streaming, which could leave part of the code out when copying.
- Fixed completed reasoning and intermediate replies showing raw Markdown while the agent continued working.

### Removed

## [0.9.0]

### Breaking Changes

- Moved Supernova's data from `~/.supernova/userdata/agent` to `~/.supernova`, and sign-ins from `auth.json` into Supernova's own store. The first start copies your settings, `models.json`, sign-ins and sessions, checks each copy, and moves installed Pi packages. Existing worktrees stay in `~/.supernova/userdata`; once you have no worktrees left there, you can delete it. Earlier versions cannot read the new layout.
- Instructions and skills now come only from `~/.agents/` and the project's `AGENTS.md` (or `CLAUDE.md`) and `.agents/skills/`. Supernova's data folder, a project's `.supernova/skills/`, and the `skills` setting are no longer read; move those files to `~/.agents/`.
- Sessions from Supernova versions before 0.7.0 are no longer imported. To keep them, start any version from 0.7.0 up to this one once before upgrading.
- Changed `models.json` to define and override chat models only, and removed `PI_OFFLINE`. Its format comes from Pi but is now Supernova's own, described in [Models](docs/models.md) and [Settings](docs/settings.md); keys Supernova can't apply show as an error in the model list.
- Removed workspace checkpoints. Undo, redo and revert now change only the conversation, and upgrading deletes existing workspace snapshots.

### Added

- Added the ⌘, (Ctrl+, on Windows and Linux) shortcut to open settings.
- Added the ability to stop manual compaction.

### Changed

- Changed settings to open as a dialog over the app, so closing it leaves you on the conversation you were on, as you left it. Settings no longer has its own address.
- Changed `settings.json` and `models.json` edits to apply without reopening sessions. An edit that breaks either file keeps the last working version in use and reports the error.
- Changed Supernova to run on Pi 1.9.1.
- Changed tool arguments to roll into place only when their text changes, not when the tool first appears.

### Fixed

- Fixed the timeline scrollbar fading along with messages near the top and bottom of the conversation.
- Fixed tool calls that arrived together appearing one at a time after the timeline had already scrolled to make room for them.
- Fixed the composer losing your draft when a message couldn't be sent.

## [0.8.0]

### Breaking Changes

- Changed Supernova to run on Pi 1.5.1, which migrates a session's file to its storage format the first time the session opens.

### Added

- Added a divider in forked sessions where the copied conversation ends and the fork's own messages begin.
- Appearance settings now include interface, code and diff, and terminal font sizes, plus comfortable, wide, and full-width conversations.

### Changed

- Changed terminals to show the right screen when you reopen or reload one, including full-screen programs such as vim and htop, and at the terminal's current size. Before, a reopened terminal replayed its last output, which could garble the screen or lose a full-screen program entirely.
- Changed terminals to stay responsive while a command prints a lot of output: a slow connection skips to the current screen instead of falling seconds behind, and typing echoes without the delay it had.
- Changed the providers list to update in every open window when a provider is connected or disconnected, and to allow one provider login at a time.
- Sidebars now use a smooth ease-out when opening and a faster ease-in when closing.
- The sidebar's leading icon now only marks pinned sessions. Worktree and forked sessions show small markers after their title instead. Hovering or focusing a worktree or forked session opens a card beside it with its full title, status, and worktree branch.
- Changed sending a message to rise it into place at the end of the timeline instead of scrolling it to the top above blank space, and to keep your place when you send while scrolled up.

### Fixed

- Fixed chats finishing in the background not moving up in the sidebar or showing a blue dot. Activity times update as entries are saved, without moving running chats between pages.
- Fixed programs that ask the terminal a question, such as where the cursor is or whether the background is light or dark, getting an answer from every open window, which could show up as stray text at the prompt. They now get one answer, even with the terminal open in no window.
- Fixed a provider login continuing on the server after its window was closed or reloaded. An unfinished login now also ends after 10 minutes.
- Screen readers now announce the message composer and the sidebar's pinned, forked, and worktree session markers.
- Fixed OpenAI subscription login failing because an installation device ID was missing.
- Session times in the sidebar and command palette now keep counting while the app is open. Before, a session showed the time it had when it last changed or when the app started, so it could read "now" days later.
- The command palette's Open session in page now opens with its apps listed instead of empty first. Searching sessions drops results that no longer match as you type, instead of showing the previous search's results until the new ones arrive.
- Long URLs and other unbroken text in assistant messages now wrap instead of running past the conversation column.
- Fixed the end of the timeline sitting under the rolled back messages drawer, including after reverting to a message you scrolled up to, and a turn losing its message actions and "Worked for" summary after `/compact`.
- Fixed undo sometimes leaving a file unchanged when the agent edited it without changing its size, within a second of the last Git index update. The checkpoint missed the edit, so there was nothing to restore.
- Fixed the timeline moving what you were reading when a response with reasoning or several messages finished, or when earlier messages loaded.
- Fixed the timeline jumping or scrolling to the bottom while you were scrolled up and the message box grew, after sending a few messages in the same session.

## [0.7.0]

### Breaking Changes

- Sessions are now stored as SQLite files under `sessions` in the agent directory. Sessions from earlier versions are imported on first start: each keeps its visible conversation (messages, tool calls, and compactions) and can be continued, but undo on its imported turns no longer restores files, and turns it had undone or branched away from are not kept. Archived sessions are not imported. The old session files move to `sessions/legacy` and are not deleted.
- Pi extensions now run against the durable engine through a compatibility layer, and some no longer work as before. Streaming events (`message_update`, `tool_execution_update`), `input`, `session_compact`, `model_select`, `thinking_level_select`, and the session tree, fork, switch, and info events are not delivered; `before_agent_start` runs but its result is not applied. Extensions that subscribe to an undelivered event are reported in the session. Tools, providers, and the remaining events work as they did. See [Pi compatibility](docs/pi-compatibility.md#extensions).

### Added

- Themes can override individual generated colors instead of only the seed values.
- In the desktop app, the command palette can open the current session's worktree (or its project, for sessions without one) in VS Code, Cursor, or Zed, whichever are installed, or in Finder or File Explorer.
- Terminal tabs can be detached: closing a running terminal asks whether to keep its shell running on the server or kill it. The + menu lists the session's terminals this window does not show, from other windows or detached here, to attach to.

### Changed

- Reduced startup time and memory use, and improved responsiveness while streaming long sessions.
- Improved responsiveness when expanding large work histories, navigating checkpoints, switching sessions, or resizing side panels.
- Improved responsiveness when opening, revisiting, scrolling, and resizing large tool diffs.
- Changed the file viewer and Changes diffs to scroll long lines horizontally instead of wrapping them.
- Changing the model, thinking level, workspace mode, or base branch rolls the changed words of the label into place while the button resizes. Live work summaries and individual tool titles and arguments use the same word-level animation. Starting a session fades the welcome screen out as the composer glides to the bottom; opening a session or the new-session screen from elsewhere fades it in as it rises into place, while moving between sessions swaps them at once. Hover colors fade in, and menus open from the side of the button they belong to.
- A window keeps its workspace tabs across reloads, and only its own: a new window or browser tab no longer opens every terminal the session has. Terminals are numbered ("Terminal 2"), and a terminal closed in another window shows as closed instead of freezing.
- A terminal's output is sent only to windows showing it, instead of every terminal's output to every window with a terminal open. Whoever resizes or focuses a shared terminal last sets its size.
- Sessions now run on Pi's durable engine (`pi-durable`). Every streamed partial, tool output, and turn is written to the session's file before it is shown, so a server restart or crash resumes an interrupted response from where it stopped instead of losing it, and a browser that opens a session mid-response sees everything produced so far.
- Running sessions show their activity in the sidebar as soon as the app connects, including sessions started from another browser or before this one opened.
- Pinned sessions are now stored on the server and shared across browsers and devices, instead of in each browser's local storage. Existing pins are not carried over.
- The sidebar loads a project's sessions five at a time from the server instead of loading all of them and revealing more locally.
- Renaming, pinning, and archiving a session now update the sidebar at once instead of after a server round trip and reload. Archiving the open session also leaves it for the new-session screen at once.
- The workspace terminal now renders with xterm.js and its WebGL renderer instead of `ghostty-web`, and the shell is resized together with the grid instead of 150 ms later. Heavy output is batched on the server before it is sent, so a build log no longer stalls input; resizing the panel no longer leaves wrapped output or overlapping rows.
- Settings → Extensions → Update now reinstalls extensions in open sessions; a restart is no longer needed for the update to take effect.
- Updated Pi to 1.2.0. The agent's `read` tool can now show image files (PNG, JPEG, GIF, WebP) to the model instead of failing.
- A session's place in the sidebar is set when it is sent a message, not by each response update, so sessions running at the same time no longer swap positions while they answer.

### Fixed

- Fixed pasted messages losing line breaks when sent, and plain-text pastes collapsing blank lines.
- Work-summary shimmer now continues across rolling words without jumping when the label grows or shrinks.
- Reopening a running tool group no longer replays its tree and title entrance animations; new calls still animate as they arrive.
- Fixed sending a message after a large turn briefly removing and reloading already-loaded history.
- Fixed the timeline jumping, briefly showing different text, or overlapping messages when earlier history loads while scrolling up.
- Fixed checkpoint initialization failing on long Windows paths and terminal shutdown using unsupported signals. Closing a terminal now waits for its process to exit.
- Fixed imported Windows sessions appearing missing because their project paths used backslashes. Existing imported sessions are repaired automatically without reimporting conversations.
- Closing the command palette now restores focus to the previously focused control, including the composer, without focusing an unrelated control when nothing was focused.
- Fixed the new-chat composer not receiving focus automatically when opened.
- The rolled-back messages drawer now hides immediately when sending a new message after undo, instead of waiting for the session update.
- Extension limitation notices now show the installed package's name instead of entry folders such as `src`.
- Fixed image attachments being omitted from messages in the packaged desktop app when automatic image resizing is enabled.
- Terminals and agent commands in the desktop app no longer inherit `ELECTRON_RUN_AS_NODE`, so Electron apps started from them (such as `bun dev:desktop`) open normally instead of running as Node. They also no longer inherit Supernova's Pi directory settings, so running `pi` inside Supernova uses your own Pi configuration.

## [0.6.0]

### Added

- Added a command palette, opened with ⌘K (Ctrl+K on Windows and Linux) or the sidebar's Search button. It searches sessions and actions together, starts a new session in the current project or a chosen one, and opens projects without leaving the palette.
- Added keyboard shortcuts to show and hide the sidebar (⌘B, Ctrl+B on Windows and Linux) and the workspace panel (⌥⌘B, Ctrl+Alt+B).
- Added worktree sessions: two pickers under the composer choose whether a new session runs in the project's current checkout or in a new Git worktree branched off a chosen base branch. The worktree gets a random `supernova/<adjective>-<noun>` branch, a "Creating worktree" marker shows in the timeline while it is set up, worktree sessions carry a marker in the sidebar and their branch under the composer, and archiving one asks whether to remove its worktree and branch.
- Added a Terminal tab to the workspace panel: a shell on the server in the session's worktree or project. Several can be open per session; a shell keeps running while you switch sessions and ends when its tab is closed, the session is archived, or the server stops.

### Changed

- Session titles are now generated in the background: the first response starts immediately and the title appears when it is ready, instead of the first turn waiting for it.

### Fixed

- Fixed desktop development failing with “Electron uninstall” because dependency installation did not download the Electron binary.
- Fixed terminal tabs failing to start in packaged desktop builds because their native dependencies were missing.
- Fixed project expansion animations in the sidebar during development.
- Fixed sidebar and workspace widths animating during window resizing and growing back after being constrained by a narrower window.
- Fixed the composer controls briefly disabling when returning to a project's new-session screen.

### Removed

- Removed the separate session search and open project dialogs; the command palette replaces both.

## [0.5.0]

### Added

- Added session forking: a fork action on an assistant's final message opens a new session with the conversation up to that message.
- Added an Extensions section to General settings with a button that updates installed Pi packages, like `pi update --extensions`.
- Added an About section to General settings that shows the app version and checks for, downloads, and installs updates.

### Changed

- Changed long session names in the sidebar to fade out at the edge instead of ending in an ellipsis, and to scroll slowly into view while hovered.
- Changed the sidebar to drop the hover pin button on chat rows and show a fork marker in its place; pinning stays in the chat actions menu.
- Sending the first message of a new session now keeps the composer in place and slides it down into the session, instead of switching pages.

### Fixed

- Fixed slow chat archiving for sessions with many checkpoints.
- Fixed the composer shrinking and shifting once its model pickers finished loading.
- Fixed the composer briefly dropping and sliding back into place when its height changed, such as after undo or redo restored a message.
- Fixed tool inputs staying hidden until execution instead of appearing as each tool call finishes generating.
- Fixed model errors in the timeline, such as "This operation was aborted" after stopping a response, showing a timestamp above the error with extra spacing; they now render like other session errors.

## [0.4.0]

### Changed

- Redesigned tool calls in the timeline: consecutive tool calls are grouped under a one-line summary that expands into an animated tree, and each tool shows a clear action label such as "Ran", "Read", or "Edited".
- Settled turns now fold their intermediate steps behind the final response, and the timeline animates more smoothly as responses stream in.
- Updated the sidebar footer layout and update button appearance.
- Updated the desktop shell to Electron 44 (Chromium 152), which includes upstream fixes for GPU rendering glitches in translucent windows on macOS.

### Fixed

- Fixed newly available models disappearing when the remote model catalog rejected Supernova's reported Pi version.
- Removed a redundant full-window backdrop filter from translucent desktop layouts, reducing GPU compositing overhead during streaming.
- Reduced style recalculation during scrolling and message anchoring, especially in code-heavy conversations.
- Fixed new messages jumping or stopping short while being pinned when responses arrive quickly or timeline geometry changes.
- Fixed keyboard scrolling being overridden by the new-message pinning animation.
- Fixed workspace folders losing their expanded state when opening a file from the full-panel explorer.
- Fixed menu and suggestion panel corners not matching the rounding of the items inside them.

## [0.3.0]

### Added

- Added a workspace panel in sessions for browsing project files and reviewing Git changes with unified or split diffs, including repository selection for multi-repository projects.

### Changed

- Changed the update button location to the far right of the sidebar footer, opposite Settings and Nightly.
- Changed the model picker to prioritize model names so long provider names no longer hide them in Favorites and Recents.

### Fixed

- Fixed sending a message right after selecting a newly available model (for example, right after adding a provider package) failing with "Selected model is not available." until the message was resent.

## [0.2.0]

### Added

- Added global and project settings.json support.
- Added support for headless Pi extensions, packages, and expanded skill discovery.

### Changed

- Changed the agent runtime to Pi 0.85.1.
- Changed skill suggestions to load once per project and filter locally.

## [0.1.1]

### Added

- Added automatic loading of shared instructions from `~/.agents/AGENTS.md` alongside project instructions.

### Changed

- Changed nightly desktop builds to use a distinct app icon across macOS, Windows, and Linux.
- Changed tool details inside collapsed work groups to render only when expanded, so opening or scrolling through long sessions with many file edits no longer stalls on hidden diffs.

### Fixed

- Fixed the update button remaining visible during sidebar collapse; it now disappears immediately when the sidebar is collapsed.
- Fixed restoring saved checkpoints after checkpoint capture was disabled or failed, with confirmation before discarding uncaptured workspace changes.
- Fixed checkpoint confirmation text flashing to a different warning during the closing animation.
- Fixed optimistic checkpoint navigation flashing back before confirmation; the timeline now stays in place unless navigation is canceled or fails.
- Fixed the timeline briefly dropping below the bottom when a response with several messages finishes while following.
- Fixed a sent message flashing at the top of the timeline, or the scroll that pins it there stuttering, when the response starts arriving during that scroll. The timeline also keeps following when a fast response outgrows the space below the pinned message.

## [0.1.0]

### Breaking Changes

- Changed packaged desktop storage to a stable app origin; browser-local preferences and project lists from earlier desktop builds are not carried over. Server-side sessions and credentials are unchanged.

### Added

- Added 24-hour message times beside copy actions, with user message actions ordered as time, copy, and revert.
- Added a matrix-style dot animation beside the Thinking label, respecting reduced-motion preferences.
- Added automatic desktop updates: Supernova checks for new releases in the background and shows an Update pill next to the navigation arrows to download the update, then confirms before restarting into it.
- Added a nightly release channel published every night at 3AM UTC as a separate Supernova (Nightly) app that installs alongside stable and updates independently.

### Changed

- Changed sidebar sessions to show the same actions menu as session headers, with inline renaming in the sidebar.
- Changed macOS and Linux desktop launches to inherit the full login-shell environment, with broader shell support and a fallback for interactive startup failures.

### Fixed

- Fixed the macOS About menu showing the package name instead of Supernova.
- Fixed local startup port conflicts by assigning available API ports and reporting occupied explicit ports clearly.

## [0.0.1-beta.11]

### Added

- Added dot on the sidebar to indicate sessions with unseen activity.
- Added drag-and-drop reordering of sidebar projects.

### Changed

- Changed the model picker to refresh Pi's remote model catalogs so newly supported models become available without updating Supernova.
- Redesigned the settings pages with flat, uncontained sections, larger section headers, a wider content column, and a breadcrumb header.
- Changed the theme setting from a dropdown to a card library that previews each theme's light and dark palettes.

### Fixed

- Fixed new lines being cut off at the bottom of a fully expanded composer instead of scrolling into view.

## [0.0.1-beta.10]

### Added

- Added native Windows translucency to the sidebar, matching the existing macOS appearance setting.

### Changed

- Changed Windows to use native window controls integrated into the app header instead of a separate title bar.
- Changed new user messages to be scrolled to the top when sent.
- Changed streamed timeline growth to animate while auto-following.
- Upgraded the Pi runtime dependency to 0.83.0 and expanded provider sign-in dialogs to support provider-defined authentication prompts.
- Changed session timelines to reopen at the latest message instead of restoring the previous scroll position.
- Refined the default theme's colors for a calmer, more consistent interface.
- Redesigned the composer menus, model picker, and dialog search fields for a more consistent look.
- Changed workspace checkpoints to use app-owned shadow repositories with multi-repository snapshots, conflict-checked restores, rollback, and archived-session cleanup.
- Refined work and compaction status rows with bordered and separator conversation markers, including a shimmer while compaction is in progress.
- Increased the timeline's bottom spacing to keep the latest message slightly above the composer.

### Fixed

- Fixed session titles overlapping the forward navigation button when the sidebar was closed on Windows and Linux.
- Fixed the Windows title-bar app icon appearing pixelated at small display sizes.
- Fixed opening uncached sessions repeatedly parsing every saved Pi session.
- Fixed failed session title generation persisting a placeholder instead of falling back to the first user message.
- Fixed OAuth-backed providers failing to send messages in packaged desktop builds.
- Fixed the scroll-to-latest button briefly appearing while opening a session.
- Fixed new session timelines failing to follow responses when they first grew beyond the viewport.
- Fixed rejected message commands leaving a session unable to accept another message.
- Fixed active user messages appearing twice after switching between streaming sessions.
- Fixed timeline and composer overlays allowing message text to show through their backgrounds.
- Fixed context usage staying stale during active turns, appearing as zero when unknown, and losing valid measurements after compaction, aborts, or checkpoint navigation.
- Fixed error notifications letting underlying message text show through their background.
- Fixed the scroll-to-latest button's outline letting timeline messages show through it.
- Fixed undoing or reverting a just-anchored message leaving blank space in the timeline instead of pinning the previous turn to the bottom.
- Fixed the open-project dialog not showing a message when no folders match.

## [0.0.1-beta.9]

### Added

- Added a new Appearance settings tab, with customizable themes and fonts.

### Changed

- Changed open-project browsing to cache directory entries, filter typed path segments locally, prefetch likely navigation destinations, and provide parent-directory navigation.
- Overhauled the default Supernova theme.

### Fixed

- Fixed the new-chat Supernova logo visibility in light mode and improved its edge rendering in both themes.
- Fixed long unbroken composer text wrapping instead of overflowing the input.
- Fixed composer suggestion menus reopening with the previously selected item instead of the first item.

### Removed

- Removed the placeholder General settings tab.

## [0.0.1-beta.8]

### Changed

- Upgraded the Pi runtime dependency to 0.80.6.
- Changed checkpoint undo, redo, revert, and restore actions to update the session timeline immediately while navigation completes.

### Fixed

- Fixed checkpoint navigation so undo, redo, and message restores keep the model and reasoning picker selection stable.
- Fixed the scroll-to-latest button staying visible after checkpoint navigation scrolls the timeline to the latest message.

## [0.0.1-beta.7]

### Added

- Added composer draft persistence when switching between new chats and existing sessions.

### Changed

- Changed Pi runtime dependency to 0.80.3.
- Changed the context window menu to use clearer text hierarchy with a bounded usage meter and visible percentage.
- Changed major scrollable areas to use shadcn/ui `scroll-fade` edge fades when more content is available.
- Changed streaming status shimmer effects to use shadcn/ui `shimmer`.
- Changed the scroll-to-latest button to animate when appearing and disappearing.
- Changed checkpoint restores to use repo-local incremental snapshots and batched Git restores for faster undo and redo in large projects.
- Changed checkpoint undo to work after carrying uncommitted changes onto a new Git branch.

### Fixed

- Fixed undoing a turn so manual file changes made between completed turns are preserved.

## [0.0.1-beta.6]

### Added

- Added a session context usage indicator next to the model selector.

### Changed

- Changed Pi runtime dependency to 0.79.7.
- Changed sidebar session age labels to show `now` for recent activity.
- Changed session timeline skill file reads to display as loaded skills instead of generic file reads.

### Fixed

- Improved new chat startup speed so the first sent message appears immediately.
- Fixed sidebar session age labels wrapping onto multiple lines.
- Fixed automatic threshold compaction showing the chat footer as Thinking instead of Compacting context while compaction is running.
- Fixed model and reasoning selectors being unavailable while a message is streaming.
- Fixed renamed chats briefly flashing their previous title after confirming a new name.
- Fixed the Supernova icon on the new session page appearing clipped at the edges.
- Fixed the scroll-to-latest button overlapping rolled-back messages.
- Fixed the open-project dialog briefly flashing an empty subfolder state while folder suggestions are loading.

## [0.0.1-beta.5]

### Changed

- Changed the session timeline scroll-to-bottom button to appear as soon as the user scrolls away from the latest message.
- Changed the session timeline to maintain scroll position when switching between sessions.

### Fixed

- Fixed rolled-back messages reappearing when returning to a streaming session after sending a replacement message.
- Fixed rolled-back messages drawer layering so timeline content no longer appears above it.
- Fixed prefilled composer text reserving its height before the editor finishes loading.
- Fixed the session timeline staying bottom-pinned when the composer grows while the user is at the latest message.
- Fixed streaming sessions continuing to auto-scroll after the user scrolled slightly away from the latest message.
- Fixed streaming sessions losing auto-follow after switching away and back while already at the latest message.
- Fixed the session timeline scrolling to the bottom when a detached streaming message finishes or is stopped.
- Fixed the session timeline drifting slightly upward when the first streamed output replaces the initial thinking state.
- Fixed the initial thinking status and inline streaming status using different bottom spacing.

## [0.0.1-beta.4]

### Added

- Added a web fetch tool so agents can retrieve HTTP and HTTPS page content as markdown, text, or HTML.

### Fixed

- Fixed long user messages so they stay within the chat timeline and wrap instead of overflowing.

## [0.0.1-beta.3]

### Added

- Added sidebar session search.

### Changed

- Changed the session timeline to use custom virtua handling so the live tail is virtualized and streamed messages scroll reliably.

### Fixed

- Fixed reasoning-only assistant turns to use the same timeline spacing as normal assistant messages.
- Fixed stopped messages duplicating after stopping before the assistant response starts.

## [0.0.1-beta.2]

### Added

- Added chat actions in the session header for pinning, renaming, and archiving the current chat.

### Changed

- Changed the session chat timeline back to Legend List scrolling behavior, which fixed a lot of small janky behaviors with auto-scroll.
- Changed the rolled-back messages drawer to overlay the session instead of resizing it.
- Set a minimum desktop app window size.

### Fixed

- Fixed pinned sidebar chats so they remain visible even when older chats are hidden behind the project preview limit.
- Fixed the compact-width layout so the session panel shows by default and the sidebar toggle switches between full-width panels. Also made the settings sidebar keep its normal split layout while the page shrinks. ([#1](https://github.com/mattiacerutti/supernova/issues/1))

## [0.0.1-beta.1]

### Added

- Added a confirmation dialog before creating missing folders from the open-project dialog.
- Added a skeleton loading state for the providers settings page.

### Changed

- Replaced the session chat timeline virtualizer with TanStack Virtual.
- Changed the session footer to hide the Thinking label while a tool call is in progress.

### Fixed

- Fixed the scroll-to-bottom chat button border being transparent.

## [0.0.1-alpha.6]

### Changed

- Added a fade-in animation for newly revealed live assistant message text.
- Improved session work duration labels to show hours, minutes, and seconds.

### Fixed

- Fixed checkpoint navigation leaking undone messages into the agent's provider context.
- Fixed composer and sent-message references adding unintended visual spacing around adjacent text.
- Fixed the desktop app resetting its window size and position after reopening.

## [0.0.1-alpha.5]

### Added

- Added spring interaction for session pin icons when sessions are pinned or unpinned.

### Changed

- Added the app icon above the new chat prompt and improved styling.
- Allowed interactive with the message composer while a session is streaming.
- Made checkpoint undo and redo restore only checkpoint-changed worktree files without moving Git history or resetting staged changes.

### Fixed

- Fixed read tool line range labels to display the ending line relative to the starting offset.
- Fixed the session UI getting stuck when reverting messages after stopping an in-progress response.
- Fixed duplicate user messages appearing after refocusing the app while an agent response is streaming.

## [0.0.1-alpha.4]

### Added

- Added a projects sidebar action for collapsing all expanded projects.

### Changed

- Reworked provider OAuth login into a streamed, step-based flow with support for device-code or browser login.

### Fixed

- Removed display of partial tool-call arguments during streaming.
- Fixed command execution in the packaged desktop app so agents can find tools installed in the user's shell environment.
- Fixed the packaged desktop app forgetting opened projects, model preferences, and other local UI settings after restarting.

## [0.0.1-alpha.3]

### Breaking Changes

- Separated Supernova dev and production runtime state under `~/.supernova/dev` and `~/.supernova/userdata`, including Pi sessions, auth, and settings.

### Changed

- Split desktop icon generation into dev and production source sets.

## [0.0.1-alpha.2]

### Breaking Changes

### Added

### Changed

### Fixed

- Fixed macOS desktop packaging so unsigned alpha builds can launch correctly.

### Removed

## [0.0.1-alpha.1]

### Breaking Changes

### Added

- Initial alpha release of the Supernova desktop agent UI.

### Changed

### Fixed

### Removed
