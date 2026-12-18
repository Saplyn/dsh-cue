// This is a classic DSH client bundle. Keep the model and UI in one download;
// the package-local module also lets Node exercise the model without a browser.
window.__ModuleLoader__.load({
  id: 'dsh-knock',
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
        return { kind, priority: 0 };
      }
      const question = unanswered(values);
      if (question) return { kind: 'question', priority: 0, reveal: question.callId };

      // DSH acknowledges the loaded conversation in a visible, focused window.
      // Never clear an item just because the user opened Knock or clicked a row.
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
              && row.kind === other.kind && row.reveal === other.reveal;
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

    function position(rect, width, height) {
      const margin = 14;
      const size = Math.max(0, Math.min(324, width - 2 * margin));
      // Use the right gutter when the bell is near the window edge. Otherwise
      // align to the bell (e.g. when a wide file pane is open on its right).
      const right = width - rect.right < size / 2 ? margin : width - rect.right;
      const top = Math.max(margin, rect.bottom + 6);
      return {
        top, width: size, left: Math.max(margin, width - right - size),
        maxHeight: Math.max(0, Math.min(464, height - top - margin)),
      };
    }

    // The bell is session-scoped. The popup lives in the shell so switching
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
    };
  },
});

window.__ModuleLoader__.load({
  id: 'dsh-knock',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } = React;
    const {
      inbox, sameInbox, workspaceIndex, openConversation, attentionCount, sections, recoveryIndex, position, createPopup, afterExit,
    } = require('./client.inbox.js');
    const slot = 'conversation.session.header.utilities';
    const ns = 'dsh-knock';
    const copy = {
      en: {
        title: 'Agent inbox', bell: 'Agent inbox ({count})', show: 'Show agent inbox', empty: 'You’re all caught up',
        'section.approval': 'Approvals', 'section.question': 'Questions', 'section.plan-review': 'Plan reviews',
        'section.input': 'Needs input', 'section.failed': 'Failed', 'section.unread': 'Unread results', 'section.running': 'Running',
        approval: 'Approval', question: 'Question', 'plan-review': 'Plan review',
        input: 'Needs input', failed: 'Failed', unread: 'Unread result', running: 'Running',
        ungrouped: 'Ungrouped', main: 'Main session',
        loading: 'Loading sessions…', offline: 'Some session statuses may be out of date.',
        workspaceError: 'Workspace information may be out of date.',
        error: 'Could not open this conversation. Try again.',
      },
      zh: {
        title: '会话提醒', bell: '会话提醒（{count}）', show: '显示会话提醒', empty: '暂无待处理事项',
        'section.approval': '待审批', 'section.question': '待回答', 'section.plan-review': '待审核计划',
        'section.input': '待处理', 'section.failed': '执行失败', 'section.unread': '未读结果', 'section.running': '正在运行',
        approval: '待审批', question: '待回答', 'plan-review': '待审核计划',
        input: '待处理', failed: '执行失败', unread: '未读结果', running: '正在运行',
        ungrouped: '未分组', main: '主会话',
        loading: '正在加载会话…', offline: '部分会话状态可能不是最新状态。',
        workspaceError: '工作区信息可能不是最新状态。',
        error: '无法打开此会话，请重试。',
      },
    };

    const glyphs = {
      bell: 'M18 9a6 6 0 0 0-12 0c0 5-2.5 5.8-2.5 8 0 .6.5 1 1 1h15c.5 0 1-.4 1-1 0-2.2-2.5-3-2.5-8ZM10 21a3 3 0 0 0 4 0M12 2v1',
      arrow: 'm9 5.5 6.5 6.5L9 18.5',
      folder: 'M2.5 5.5a1 1 0 0 1 1-1H9l2.5 3h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1zM3 10h18',
    };
    function icon(name, size = 16) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, h('path', { d: glyphs[name] }));
    }

    function statusIcon(kind) {
      if (kind === 'running') {
        return h('span', { className: 'knock-status', 'data-kind': kind, 'aria-hidden': true },
          h('svg', {
            className: 'knock-spinner', width: 14, height: 14, viewBox: '0 0 16 16',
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
      return h('span', { className: 'knock-status', 'data-kind': kind, 'aria-hidden': true },
        h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none' },
          mark ? h('g', { stroke: 'currentColor', strokeWidth: 4 / 3, strokeLinecap: 'round', strokeLinejoin: 'round' },
            h('circle', { cx: 8, cy: 8, r: 19 / 3 }), h('path', { d: mark }))
            : h('path', {
              fill: 'currentColor', fillRule: 'evenodd',
              d: 'M8 1a7 7 0 1 1 0 14A7 7 0 1 1 8 1ZM7.25 4.8a.75.75 0 1 1 1.5 0v3.6a.75.75 0 1 1-1.5 0ZM8 10.3a.9.9 0 1 0 0 1.8.9.9 0 1 0 0-1.8Z',
            })));
    }

    function Count({ count }) {
      return h('span', { className: 'knock-count' }, count);
    }

    function Group({ group, current, t, choose, preview }) {
      const grouped = group.rows.some(row => row.id !== group.id);
      const workspace = group.workspace || t('ungrouped');
      const heading = `${group.title} · ${workspace}`;
      return h('div', { role: grouped ? 'group' : undefined, 'aria-label': grouped ? heading : undefined },
        grouped && h('div', { className: 'knock-parent', title: heading },
          icon('folder'),
          h('span', { className: 'knock-clip', dir: 'auto' }, group.title),
          h('span', { className: 'knock-clip knock-meta', dir: 'auto' }, workspace)),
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
            type: 'button', key: row.id, className: 'knock-row',
            'data-knock-focus': `session:${row.id}`,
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
          h('span', { className: 'knock-clip knock-name', dir: 'auto' }, title),
          h('span', { className: 'knock-clip knock-meta', dir: 'auto' }, alsoRunning ? `${t('running')} · ${meta}` : meta),
          h('span', { className: 'knock-arrow' }, icon('arrow', 14)));
        }));
    }

    function Section({ kind, families, count, ...props }) {
      const [expanded, setExpanded] = useState(true);
      const label = props.t(`section.${kind}`);
      return h('section', { className: 'knock-section', 'aria-label': label },
        h('button', {
          type: 'button', className: 'knock-head', 'aria-expanded': expanded,
          'data-knock-focus': `section:${kind}`,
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
        className: 'knock-details', ref, 'aria-hidden': true,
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
      // Commit the hidden position before measuring the bell. The next layout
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
        const buttons = Array.from(element.querySelectorAll('[data-knock-focus]'));
        const index = recoveryIndex(buttons.map(button => button.dataset.knockFocus), focus.current);
        (buttons[index] ?? element).focus();
      }, [style, groups, open]);

      function rememberFocus(event) {
        const buttons = Array.from(panel.current.querySelectorAll('[data-knock-focus]'));
        const index = buttons.indexOf(event.target);
        if (index >= 0) focus.current = { index, key: event.target.dataset.knockFocus };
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
        className: 'knock-panel', style, inert: !open, 'data-open': open && !style.visibility,
        onKeyDown: open ? onKeyDown : undefined, onFocus: rememberFocus,
      },
      error && h('div', { className: 'knock-note', role: 'alert' }, statusIcon('failed'), t('error')),
      h('div', { className: 'knock-list', onScroll: preview.dismiss },
        notice && groups.length > 0 && h('div', { className: 'knock-note', role: 'status' }, t(notice)),
        !groups.length && h('section', { className: 'knock-section' },
          h('div', { className: 'knock-head' }, t('title'), !notice && h(Count, { count: 0 })),
          h('div', { className: 'knock-note', role: 'status' },
            statusIcon(notice && notice !== 'loading' ? 'input' : 'idle'), t(notice || 'empty'))),
        sections(groups).map(section => h(Section, {
          key: section.kind, ...section, current, choose, t, preview: canPreview ? preview : null,
        }))),
      canPreview && preview.card && h(Details, { preview, panelStyle: style, renderFactorySlot, height }));
    }

    function Bell({ anchor, open, setOpen, count, label, tip, panelId, Portal, viewport }) {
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
          type: 'button', ref: anchor, className: 'knock-trigger',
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
        }, icon('bell', 16), count > 0 && h(Count, { count: count > 99 ? '99+' : count })),
        !open && tooltip && h(Portal, null, h('span', {
          className: 'knock-tooltip', 'aria-hidden': true, style: tooltip,
        }, tip)));
    }

    function Knock({ useSessions, useSessionStatus, useWorkspaces, useKnockReady, useKnockPopup,
      useDocumentPortal, useDocumentViewport, sessionId, popup, t }) {
      const Portal = useDocumentPortal();
      const viewport = useDocumentViewport();
      const anchor = useRef(null);
      const panelId = useId();
      const open = useKnockPopup(view => view?.anchor === anchor && view.open);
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
      const ready = useKnockReady(value => value);
      const notice = loading ? 'loading' : workspaceNotice || (!ready && 'offline');
      useLayoutEffect(() => () => popup.close(anchor), [popup, anchor]);
      useLayoutEffect(() => {
        popup.refresh(anchor, groups, notice);
      }, [popup, anchor, groups, notice]);
      function setOpen(next) {
        if (next) popup.show({ anchor, panelId, current: sessionId, groups, notice });
        else popup.close(anchor);
      }
      const count = attentionCount(groups);
      return h(Bell, { anchor, open, setOpen, count, label: t('bell', { count }), tip: t('show'), panelId, Portal, viewport });
    }

    function PopupLayer({ useKnockPopup, popup, useDocumentPortal, useDocumentViewport, jump, t, renderFactorySlot }) {
      const Portal = useDocumentPortal();
      const viewport = useDocumentViewport();
      const view = useKnockPopup(value => value);
      const anchor = view?.anchor;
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
      if (!view) return null;
      return h(Portal, { onKeyDownCapture: view.open ? escape : undefined },
        h(Dropdown, { key: view.panelId, view, popup, close, jump, t, viewport, renderFactorySlot }));
    }

    return {
      inject: ['slots', 'locale', 'uiSession', 'uiSession.sessionStatus', 'uiWorkspace'],
      apply(ctx) {
        const popup = createPopup();
        ctx.effect(() => ctx.locale.register(ns, copy), 'dsh-knock: translations');
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot, id: ns, registrant: 'dsh-knock/bell', order: -20, locale: ns,
          inject: () => ({
            hooks: { knockReady: ctx.uiSession.sessionStatus.readingReady, knockPopup: popup }, popup,
          }),
        }, Knock));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: ns, registrant: 'dsh-knock/live-activity-popup', locale: ns,
          inject: () => ({ hooks: { knockPopup: popup }, popup, jump: row => openConversation(ctx, row) }),
        }, PopupLayer));
      },
    };
  },
  meta() {
    return { stylesheets: { 'knock.css': { text: () => `
      .knock-trigger, .knock-head, .knock-row, .knock-note, .knock-parent {
        display: flex; align-items: center; box-sizing: border-box; min-width: 0;
        margin: 0; border: 0; border-radius: 8px; background: transparent;
        font: inherit; text-align: start; color: inherit;
      }
      .knock-trigger, button.knock-head, .knock-row { cursor: pointer; }
      .knock-trigger {
        display: inline-flex; flex: none; justify-content: center; vertical-align: middle;
        min-width: 28px; height: 28px; gap: 5px; padding: 0 6px; color: var(--dsw-alias-label-secondary);
      }
      .knock-trigger[aria-expanded=true] {
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1));
        color: var(--dsw-alias-label-primary);
      }
      .knock-tooltip {
        position: fixed; z-index: 1100; transform: translateX(-50%); width: max-content;
        box-sizing: border-box; padding: 3px 7px; border-radius: 8px; pointer-events: none;
        font-size: 13px; line-height: 20px; overflow-wrap: anywhere;
        background: var(--dsw-alias-tooltip-bg, var(--dsw-alias-label-primary));
        color: var(--dsw-alias-tooltip-label, var(--dsw-alias-bg-base));
      }
      .knock-trigger:focus-visible, .knock-head:focus-visible, .knock-row:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: -2px;
      }
      .knock-count {
        display: inline-flex; flex: none; align-items: center; justify-content: center; box-sizing: border-box;
        height: 16px; min-width: 16px; padding: 0 5px; border-radius: 999px;
        font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; line-height: 16px;
        background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1));
        color: var(--dsw-alias-label-secondary);
      }
      .knock-panel, .knock-details {
        position: fixed; z-index: 1100; box-sizing: border-box; border: 0; border-radius: 16px;
        font: inherit; font-size: 13px; line-height: 20px; font-weight: 400; text-align: start;
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        box-shadow: 0 0 0 .5px var(--dsw-alias-border-l4, var(--dsw-alias-border-l2)),
          0 3px 8px color-mix(in srgb, var(--dsw-alias-bg-mask-2, var(--dsw-alias-border-l2)) 30%, transparent),
          0 0 20px color-mix(in srgb, var(--dsw-alias-bg-mask-2, var(--dsw-alias-border-l2)) 36%, transparent);
        pointer-events: auto;
      }
      .knock-panel { display: flex; flex-direction: column; outline: none; }
      .knock-list {
        box-sizing: border-box; min-height: 0; overflow-x: hidden; overflow-y: auto;
        overscroll-behavior: contain; scrollbar-gutter: stable; border-radius: inherit;
        --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2, var(--dsw-alias-border-l2));
        --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2, var(--dsw-alias-label-secondary));
        --dsh-scrollbar-track-margin: 12px;
        border-right: 2px solid transparent; padding: 6px 1px 6px 8px;
      }
      @supports not selector(::-webkit-scrollbar) {
        .knock-list { scrollbar-width: thin; padding-right: 6px; scrollbar-gutter: auto; }
      }
      .knock-section { padding: 4px 0 6px; }
      .knock-section + .knock-section {
        margin-top: 2px; padding-top: 8px; border-top: .5px solid var(--dsw-alias-border-l2);
      }
      .knock-head {
        width: 100%; min-height: 24px; gap: 6px; padding: 0 6px; color: var(--dsw-alias-label-secondary);
        font-size: 12px; line-height: 18px; font-weight: 500;
      }
      .knock-head svg, .knock-meta, .knock-arrow {
        color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
      }
      .knock-head[aria-expanded=true] svg { transform: rotate(90deg); }
      .knock-row, .knock-parent, .knock-note { width: 100%; min-height: 28px; gap: 8px; padding: 4px 6px; }
      .knock-status, .knock-arrow, .knock-parent > svg {
        display: grid; place-items: center; flex: none; width: 16px; height: 20px;
      }
      .knock-status { color: var(--dsw-alias-state-warn-primary); }
      .knock-status[data-kind=failed] { color: var(--dsw-alias-state-error-primary); }
      .knock-status[data-kind=unread] { color: var(--dsw-alias-state-success-primary); }
      .knock-status[data-kind=idle] { color: var(--dsw-alias-label-secondary); }
      .knock-status[data-kind=running] { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
      .knock-clip { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .knock-name, .knock-parent > span:first-of-type { flex: 1; }
      .knock-meta {
        flex: none; max-width: 34%; font-size: 12px; line-height: 20px;
        color: color-mix(in srgb, var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)) 82%, var(--dsw-alias-label-primary));
      }
      .knock-parent { color: var(--dsw-alias-label-secondary); }
      .knock-parent ~ .knock-row { padding-inline-start: 22px; }
      .knock-note[role=alert] { padding: 10px 14px 0; }
      .knock-details {
        width: 244px; max-height: calc(100vh - 16px); padding: 12px 16px;
        overflow-wrap: anywhere; overflow-y: auto; overscroll-behavior: contain;
      }
      @media (hover: hover) {
        .knock-head[aria-expanded=true]:not(:hover):not(:focus-visible) svg { opacity: 0; }
        .knock-trigger:hover, .knock-row:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l1));
        }
        .knock-trigger[aria-expanded=true]:hover {
          background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-border-l2));
        }
      }
      .knock-trigger:active, .knock-row:active {
        background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-border-l2));
      }
      @media (pointer: coarse) {
        .knock-trigger { min-width: 34px; height: 34px; }
        .knock-row, button.knock-head { min-height: 40px; }
        .knock-clip { white-space: normal; overflow-wrap: anywhere; }
      }
      .knock-panel[data-open=false] {
        opacity: 0; transform: translateY(-12px); pointer-events: none;
      }
      @media (prefers-reduced-motion: no-preference) {
        .knock-panel {
          transition: opacity 160ms cubic-bezier(.4, 0, .2, 1), transform 160ms cubic-bezier(.4, 0, .2, 1);
        }
        .knock-spinner { animation: knock-spin 1.5s linear infinite; }
      }
      @keyframes knock-spin { to { transform: rotate(360deg); } }
    ` } } };
  },
});
