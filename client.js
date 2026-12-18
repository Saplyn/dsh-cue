// This is a classic DSH client bundle. Keep the model and UI in one download;
// the package-local module also lets Node exercise the model without a browser.
window.__ModuleLoader__.load({
  id: 'dsh-cue',
  chunk: 'client.inbox.js',
  factory() {
    const isChild = row => row.origin === 'subagent' || row.origin === 'side';

    function workspaceIndex(items, defaultName) {
      // Match the workspace picker: only disambiguate titles that collide,
      // and expose the shortest useful path suffix instead of a full path.
      const titles = new Map();
      for (const workspace of items) {
        const title = workspace.title === 'default-workspace' ? defaultName : workspace.title;
        if (!titles.has(title)) titles.set(title, []);
        titles.get(title).push(workspace);
      }
      const names = new Map();
      for (const [title, peers] of titles) {
        for (const workspace of peers) {
          let name = title;
          if (peers.length > 1) {
            const pieces = workspace.path.split(/([\\/])/);
            let suffix = pieces.pop();
            while (pieces.length && (!suffix || peers.some(other => other !== workspace &&
              (other.path.endsWith('/' + suffix) || other.path.endsWith('\\' + suffix))))) {
              const separator = pieces.pop();
              suffix = pieces.pop() + separator + suffix;
            }
            name = suffix === title || suffix.endsWith('/' + title) || suffix.endsWith('\\' + title)
              ? suffix : `${title} (${suffix})`;
          }
          for (const id of workspace.sessionIds) names.set(id, name);
        }
      }
      return names;
    }

    // A hidden question card is still answerable. A queued reply, however,
    // settles it for the UI even before the agent admits the next message.
    function unanswered(values) {
      const active = values?.userQuestions?.active;
      if (!active?.length) return undefined;
      const queued = new Set();
      for (const lane of ['next-step', 'next-turn']) {
        for (const message of values.inbox?.[lane] ?? []) {
          if (message?.source?.kind === 'user-question-reply') queued.add(message.source.callId);
        }
      }
      return active.find(question => !queued.has(question.callId));
    }

    function attention(session, status, values) {
      const request = status?.pendingInteraction;
      // Reopening a transcript's read-only answer card also publishes a card.
      if (request && request.review === undefined) {
        const kind = ['approval', 'question', 'plan-review'].includes(request.kind) ? request.kind : 'input';
        return { kind, priority: 0, key: request.callId ?? request.key };
      }
      const question = unanswered(values);
      if (question) return { kind: 'question', priority: 0, reveal: question.callId, key: question.callId };

      // DSH acknowledges the loaded conversation in a visible, focused window.
      // Never clear an item just because the user opened dsh-cue or clicked a row.
      if (!status?.completionUnread) return null;
      if (status.completionFailed) return { kind: 'failed', priority: 1 };
      if (session.origin === 'subagent' || session.blank) return null;
      return { kind: 'unread', priority: 2 };
    }

    function parentOf(session, byId, archived) {
      const seen = new Set();
      let root = session;
      while (isChild(root) && root.parentId && !seen.has(root.id)) {
        if (archived.has(root.parentId)) return null;
        const parent = byId[root.parentId];
        if (!parent) break;
        seen.add(root.id);
        root = parent;
      }
      return root;
    }

    function compare(a, b) {
      return a.priority - b.priority || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
    }

    function distinguishChildren(group) {
      const byTitle = new Map();
      for (const row of group.rows) {
        if (row.id === group.id) continue;
        if (!byTitle.has(row.title)) byTitle.set(row.title, []);
        byTitle.get(row.title).push(row);
      }
      for (const rows of byTitle.values()) {
        if (rows.length < 2) continue;
        const names = new Map();
        for (const { name } of rows) names.set(name, (names.get(name) ?? 0) + 1);
        for (const row of rows) {
          const label = row.name && names.get(row.name) === 1 ? row.name : row.id;
          // Put the distinguishing name first so it survives title clipping.
          row.title = `${label} · ${row.title}`;
        }
      }
    }

    // Iterate byId, not just ids: the former also contains catalog-only helpers.
    function inbox(list, statuses, names, archived) {
      const groups = new Map();
      for (const session of Object.values(list.byId)) {
        const { id, updatedAt, parentId } = session;
        if (archived.has(id)) continue;
        const status = statuses.get(id);
        const running = (status?.running ?? session.running) === true;
        const reason = attention(session, status, list.projectionsBySession[id]?.values)
          ?? (running ? { kind: 'running', priority: 3 } : null);
        if (!reason) continue;
        const root = parentOf(session, list.byId, archived);
        if (!root) continue;
        if (!groups.has(root.id)) {
          groups.set(root.id, {
            id: root.id, title: root.title?.trim() || root.displayTitle,
            workspace: names.get(root.id), rows: [],
          });
        }
        const child = session.origin === 'subagent'
          ? list.projectionsBySession[parentId]?.values.subagentCatalog?.find(entry => entry.id === id)
          : undefined;
        if (child?.mode === 'external') continue;
        const title = child?.label || child?.name || session.title?.trim() || session.displayTitle;
        groups.get(root.id).rows.push({ id, title, name: child?.name, updatedAt, running, ...reason });
      }
      const result = [...groups.values()].filter(group => group.rows.length);
      for (const group of result) {
        distinguishChildren(group);
        group.rows.sort(compare);
      }
      return result.sort((a, b) => compare(a.rows[0], b.rows[0]));
    }

    // Don't repaint the header on unrelated session projection updates.
    function sameInbox(left, right) {
      return left.length === right.length && left.every((group, i) => {
        const next = right[i];
        return group.id === next.id && group.title === next.title && group.workspace === next.workspace
          && group.rows.length === next.rows.length && group.rows.every((row, j) => {
            const other = next.rows[j];
            return row.id === other.id && row.title === other.title && row.running === other.running
              && row.kind === other.kind && row.key === other.key && row.reveal === other.reveal;
          });
      });
    }

    function openConversation(ctx, row) {
      // The session controller resolves known child IDs to their direct-parent
      // addresses, including nested and retained children. Never jump to root instead.
      ctx.uiWorkspace.openSession(row.id);
      if (row.reveal) ctx.get('userQuestionPanels')?.reveal(row.id, row.reveal);
    }

    // Running is informational. Only a family with an attention item counts.
    function attentionCount(groups) {
      return groups.filter(group => group.rows[0].kind !== 'running').length;
    }

    // The first row is the family's most urgent item. Keep the family intact
    // even when a helper needs input while its parent is still running.
    function sections(groups) {
      const byKind = new Map();
      for (const group of groups) {
        const kind = group.rows[0].kind;
        if (!byKind.has(kind)) byKind.set(kind, []);
        byKind.get(kind).push(group);
      }
      return [...byKind].map(([kind, families]) => ({
        kind, families, count: kind === 'running' ? undefined : families.length,
      }));
    }

    function recoveryIndex(keys, previous) {
      if (!previous) return keys.findIndex(key => key?.startsWith('session:'));
      const same = keys.indexOf(previous.key);
      return same >= 0 ? same : Math.min(previous.index, keys.length - 1);
    }

    // Attention entries notify once per new request or result. Running rows are
    // informational and never notify. The key includes the request identity so
    // a new question in the same session is not mistaken for the previous one.
    function attentionEntries(groups) {
      const entries = [];
      for (const group of groups) {
        for (const row of group.rows) {
          if (row.kind === 'running') continue;
          entries.push({
            key: `${row.id}:${row.kind}:${row.key ?? row.reveal ?? ''}`,
            row, group,
          });
        }
      }
      return entries;
    }

    function attentionKeySet(entries) {
      return new Set(entries.map(entry => entry.key));
    }

    // Baseline is silent; only entries whose key was absent from the prior
    // snapshot become fresh notifications.
    function newAttention(known, entries) {
      return known === null ? [] : entries.filter(entry => !known.has(entry.key));
    }

    function mainSessionId(list) {
      return Object.values(list.byId).find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id;
    }

    // A focused window viewing the affected session already shows the request.
    // A hidden tab or another session yields a notification.
    function shouldNotifyAttention({ hidden, focused, currentId, rowId }) {
      return hidden || !focused || rowId !== currentId;
    }

    function titlePrefix(count) {
      return count > 0 ? `(${count}) ` : '';
    }

    function applyAttentionTitle(current, previousPrefix, count) {
      const base = previousPrefix && current.startsWith(previousPrefix)
        ? current.slice(previousPrefix.length) : current;
      return `${titlePrefix(count)}${base}`;
    }

    function position(rect, width, height) {
      const margin = 14;
      const size = Math.max(0, Math.min(324, width - 2 * margin));
      // Use the right gutter when the button is near the window edge. Otherwise
      // align to the button (e.g. when a wide file pane is open on its right).
      const right = width - rect.right < size / 2 ? margin : width - rect.right;
      const top = Math.max(margin, rect.bottom + 6);
      return {
        top, width: size, left: Math.max(margin, width - right - size),
        maxHeight: Math.max(0, Math.min(464, height - top - margin)),
      };
    }

    // The button is session-scoped. The popup lives in the shell so switching
    // sessions can start immediately without tearing down the closing frame.
    function createPopup() {
      let view = null;
      const listeners = new Set();
      function publish(next) {
        view = next;
        for (const listener of listeners) listener();
      }
      return {
        getSnapshot: () => view,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        show(content) { publish({ ...content, open: true }); },
        refresh(anchor, groups, notice) {
          if (view?.open && view.anchor === anchor && (view.groups !== groups || view.notice !== notice)) {
            publish({ ...view, groups, notice });
          }
        },
        close(anchor) {
          if (view?.open && view.anchor === anchor) publish({ ...view, open: false });
        },
        finish(leaving) {
          // A rapid reopen or a newer exit supersedes this transition.
          if (view === leaving && view?.open === false) publish(null);
        },
      };
    }

    // Cancelled transitions settle too (e.g. a change to reduced motion).
    // Other effects on the surface must not hold an invisible dialog open.
    function afterExit(effects, finish) {
      const pending = effects.filter(effect => ['opacity', 'transform'].includes(effect.transitionProperty));
      if (!pending.length) {
        finish();
        return;
      }
      let live = true;
      Promise.allSettled(pending.map(effect => effect.finished)).then(() => { if (live) finish(); });
      return () => { live = false; };
    }

    return {
      inbox, sameInbox, workspaceIndex, openConversation, attentionCount, sections, recoveryIndex, position, createPopup, afterExit,
      attentionEntries, attentionKeySet, newAttention, mainSessionId, shouldNotifyAttention, titlePrefix, applyAttentionTitle,
    };
  },
});

