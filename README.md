# dsh-knock

Open the bell in the upper-right corner of a started conversation to see what needs your attention and which agents are running across all workspaces. DSH hides this toolbar on a blank New Session page. Select a row to open that conversation in the current window. Click a section heading to collapse or expand it. Use **↑/↓** to move between items, **Enter** to select, and **Esc** to return to the bell.

- **Amber:** a question, approval, plan review, or other request needs input. Opening a request doesn’t answer it. Hidden timed questions remain listed while DSH reports them as answerable.
- **Red:** an unread turn failed.
- **Green:** an unread result. This follows DSH’s unread marker, which also covers cancelled turns and manual unread marks. It does not guarantee success.
- **Gray spinner:** an agent is running. The **Running** section has no badge and is available even when the bell has no count.

Badges count only parent sessions with an attention item. Each family appears once, under its most urgent request or result, or under **Running** if it has no attention items. Active agents in an attention section also show **Running** on their row. Helpers appear under their parent while running or when they have a request or failure, not for routine completions. Side conversations are grouped with their parent too. Ordinary forks stay separate. Archived sessions are excluded.

Knock reads DSH’s existing session, workspace and reading state. Viewing the loaded conversation in the focused main window clears natural unread reminders. DSH shares those reminders across clients of the running host, not across host restarts. Pending approvals depend on the requests delivered to this client. Knock does not poll, retain conversations, store chat content, or grant permission.

## Install and test

Choose **Plugins → Add plugin** and select this directory. Keep the directory in place: local installations link to it. Run `node --test` here to test the inbox logic. The browser uses the React runtime provided by DSH; no package installation or build step is required.
