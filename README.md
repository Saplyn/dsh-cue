# dsh-cue

Select the computer icon in the upper-right corner of a started conversation to see what needs your attention and which agents are running across all workspaces. DSH hides this toolbar on a blank New Session page. Select a row to open that conversation in the current window. Click a section heading to collapse or expand it. Use **↑/↓** to move between items, **Enter** to select, and **Esc** to return to the toolbar button.

- **Amber:** a question, approval, plan review, or other request needs input. Opening a request doesn’t answer it. Hidden timed questions remain listed while DSH reports them as answerable.
- **Red:** an unread turn failed.
- **Green:** an unread result. This follows DSH’s unread marker, which also covers cancelled turns and manual unread marks. It does not guarantee success.
- **Gray spinner:** an agent is running. The **Running** section has no badge and is available even when the toolbar button has no count.

Badges count only parent sessions with an attention item. Each family appears once, under its most urgent request or result, or under **Running** if it has no attention items. Active agents in an attention section also show **Running** on their row. Helpers appear under their parent while running or when they have a request or failure, not for routine completions. Side conversations are grouped with their parent too. Ordinary forks stay separate. Archived sessions are excluded.

dsh-cue reads DSH’s existing session, workspace and reading state. Viewing the loaded conversation in the focused main window clears natural unread reminders. DSH shares those reminders across clients of the running host, not across host restarts. Pending approvals depend on the requests delivered to this client. dsh-cue does not poll, retain conversations, store chat content, or grant permission.

## Notifications

The tab title is prefixed with the number of sessions needing attention, for example `(2) My task — DeepSeek Harness`. It updates when DSH changes the session title and is removed when nothing needs attention. This works even when browser notifications are not allowed.

On the first opening of dsh-cue in a browser session, the browser may ask for notification permission. If allowed, a system notification is sent for each *new* request, failure, or unread result when the tab is hidden, the window is unfocused, or the affected session is not the one being viewed. Running agents alone do not send notifications. Notifications already present when the page loads are not announced. Selecting a notification focuses the window and opens the corresponding conversation. If permission is denied or unsupported, the tab-title count remains available.

## Install and test

Choose **Plugins → Add plugin** and select this directory. Keep the directory in place: local installations link to it. Run `node --test` here to test the inbox logic. The browser uses the React runtime provided by DSH; no package installation or build step is required.

The computer icon is from [Lucide](https://lucide.dev/icons/computer), distributed under the [ISC license](LICENSE.lucide).