window.__ModuleLoader__.load({
  id: 'dsh-cue',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } = React;
    const {
      inbox, sameInbox, workspaceIndex, openConversation, attentionCount, sections, recoveryIndex, position, createPopup, afterExit,
      attentionEntries, attentionKeySet, newAttention, mainSessionId, shouldNotifyAttention, titlePrefix, applyAttentionTitle,
    } = require('./client.inbox.js');
    const slot = 'conversation.session.header.utilities';
    const ns = 'dsh-cue';
    const copy = {
      en: {
        title: ns, show: 'dsh-cue: agent activity', empty: 'You’re all caught up',
        trigger: 'dsh-cue: agent activity (sessions needing attention: {count})',
        'section.approval': 'Approvals', 'section.question': 'Questions', 'section.plan-review': 'Plan reviews',
        'section.input': 'Needs input', 'section.failed': 'Failed', 'section.unread': 'Unread results', 'section.running': 'Running',
        approval: 'Approval', question: 'Question', 'plan-review': 'Plan review',
        input: 'Needs input', failed: 'Failed', unread: 'Unread result', running: 'Running',
        ungrouped: 'Ungrouped', main: 'Main session',
        loading: 'Loading sessions…', offline: 'Some session statuses may be out of date.',
        workspaceError: 'Workspace information may be out of date.',
        error: 'Could not open this conversation. Try again.',
        'notify.title': '{title} needs attention',
        'notify.liveMany': '{count} sessions need attention, including {title}',
      },
      zh: {
        title: ns, show: 'dsh-cue：代理活动', empty: '暂无待处理事项',
        trigger: 'dsh-cue：代理活动（待关注会话：{count}）',
        'section.approval': '待审批', 'section.question': '待回答', 'section.plan-review': '待审核计划',
        'section.input': '待处理', 'section.failed': '执行失败', 'section.unread': '未读结果', 'section.running': '正在运行',
        approval: '待审批', question: '待回答', 'plan-review': '待审核计划',
        input: '待处理', failed: '执行失败', unread: '未读结果', running: '正在运行',
        ungrouped: '未分组', main: '主会话',
        loading: '正在加载会话…', offline: '部分会话状态可能不是最新状态。',
        workspaceError: '工作区信息可能不是最新状态。',
        error: '无法打开此会话，请重试。',
        'notify.title': '{title} 需要你关注',
        'notify.liveMany': '{count} 个会话需要你关注，包括 {title}',
      },
    };

    let permissionRequested = false;
    function requestNotificationPermission() {
      if (permissionRequested || typeof Notification !== 'function' || Notification.permission !== 'default') return;
      permissionRequested = true;
      try {
        const request = Notification.requestPermission();
        Promise.resolve(request).then(
          result => { if (result === 'default') permissionRequested = false; },
          () => { permissionRequested = false; },
        );
      } catch {}
    }

    function useAttentionVisibility() {
      const read = () => typeof document === 'undefined'
        ? { hidden: false, focused: true }
        : { hidden: document.visibilityState === 'hidden', focused: document.hasFocus() };
      const [state, setState] = useState(read);
      useEffect(() => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        const sync = () => {
          const next = read();
          setState(previous => previous.hidden === next.hidden && previous.focused === next.focused ? previous : next);
        };
        sync();
        document.addEventListener('visibilitychange', sync);
        window.addEventListener('focus', sync);
        window.addEventListener('blur', sync);
        return () => {
          document.removeEventListener('visibilitychange', sync);
          window.removeEventListener('focus', sync);
          window.removeEventListener('blur', sync);
        };
      }, []);
      return state;
    }

    function useAttentionTitle(count) {
      useLayoutEffect(() => {
        if (typeof document === 'undefined' || count <= 0) return;
        let prefix = '';
        const apply = () => {
          const current = document.title;
          const next = applyAttentionTitle(current, prefix, count);
          if (next !== current) document.title = next;
          prefix = titlePrefix(count);
        };
        apply();
        const observed = document.head ?? document.documentElement;
        if (!observed || typeof MutationObserver === 'undefined') {
          return () => {
            if (prefix && document.title.startsWith(prefix)) document.title = document.title.slice(prefix.length);
          };
        }
        const observer = new MutationObserver(apply);
        observer.observe(observed, { subtree: true, childList: true, characterData: true });
        return () => {
          observer.disconnect();
          if (prefix && document.title.startsWith(prefix)) document.title = document.title.slice(prefix.length);
        };
      }, [count]);
    }

    function useAttentionWatcher({ useSessions, useSessionStatus, useWorkspaces, useCueReady, jump, t }) {
      const statuses = useSessionStatus(table => table);
      const items = useWorkspaces(state => state.items);
      const archive = useWorkspaces(state => state.archivedSessionIds);
      const listReady = useSessions(state => state.phase === 'ready');
      const workspaceReady = useWorkspaces(state => state.phase === 'ready' && state.state !== 'error');
      const readingReady = useCueReady(value => value);
      const defaultName = t('workspace.defaultName');
      const names = useMemo(() => workspaceIndex(items, defaultName), [items, defaultName]);
      const archived = useMemo(() => new Set(archive), [archive]);
      const select = useCallback(list => inbox(list, statuses, names, archived), [statuses, names, archived]);
      const groups = useSessions(select, sameInbox);
      const currentId = useSessions(mainSessionId);
      const entries = useMemo(() => attentionEntries(groups), [groups]);
      const count = attentionCount(groups);
      const known = useRef(null);
      const active = useRef(new Map());
      const ready = listReady && workspaceReady && readingReady;
      const { hidden, focused } = useAttentionVisibility();
      const [live, setLive] = useState('');

      useEffect(() => {
        if (!ready) return;
        const keys = attentionKeySet(entries);
        if (known.current === null) {
          known.current = keys;
          return;
        }
        const fresh = newAttention(known.current, entries);
        known.current = keys;
        for (const [key, item] of active.current) {
          if (!keys.has(key) || (!hidden && focused && item.rowId === currentId)) {
            item.notification.close();
            active.current.delete(key);
          }
        }
        if (!fresh.length) return;
        setLive(fresh.length === 1
          ? t('notify.title', { title: fresh[0].row.title })
          : t('notify.liveMany', { count: fresh.length, title: fresh[0].row.title }));
        for (const entry of fresh) {
          if (!shouldNotifyAttention({ hidden, focused, currentId, rowId: entry.row.id })) continue;
          if (typeof Notification !== 'function' || Notification.permission !== 'granted') continue;
          try {
            const context = entry.row.id === entry.group.id
              ? (entry.group.workspace || t('ungrouped'))
              : `${entry.group.title} · ${entry.group.workspace || t('ungrouped')}`;
            const notification = new Notification(t('notify.title', { title: entry.row.title }), {
              body: `${t(entry.row.kind)} · ${context}`,
              tag: `${ns}:${entry.row.id}`,
            });
            notification.onclick = () => {
              try { window.focus(); } catch {}
              try { jump(entry.row); } catch {}
              notification.close();
              active.current.delete(entry.key);
            };
            notification.onclose = () => {
              if (active.current.get(entry.key)?.notification === notification) active.current.delete(entry.key);
            };
            active.current.set(entry.key, { notification, rowId: entry.row.id });
          } catch {}
        }
      }, [ready, entries, currentId, hidden, focused, jump, t]);

      useEffect(() => () => {
        for (const item of active.current.values()) item.notification.close();
        active.current.clear();
      }, []);

      useAttentionTitle(count);
      return live;
    }

    const glyphs = {
      arrow: 'm9 5.5 6.5 6.5L9 18.5',
      folder: 'M2.5 5.5a1 1 0 0 1 1-1H9l2.5 3h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1zM3 10h18',
    };
    function icon(name, size = 16) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: glyphs[name] }));
    }

    // lucide:computer (ISC), also used in icon.svg. See LICENSE.lucide.
    function computerIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M12 18h6M6 18h.01M8 6h1' }),
      h('rect', { x: 2, y: 14, width: 20, height: 8, rx: 2 }),
      h('rect', { x: 4, y: 2, width: 16, height: 12, rx: 2 }));
    }

    function statusIcon(kind) {
      if (kind === 'running') {
        return h('span', { className: 'cue-status', 'data-kind': kind, 'aria-hidden': true },
          h('svg', {
            className: 'cue-spinner', width: 14, height: 14, viewBox: '0 0 16 16',
            fill: 'none', stroke: 'currentColor', strokeWidth: 4 / 3,
          }, h('circle', { cx: 8, cy: 8, r: 6.33, opacity: 0.25 }),
          h('path', { d: 'M8 1.67A6.33 6.33 0 0 1 14.33 8', strokeLinecap: 'round' })));
      }
      const marks = {
        unread: 'm5.2 8.1 1.9 1.95 3.8-3.95',
        failed: 'm5.8 5.8 4.4 4.4m0-4.4-4.4 4.4',
        idle: 'M5.4 8h5.2',
      };
      const mark = marks[kind];
      return h('span', { className: 'cue-status', 'data-kind': kind, 'aria-hidden': true },
        h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none' },
          mark ? h('g', { stroke: 'currentColor', strokeWidth: 4 / 3, strokeLinecap: 'round', strokeLinejoin: 'round' },
            h('circle', { cx: 8, cy: 8, r: 19 / 3 }), h('path', { d: mark }))
            : h('path', {
              fill: 'currentColor', fillRule: 'evenodd',
              d: 'M8 1a7 7 0 1 1 0 14A7 7 0 1 1 8 1ZM7.25 4.8a.75.75 0 1 1 1.5 0v3.6a.75.75 0 1 1-1.5 0ZM8 10.3a.9.9 0 1 0 0 1.8.9.9 0 1 0 0-1.8Z',
            })));
    }

    function Count({ count }) {
      return h('span', { className: 'cue-count' }, count);
    }

    function Group({ group, current, t, choose, preview }) {
      const grouped = group.rows.some(row => row.id !== group.id);
      const workspace = group.workspace || t('ungrouped');
      const heading = `${group.title} · ${workspace}`;
      return h('div', { role: grouped ? 'group' : undefined, 'aria-label': grouped ? heading : undefined },
        grouped && h('div', { className: 'cue-parent', title: heading },
          icon('folder'),
          h('span', { className: 'cue-clip', dir: 'auto' }, group.title),
          h('span', { className: 'cue-clip cue-meta', dir: 'auto' }, workspace)),
        group.rows.map(row => {
          const title = grouped && row.id === group.id ? t('main') : row.title;
          const context = grouped ? heading : workspace;
          const alsoRunning = row.running && row.kind !== 'running';
          const status = t(row.kind);
          const reason = alsoRunning ? `${status} · ${t('running')}` : status;
          const meta = grouped ? status : workspace;
          const label = `${title} · ${reason} · ${context}`;
          const details = { title, context, reason, kind: row.kind };
          return h('button', {
            type: 'button', key: row.id, className: 'cue-row',
            'data-cue-focus': `session:${row.id}`,
            'aria-current': current === row.id ? 'page' : undefined,
            'aria-label': label, title: preview ? undefined : label,
            onPointerEnter: event => {
              if (event.pointerType !== 'touch') preview?.show(event.currentTarget, details);
            },
            onPointerLeave: preview?.hide,
            onFocus: event => {
              if (event.currentTarget.matches(':focus-visible')) preview?.show(event.currentTarget, details);
            },
            onBlur: preview?.hide,
            onClick: () => choose(row),
          }, statusIcon(row.kind),
          h('span', { className: 'cue-clip cue-name', dir: 'auto' }, title),
          h('span', { className: 'cue-clip cue-meta', dir: 'auto' }, alsoRunning ? `${t('running')} · ${meta}` : meta),
          h('span', { className: 'cue-arrow' }, icon('arrow', 14)));
        }));
    }

    function Section({ kind, families, count, ...props }) {
      const [expanded, setExpanded] = useState(true);
      const label = props.t(`section.${kind}`);
      return h('section', { className: 'cue-section', 'aria-label': label },
        h('button', {
          type: 'button', className: 'cue-head', 'aria-expanded': expanded,
          'data-cue-focus': `section:${kind}`,
          onClick: () => {
            props.preview?.dismiss();
            setExpanded(value => !value);
          },
        }, label, count !== undefined && h(Count, { count }), icon('arrow', 14)),
        expanded && families.map(group => h(Group, { key: group.id, group, ...props })));
    }

    // Use the session panel's own details renderer. The popup owns only the
    // hover surface and dwell time, not a second copy of DSH's details UI.
    function usePreview(groups, style, t) {
      const [card, setCard] = useState(null);
      const timer = useRef(null);
      const cancel = useCallback(() => clearTimeout(timer.current), []);
      const dismiss = useCallback(() => { cancel(); setCard(null); }, [cancel]);
      useLayoutEffect(() => {
        dismiss();
        return cancel;
      }, [groups, style, t, cancel, dismiss]);
      const show = (button, details) => {
        cancel();
        const open = () => {
          if (button.isConnected) setCard({ ...details, top: button.getBoundingClientRect().top });
        };
        if (card) open();
        else timer.current = setTimeout(open, 500);
      };
      const hide = () => {
        cancel();
        if (card) timer.current = setTimeout(dismiss, 200);
      };
      return { card, show, hide, cancel, dismiss };
    }

    function Details({ preview, panelStyle, renderFactorySlot, height }) {
      const { kind, title, context, reason, top } = preview.card;
      const state = { failed: 'error', unread: 'done', running: 'ongoing' }[kind] ?? 'warning';
      const ref = useRef(null);
      const [offset, setOffset] = useState(0);
      useLayoutEffect(() => {
        setOffset(Math.max(8, Math.min(top, height - ref.current.offsetHeight - 8)));
      }, [top, height, title, context, reason]);
      return h('div', {
        className: 'cue-details', ref, 'aria-hidden': true,
        style: { left: panelStyle.left - 252, top: offset },
        onPointerEnter: preview.cancel, onPointerLeave: preview.hide,
      }, renderFactorySlot('conversation.session.panel.details', {
        title, status: { state, label: reason }, lines: [context],
      }, { fallback: `${title} · ${reason} · ${context}` }));
    }

    function Dropdown({ view, popup, close, t, jump, viewport, renderFactorySlot }) {
      const { open, anchor, panelId, groups, current, notice } = view;
      const panel = useRef(null);
      const [style, setStyle] = useState({ visibility: 'hidden' });
      const [failedId, setFailedId] = useState(null);
      const error = failedId && groups.some(group => group.rows.some(row => row.id === failedId));
      const { width, height } = viewport;
      const preview = usePreview(groups, style, t);
      const canPreview = open && style.left >= 260;
      // Commit the hidden position before measuring the button. The next layout
      // pass reveals the positioned panel, even without CSS @starting-style.
      useLayoutEffect(() => { void panel.current.offsetWidth; }, []);
      useLayoutEffect(() => {
        if (!open || !anchor.current) return;
        setStyle(position(anchor.current.getBoundingClientRect(), width, height));
      }, [open, anchor, width, height, groups.length]);

      useLayoutEffect(() => {
        if (open) return;
        // Only wait for transitions on our own surface. With reduced motion
        // or a close before first paint there is nothing to wait for.
        return afterExit(panel.current.getAnimations(), () => popup.finish(view));
      }, [open, view, popup]);

      useLayoutEffect(() => {
        if (!open) return;
        const element = panel.current;
        const doc = element.ownerDocument;
        const outside = event => {
          if (!element.contains(event.target) && !anchor.current?.contains(event.target)) close(false);
        };
        doc.addEventListener('pointerdown', outside, true);
        doc.addEventListener('focusin', outside, true);
        return () => {
          doc.removeEventListener('pointerdown', outside, true);
          doc.removeEventListener('focusin', outside, true);
        };
      }, [anchor, close, open]);

      // Keep the focused session when it moves between sections. A user may
      // have scrolled past a surviving button; don't scroll them back.
      const focus = useRef(null);
      useLayoutEffect(() => {
        const element = panel.current;
        if (!open || style.visibility) return;
        const active = element.ownerDocument.activeElement;
        if (element.contains(active) && active !== element) return;
        const buttons = Array.from(element.querySelectorAll('[data-cue-focus]'));
        const index = recoveryIndex(buttons.map(button => button.dataset.cueFocus), focus.current);
        (buttons[index] ?? element).focus();
      }, [style, groups, open]);

      function rememberFocus(event) {
        const buttons = Array.from(panel.current.querySelectorAll('[data-cue-focus]'));
        const index = buttons.indexOf(event.target);
        if (index >= 0) focus.current = { index, key: event.target.dataset.cueFocus };
      }

      function onKeyDown(event) {
        if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
        const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
        if (!keys.includes(event.key)) return;
        const rows = Array.from(panel.current.querySelectorAll('button'));
        if (!rows.length) return;
        event.preventDefault();
        event.stopPropagation();
        const index = rows.indexOf(event.target);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
          : event.key === 'ArrowDown' ? (index + 1) % rows.length
            : index <= 0 ? rows.length - 1 : index - 1;
        rows[next].focus();
      }

      function choose(row) {
        if (!open) return;
        preview.dismiss();
        try {
          jump(row);
          close(false);
        } catch {
          setFailedId(row.id);
        }
      }

      return h('div', {
        ref: panel, id: panelId, role: 'dialog', 'aria-label': t('title'), tabIndex: -1,
        className: 'cue-panel', style, inert: !open, 'data-open': open && !style.visibility,
        onKeyDown: open ? onKeyDown : undefined, onFocus: rememberFocus,
      },
      error && h('div', { className: 'cue-note', role: 'alert' }, statusIcon('failed'), t('error')),
      h('div', { className: 'cue-list', onScroll: preview.dismiss },
        notice && groups.length > 0 && h('div', { className: 'cue-note', role: 'status' }, t(notice)),
        !groups.length && h('section', { className: 'cue-section' },
          h('div', { className: 'cue-head' }, t('title'), !notice && h(Count, { count: 0 })),
          h('div', { className: 'cue-note', role: 'status' },
            statusIcon(notice && notice !== 'loading' ? 'input' : 'idle'), t(notice || 'empty'))),
        sections(groups).map(section => h(Section, {
          key: section.kind, ...section, current, choose, t, preview: canPreview ? preview : null,
        }))),
      canPreview && preview.card && h(Details, { preview, panelStyle: style, renderFactorySlot, height }));
    }

    function CueButton({ anchor, open, setOpen, count, label, tip, panelId, Portal, viewport }) {
      const [tooltip, setTooltip] = useState(null);
      const timer = useRef(null);
      const cancel = useCallback(() => clearTimeout(timer.current), []);
      const hide = useCallback(() => { cancel(); setTooltip(null); }, [cancel]);
      useLayoutEffect(() => {
        hide();
        return cancel;
      }, [open, viewport, count, hide, cancel]);

      function show() {
        cancel();
        if (open || !anchor.current) return;
        const box = anchor.current.getBoundingClientRect();
        const half = Math.min(96, viewport.width / 4);
        const center = Math.max(half + 12, Math.min(viewport.width - half - 12, (box.left + box.right) / 2));
        setTooltip({ top: box.bottom + 8, left: center, maxWidth: half * 2 });
      }

      return h(React.Fragment, null,
        h('button', {
          type: 'button', ref: anchor, className: 'cue-trigger',
          'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': open ? panelId : undefined,
          'aria-label': label, onClick: () => setOpen(!open),
          onPointerEnter: event => {
            cancel();
            if (!open && event.pointerType !== 'touch') timer.current = setTimeout(show, 500);
          },
          onPointerDown: hide, onPointerLeave: hide, onBlur: hide,
          onFocus: event => { if (event.currentTarget.matches(':focus-visible')) show(); },
          onKeyDown: event => {
            if (event.key === 'Escape') hide();
            if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
          },
        }, computerIcon(), count > 0 && h(Count, { count: count > 99 ? '99+' : count })),
        !open && tooltip && h(Portal, null, h('span', {
          className: 'cue-tooltip', 'aria-hidden': true, style: tooltip,
        }, tip)));
    }

    function Cue({ useSessions, useSessionStatus, useWorkspaces, useCueReady, useCuePopup,
      useDocumentPortal, useDocumentViewport, sessionId, popup, t }) {
      const Portal = useDocumentPortal();
      const viewport = useDocumentViewport();
      const anchor = useRef(null);
      const panelId = useId();
      const open = useCuePopup(view => view?.anchor === anchor && view.open);
      const statuses = useSessionStatus(table => table);
      const items = useWorkspaces(state => state.items);
      const archive = useWorkspaces(state => state.archivedSessionIds);
      const defaultName = t('workspace.defaultName');
      const names = useMemo(() => workspaceIndex(items, defaultName), [items, defaultName]);
      const archived = useMemo(() => new Set(archive), [archive]);
      const select = useCallback(list => inbox(list, statuses, names, archived), [statuses, names, archived]);
      const groups = useSessions(select, sameInbox);
      const loading = useSessions(state => state.phase === 'pending');
      const workspaceNotice = useWorkspaces(state => state.state === 'error'
        ? 'workspaceError' : state.phase === 'pending' ? 'loading' : null);
      const ready = useCueReady(value => value);
      const notice = loading ? 'loading' : workspaceNotice || (!ready && 'offline');
      useLayoutEffect(() => () => popup.close(anchor), [popup, anchor]);
      useLayoutEffect(() => {
        popup.refresh(anchor, groups, notice);
      }, [popup, anchor, groups, notice]);
      function setOpen(next) {
        if (next) {
          requestNotificationPermission();
          popup.show({ anchor, panelId, current: sessionId, groups, notice });
        }
        else popup.close(anchor);
      }
      const count = attentionCount(groups);
      return h(CueButton, { anchor, open, setOpen, count, label: t('trigger', { count }), tip: t('show'), panelId, Portal, viewport });
    }

    function PopupLayer({ useSessions, useSessionStatus, useWorkspaces, useCueReady, useCuePopup,
      popup, useDocumentPortal, useDocumentViewport, jump, t, renderFactorySlot }) {
      const Portal = useDocumentPortal();
      const viewport = useDocumentViewport();
      const view = useCuePopup(value => value);
      const anchor = view?.anchor;
      const live = useAttentionWatcher({ useSessions, useSessionStatus, useWorkspaces, useCueReady, jump, t });
      const close = useCallback(restore => {
        popup.close(anchor);
        if (restore) anchor.current?.focus({ preventScroll: true });
      }, [popup, anchor]);
      const escape = useCallback(event => {
        if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }, [close]);
      return h(React.Fragment, null,
        h('span', { className: 'cue-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': true }, live),
        view && h(Portal, { onKeyDownCapture: view.open ? escape : undefined },
          h(Dropdown, { key: view.panelId, view, popup, close, jump, t, viewport, renderFactorySlot })));
    }

    return {
      inject: ['slots', 'locale', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace'],
      apply(ctx) {
        const popup = createPopup();
        ctx.effect(() => ctx.locale.register(ns, copy), `${ns}: translations`);
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot, id: ns, registrant: `${ns}/activity-toolbar`, order: -20, locale: ns,
          inject: () => ({
            hooks: { cueReady: ctx.uiSession.sessionStatus.readingReady, cuePopup: popup }, popup,
          }),
        }, Cue));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: ns, registrant: `${ns}/live-activity-popup`, locale: ns,
          inject: () => ({
            hooks: { cuePopup: popup, cueReady: ctx.uiSession.sessionStatus.readingReady },
            popup, jump: row => openConversation(ctx, row),
          }),
        }, PopupLayer));
      },
    };
  },
  meta() {
    return { stylesheets: { 'cue.css': { text: () => `
      .cue-trigger, .cue-head, .cue-row, .cue-note, .cue-parent {
        display: flex; align-items: center; box-sizing: border-box; min-width: 0;
        margin: 0; border: 0; border-radius: 8px; background: transparent;
        font: inherit; text-align: start; color: inherit;
      }
      .cue-trigger, button.cue-head, .cue-row { cursor: pointer; }
      .cue-trigger {
        display: inline-flex; flex: none; justify-content: center; vertical-align: middle;
        min-width: 28px; height: 28px; gap: 5px; padding: 0 6px; color: var(--dsw-alias-label-secondary);
      }
      .cue-trigger[aria-expanded=true] {
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1));
        color: var(--dsw-alias-label-primary);
      }
      .cue-tooltip {
        position: fixed; z-index: 1100; transform: translateX(-50%); width: max-content;
        box-sizing: border-box; padding: 3px 7px; border-radius: 8px; pointer-events: none;
        font-size: 13px; line-height: 20px; overflow-wrap: anywhere;
        background: var(--dsw-alias-tooltip-bg, var(--dsw-alias-label-primary));
        color: var(--dsw-alias-tooltip-label, var(--dsw-alias-bg-base));
      }
      .cue-trigger:focus-visible, .cue-head:focus-visible, .cue-row:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: -2px;
      }
      .cue-count {
        display: inline-flex; flex: none; align-items: center; justify-content: center; box-sizing: border-box;
        height: 16px; min-width: 16px; padding: 0 5px; border-radius: 999px;
        font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; line-height: 16px;
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1));
        color: var(--dsw-alias-label-secondary);
      }
      /* Only the toolbar notification should stand out. Mix the native blue
         toward the primary ink so the small digits keep contrast in both themes. */
      .cue-trigger > .cue-count {
        background: var(--dsw-alias-label-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary)) 90%, var(--dsw-alias-label-primary));
        color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base));
        font-weight: 700;
      }
      .cue-panel, .cue-details {
        position: fixed; z-index: 1100; box-sizing: border-box; border: 0; border-radius: 16px;
        font: inherit; font-size: 13px; line-height: 20px; font-weight: 400; text-align: start;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        box-shadow: 0 0 0 .5px var(--dsw-alias-border-l4, var(--dsw-alias-border-l2)),
          0 3px 8px color-mix(in srgb, var(--dsw-alias-bg-mask-2, var(--dsw-alias-border-l2)) 30%, transparent),
          0 0 20px color-mix(in srgb, var(--dsw-alias-bg-mask-2, var(--dsw-alias-border-l2)) 36%, transparent);
        pointer-events: auto;
      }
      .cue-panel { display: flex; flex-direction: column; outline: none; }
      .cue-list {
        box-sizing: border-box; min-height: 0; overflow-x: hidden; overflow-y: auto;
        overscroll-behavior: contain; scrollbar-gutter: stable; border-radius: inherit;
        --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, var(--dsw-alias-border-l2));
        --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, var(--dsw-alias-label-secondary));
        --dsh-scrollbar-track-margin: 12px;
        border-right: 2px solid transparent; padding: 6px 1px 6px 8px;
      }
      @supports not selector(::-webkit-scrollbar) {
        .cue-list { scrollbar-width: thin; padding-right: 6px; scrollbar-gutter: auto; }
      }
      .cue-section { padding: 4px 0 6px; }
      .cue-section + .cue-section {
        margin-top: 2px; padding-top: 8px; border-top: .5px solid var(--dsw-alias-border-l2);
      }
      .cue-head {
        width: 100%; min-height: 24px; gap: 6px; padding: 0 6px; color: var(--dsw-alias-label-secondary);
        font-size: 12px; line-height: 18px; font-weight: 500;
      }
      .cue-head svg, .cue-meta, .cue-arrow {
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      }
      .cue-head[aria-expanded=true] svg { transform: rotate(90deg); }
      .cue-row, .cue-parent, .cue-note { width: 100%; min-height: 28px; gap: 8px; padding: 4px 6px; }
      .cue-sr-only {
        position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; border: 0;
        overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap;
      }
      .cue-status, .cue-arrow, .cue-parent > svg {
        display: grid; place-items: center; flex: none; width: 16px; height: 20px;
      }
      .cue-status { color: var(--dsw-alias-state-warn-primary); }
      .cue-status[data-kind=failed] { color: var(--dsw-alias-state-error-primary); }
      .cue-status[data-kind=unread] { color: var(--dsw-alias-state-success-primary); }
      .cue-status[data-kind=idle] { color: var(--dsw-alias-label-secondary); }
      .cue-status[data-kind=running] { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
      .cue-clip { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .cue-name, .cue-parent > span:first-of-type { flex: 1; }
      .cue-meta {
        flex: none; max-width: 34%; font-size: 12px; line-height: 20px;
        color: color-mix(in srgb, var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)) 82%, var(--dsw-alias-label-primary));
      }
      .cue-parent { color: var(--dsw-alias-label-secondary); }
      .cue-parent ~ .cue-row { padding-inline-start: 22px; }
      .cue-note[role=alert] { padding: 10px 14px 0; }
      .cue-details {
        width: 244px; max-height: calc(100vh - 16px); padding: 12px 16px;
        overflow-wrap: anywhere; overflow-y: auto; overscroll-behavior: contain;
      }
      @media (hover: hover) {
        .cue-head[aria-expanded=true]:not(:hover):not(:focus-visible) svg { opacity: 0; }
        .cue-trigger:hover, .cue-row:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1));
        }
        .cue-trigger[aria-expanded=true]:hover {
          background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-border-l2));
        }
      }
      .cue-trigger:active, .cue-row:active {
        background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-border-l2));
      }
      @media (pointer: coarse) {
        .cue-trigger { min-width: 34px; height: 34px; }
        .cue-row, button.cue-head { min-height: 40px; }
        .cue-clip { white-space: normal; overflow-wrap: anywhere; }
      }
      .cue-panel[data-open=false] {
        opacity: 0; transform: translateY(-12px); pointer-events: none;
      }
      @media (prefers-reduced-motion: no-preference) {
        .cue-panel {
          transition: opacity 160ms cubic-bezier(.4, 0, .2, 1), transform 160ms cubic-bezier(.4, 0, .2, 1);
        }
        .cue-spinner { animation: cue-spin 1.5s linear infinite; }
      }
      @keyframes cue-spin { to { transform: rotate(360deg); } }
    ` } } };
  },
});
