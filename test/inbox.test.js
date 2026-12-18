import test from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../package.json' with { type: 'json' };

// Collect the actual bundle's classic-script registrations. These tests only
// materialize the pure data module, not React or the browser UI.
const modules = new Map();
globalThis.window = { __ModuleLoader__: { load(record) {
  assert.equal(record.id, pkg.name);
  assert(!modules.has(record.chunk));
  modules.set(record.chunk, record);
} } };
try {
  await import('../client.js');
} finally {
  delete globalThis.window;
}
const {
  inbox, workspaceIndex, openConversation, position, sameInbox, attentionCount, sections, recoveryIndex, createPopup, afterExit,
  attentionEntries, attentionKeySet, newAttention, mainSessionId, shouldNotifyAttention, titlePrefix, applyAttentionTitle,
} = modules.get('client.inbox.js').factory();
const row = (id, extra = {}) => ({ id, displayTitle: id, updatedAt: 0, blank: false, ...extra });
const child = (id, parentId) => row(id, { parentId, origin: 'subagent' });
const unread = { completionUnread: true };
const failed = { ...unread, completionFailed: true };
const request = kind => ({ pendingInteraction: { kind } });
const workspaces = workspaceIndex([
  { title: 'Product', sessionIds: ['one', 'fork'] },
  { title: 'Labs', sessionIds: ['two'] },
]);

function select(rows, statuses, projections = {}, excluded = []) {
  return inbox({
    ids: rows.filter(r => r.origin !== 'subagent').map(r => r.id),
    byId: Object.fromEntries(rows.map(r => [r.id, r])),
    projectionsBySession: Object.fromEntries(Object.entries(projections).map(([id, values]) => [id, { values }])),
  }, new Map(Object.entries(statuses)), workspaces, new Set(excluded));
}

test('the bundle owns one UI entry and its scoped, theme-based styles', () => {
  const entry = modules.get(undefined);
  assert.equal(typeof entry.factory, 'function');
  const css = entry.meta().stylesheets['cue.css'].text();
  assert.match(css, /\.cue-trigger/);
  assert.match(css, /\.cue-panel/);
  assert.doesNotMatch(css, /#[a-f0-9]{3,8}\b|\b(?:rgb|hsl)a?\(|var\(--(?!dsw-alias-)/i);
});

test('attention notifications ignore baselines and running work, and identify new requests/results', () => {
  const rows = [row('one'), child('helper', 'one')];
  const running = { running: true };
  const question = key => ({ pendingInteraction: { kind: 'question', key } });
  const initial = select(rows, { one: running, helper: running });
  assert.deepEqual(attentionEntries(initial), []);
  assert.deepEqual(newAttention(null, attentionEntries(initial)), []);

  const asked = select(rows, { one: running, helper: question('q1') });
  const entries = attentionEntries(asked);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].row.id, 'helper');
  assert.equal(entries[0].key, 'helper:question:q1');
  const known = attentionKeySet(entries);
  assert.deepEqual(newAttention(known, entries), []);

  const mixed = select(rows, { one: running, helper: question('q1') });
  const same = attentionEntries(mixed);
  assert.deepEqual(newAttention(known, same), []);
  const parentResult = select(rows, { one: { ...unread, ...running }, helper: question('q1') });
  const next = attentionEntries(parentResult);
  assert.deepEqual(newAttention(known, next).map(entry => entry.row.id), ['one']);
  assert.equal(next.find(entry => entry.row.id === 'one').key, 'one:unread:');

  const timed = select(rows, {}, { one: { userQuestions: { active: [{ callId: 'q2' }] } } });
  assert.equal(attentionEntries(timed)[0].key, 'one:question:q2');
  const card = select(rows, { one: { pendingInteraction: { kind: 'question', callId: 'q2', key: 'question:one:q2' } } });
  assert.equal(attentionEntries(card)[0].key, attentionEntries(timed)[0].key);
  const cleared = select(rows, { one: running, helper: running });
  const knownAfterClear = attentionKeySet(attentionEntries(cleared));
  const again = select(rows, { one: running, helper: question('q3') });
  assert.deepEqual(newAttention(knownAfterClear, attentionEntries(again)).map(entry => entry.key), ['helper:question:q3']);
});

test('notifications only fire when the target is not the focused visible session', () => {
  assert.equal(shouldNotifyAttention({ hidden: true, focused: false, currentId: 'one', rowId: 'one' }), true);
  assert.equal(shouldNotifyAttention({ hidden: false, focused: false, currentId: 'one', rowId: 'one' }), true);
  assert.equal(shouldNotifyAttention({ hidden: false, focused: true, currentId: 'one', rowId: 'one' }), false);
  assert.equal(shouldNotifyAttention({ hidden: false, focused: true, currentId: 'one', rowId: 'two' }), true);
  assert.equal(shouldNotifyAttention({ hidden: false, focused: true, currentId: undefined, rowId: 'one' }), true);
  assert.equal(mainSessionId({ byId: {
    one: row('one'), two: row('two', { retainedBy: { mainView: 1 } }),
  } }), 'two');
});

test('tab titles prefix the attention count without damaging the host or user title', () => {
  assert.equal(titlePrefix(0), '');
  assert.equal(titlePrefix(2), '(2) ');
  assert.equal(applyAttentionTitle('Session — DSH', '', 2), '(2) Session — DSH');
  assert.equal(applyAttentionTitle('(2) Session — DSH', '(2) ', 0), 'Session — DSH');
  assert.equal(applyAttentionTitle('(2) (3) Budget', '(2) ', 0), '(3) Budget');
  assert.equal(applyAttentionTitle('(2) Old — DSH', '(2) ', 3), '(3) Old — DSH');
  assert.equal(applyAttentionTitle('New — DSH', '(2) ', 3), '(3) New — DSH');
});

test('sameInbox notices a new request identity in the same session', () => {
  const first = select([row('a')], { a: { pendingInteraction: { kind: 'question', key: 'q1' } } });
  const second = select([row('a')], { a: { pendingInteraction: { kind: 'question', key: 'q2' } } });
  assert(!sameInbox(first, second));
});

test('the hidden panel sits above its resting position, with motion only when permitted', () => {
  const css = modules.get(undefined).meta().stylesheets['cue.css'].text();
  const hidden = css.match(/\.cue-panel\[data-open=false\]\s*\{([^}]+)\}/)[1];
  assert.match(hidden, /opacity:\s*0;/);
  assert.match(hidden, /translateY\(-12px\)/);
  assert.match(hidden, /pointer-events:\s*none/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.cue-panel\s*\{\s*transition: opacity 160ms [^;]*transform 160ms/);
  assert.doesNotMatch(css, /cue-panel-enter/);
});

test('exit waits for both properties, handles cancellation and ignores unrelated animations', async () => {
  const opacity = Promise.withResolvers();
  const transform = Promise.withResolvers();
  const events = [];
  const effects = [
    { transitionProperty: 'opacity', finished: opacity.promise },
    { transitionProperty: 'transform', finished: transform.promise },
    { transitionProperty: 'color', finished: new Promise(() => {}) },
  ];
  const dispose = afterExit(effects, () => events.push('disposed'));
  afterExit(effects, () => events.push('finished'));
  dispose();
  opacity.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, []);
  transform.reject(new Error('transition cancelled'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['finished']);
  afterExit([], () => events.push('immediate'));
  assert.deepEqual(events, ['finished', 'immediate']);
});

test('closing keeps the last visible rows during navigation, then releases them and unsubscribes', () => {
  const popup = createPopup();
  const anchor = {};
  const changes = [];
  const dispose = popup.subscribe(() => changes.push(popup.getSnapshot()?.open ?? null));
  assert.equal(popup.getSnapshot(), null);
  popup.show({ anchor, groups: [], notice: 'loading' });
  const groups = select([row('one')], { one: unread });
  popup.refresh(anchor, groups, null);
  popup.close(anchor);
  const leaving = popup.getSnapshot();
  assert.equal(leaving.open, false);
  // The selected chat becoming read and the old header unmounting must not
  // replace the content or start another exit while this one is in flight.
  popup.refresh(anchor, [], null);
  popup.close(anchor);
  assert.equal(popup.getSnapshot(), leaving);
  assert.equal(leaving.groups, groups);
  popup.finish(leaving);
  assert.equal(popup.getSnapshot(), null);
  dispose();
  popup.show({ anchor, groups });
  assert.deepEqual(changes, [true, true, false, null]);
});

test('an old exit cannot remove a reopened popup, a later exit, or another session’s popup', () => {
  const popup = createPopup();
  const first = { anchor: {}, panelId: 'one', groups: [] };
  const second = { anchor: {}, panelId: 'two', groups: [] };
  popup.show(first);
  popup.close(first.anchor);
  const oldExit = popup.getSnapshot();
  popup.show(first);
  popup.finish(oldExit);
  assert.equal(popup.getSnapshot().open, true);
  popup.close(first.anchor);
  const newExit = popup.getSnapshot();
  popup.finish(oldExit);
  assert.equal(popup.getSnapshot(), newExit);
  popup.show(second);
  popup.close(first.anchor);
  popup.finish(newExit);
  assert.equal(popup.getSnapshot().panelId, 'two');
  assert.equal(popup.getSnapshot().open, true);
  popup.close(second.anchor);
  popup.finish(popup.getSnapshot());
  assert.equal(popup.getSnapshot(), null);
});

test('idle, seen, blank, and missing sessions do not add noise', () => {
  assert.deepEqual(select([row('a'), row('b'), row('c', { blank: true })], {
    a: { running: false }, b: { completionUnread: false }, c: unread, gone: failed,
  }), []);
});

test('lists running sessions and nested helpers across workspaces with no count', () => {
  const rows = [
    row('one', { running: true }), child('helper', 'one'), child('nested', 'helper'),
    row('two', { running: true }), row('fork', { parentId: 'one', running: true }),
    row('stopped', { running: true }), child('external', 'one'), row('archived'), child('hidden', 'archived'),
  ];
  const running = { running: true };
  const groups = select(rows, {
    helper: running, nested: running, two: { running: undefined },
    stopped: { running: false }, external: running, archived: running, hidden: running, unknown: running,
  }, { one: { subagentCatalog: [{ id: 'external', mode: 'external' }] } }, ['archived']);
  const blocks = sections(groups);
  assert.deepEqual(blocks.map(({ kind, count }) => [kind, count]), [['running', undefined]]);
  assert.equal(attentionCount(groups), 0);
  const byFamily = Object.fromEntries(groups.map(g => [g.id, g]));
  assert.equal(byFamily.one.workspace, 'Product');
  assert.equal(byFamily.two.workspace, 'Labs');
  assert.deepEqual(byFamily.one.rows.map(r => r.id), ['helper', 'nested', 'one']);
  assert.deepEqual(Object.keys(byFamily).sort(), ['fork', 'one', 'two']);
  const jumped = [];
  openConversation({ uiWorkspace: { openSession: id => jumped.push(id) } }, byFamily.one.rows[1]);
  assert.deepEqual(jumped, ['nested']);
});

test('running does not hide attention, double-count a family, or leave a stale row after stopping', () => {
  const rows = [row('one'), child('helper', 'one'), row('two')];
  const running = { running: true };
  const mixed = select(rows, {
    one: { ...unread, ...running }, helper: { ...request('question'), ...running }, two: running,
  });
  assert.deepEqual(sections(mixed).map(({ kind, count }) => [kind, count]), [['question', 1], ['running', undefined]]);
  assert.equal(attentionCount(mixed), 1);
  assert.deepEqual(mixed[0].rows.map(({ id, kind, running }) => [id, kind, running]), [
    ['helper', 'question', true], ['one', 'unread', true],
  ]);

  const helperStops = select(rows, { one: { ...unread, ...running }, helper: request('question'), two: running });
  assert.equal(attentionCount(helperStops), 1);
  assert(!sameInbox(mixed, helperStops));
  const seen = select(rows, { one: running, helper: running, two: running });
  assert.equal(attentionCount(seen), 0);
  assert.deepEqual(sections(seen).map(s => s.kind), ['running']);
  assert.deepEqual(select(rows, {}), []);
});

test('running siblings with the same label remain distinguishable without changing their targets', () => {
  const rows = [row('one'), child('left', 'one'), child('right', 'one'), child('older', 'one'), child('other', 'one')];
  const entries = [
    { id: 'left', name: 'first', label: 'Check logs' },
    { id: 'right', name: 'second', label: 'Check logs' },
    { id: 'older', label: 'Check logs' },
    { id: 'other', name: 'third', label: 'Check config' },
  ];
  const statuses = Object.fromEntries(entries.map(({ id }) => [id, { running: true }]));
  const [group] = select(rows, statuses, { one: { subagentCatalog: entries } });
  assert.deepEqual(group.rows.map(r => [r.id, r.title]), [
    ['left', 'first · Check logs'], ['older', 'older · Check logs'],
    ['other', 'Check config'], ['right', 'second · Check logs'],
  ]);
});

test('focus returns to the same agent when it moves from running to unread', () => {
  const buttons = groups => sections(groups).flatMap(({ kind, families }) => [
    `section:${kind}`, ...families.flatMap(group => group.rows.map(({ id }) => `session:${id}`)),
  ]);
  const rows = [row('a'), row('b'), row('c')];
  const running = { running: true };
  const before = buttons(select(rows, { a: running, b: running, c: running }));
  const previous = { index: before.indexOf('session:c'), key: 'session:c' };
  const after = buttons(select(rows, { a: running, b: running, c: unread }));
  assert.equal(after[previous.index], 'session:a');
  assert.equal(after[recoveryIndex(after, previous)], 'session:c');
  const removed = buttons(select(rows, { a: running, b: running }));
  assert.equal(removed[recoveryIndex(removed, previous)], 'session:b');
  assert.equal(recoveryIndex(before, null), 1);
  assert.equal(recoveryIndex([], previous), -1);
});

test('localizes the default workspace and disambiguates only duplicate names', () => {
  const names = workspaceIndex([
    { title: 'app', sessionIds: ['a'], path: '/projects/one/src/app' },
    { title: 'app', sessionIds: ['b'], path: '/projects/two/src/app' },
    { title: 'Site', sessionIds: ['c'], path: 'D:\\dev\\blog' },
    { title: 'Site', sessionIds: ['d'], path: 'E:\\dev\\store' },
    { title: 'default-workspace', sessionIds: ['e'], path: '/some/default-workspace' },
  ], '默认工作区');
  assert.deepEqual([...names.values()], ['one/src/app', 'two/src/app', 'Site (blog)', 'Site (store)', '默认工作区']);
});

test('orders requests before failures before unread results across workspaces', () => {
  const groups = select([
    row('one', { updatedAt: 90 }), row('two', { updatedAt: 15 }),
    row('three', { updatedAt: 45 }), row('four', { updatedAt: 2 }), row('five'),
  ], {
    one: unread, two: { ...request('question'), running: true }, three: failed,
    four: request('plan-review'), five: request('approval'),
  });
  assert.deepEqual(groups.map(g => [g.id, g.workspace, g.rows[0].kind]), [
    ['two', 'Labs', 'question'], ['four', undefined, 'plan-review'], ['five', undefined, 'approval'],
    ['three', undefined, 'failed'], ['one', 'Product', 'unread'],
  ]);
});

test('viewing a result clears it, but not a question; resolution reveals any remaining unread state', () => {
  const rows = [row('one', { retainedBy: { mainView: 1 } })];
  const visible = state => select(rows, { one: state }).flatMap(g => g.rows.map(r => r.kind));
  assert.deepEqual(visible({ ...unread, ...request('question') }), ['question']);
  assert.deepEqual(visible({ completionUnread: false, ...request('question') }), ['question']);
  assert.deepEqual(visible({ ...failed, ...request('approval') }), ['approval']);
  assert.deepEqual(visible(failed), ['failed']);
  assert.deepEqual(visible(unread), ['unread']);
  assert.deepEqual(visible({ completionUnread: false }), []);
  assert.deepEqual(visible({ pendingInteraction: { kind: 'question', review: [] } }), []);
  assert.deepEqual(visible(request('custom')), ['input']);
});

test('groups nested questions, side chats and failures; ignores successful helpers and preserves ordinary forks', () => {
  const groups = select([
    row('one', { title: ' Project design ' }), child('helper', 'one'), child('nested', 'helper'),
    child('other', 'one'), row('side', { origin: 'side', parentId: 'one' }), row('fork', { parentId: 'one' }),
  ], {
    one: unread, helper: unread, nested: request('approval'), other: failed, side: unread, fork: unread,
  }, { helper: { subagentCatalog: [{ id: 'nested', mode: 'continuable', label: 'Review changes' }] } });
  assert.equal(groups.length, 2);
  assert.equal(groups[0].title, 'Project design');
  assert.equal(groups[0].workspace, 'Product');
  assert.deepEqual(groups[0].rows.map(r => r.id), ['nested', 'other', 'one', 'side']);
  assert.equal(groups[0].rows[0].title, 'Review changes');
  assert.equal(groups[1].id, 'fork');
});

test('archiving a parent hides the whole branch, not an independent fork', () => {
  const rows = [row('one'), child('child', 'one'), child('nested', 'child'), row('fork', { parentId: 'one' })];
  const states = { one: failed, child: request('approval'), nested: request('question'), fork: unread };
  assert.deepEqual(select(rows, states, {}, ['one']).map(g => g.id), ['fork']);
  assert.deepEqual(select(rows, states, {}, ['child'])[0].rows.map(r => r.id), ['one']);
});

test('missing parents and malformed ancestry stay bounded; external tasks are not jump targets', () => {
  const groups = select([row('one'), child('remote', 'one'), child('local', 'missing'), child('a', 'b'), child('b', 'a')],
    { remote: failed, local: request('question'), b: failed },
    { one: { subagentCatalog: [{ id: 'remote', mode: 'external' }] } });
  assert.deepEqual(groups.flatMap(g => g.rows.map(r => r.id)), ['local', 'b']);
});

test('active timed questions survive hiding; replies in either queue and settled answers are not requests', () => {
  const rows = [row('one')];
  const active = [{ callId: 'q1', state: 'continued' }, { callId: 'q2', state: 'open' }];
  const reply = callId => ({ source: { kind: 'user-question-reply', callId } });
  const projected = inbox => select(rows, {}, { one: { userQuestions: { active }, inbox } });
  assert.equal(projected({})[0].rows[0].reveal, 'q1');
  const queue = { 'next-turn': [null, 3, reply('q1')] };
  assert.equal(projected(queue)[0].rows[0].reveal, 'q2');
  assert.deepEqual(projected({ ...queue, 'next-step': [reply('q2')] }), []);
  assert.deepEqual(select(rows, {}, { one: { userQuestions: { active: [], settled: active } } }), []);
});

test('navigation uses the exact target session and only reopens a hidden question, never answers', () => {
  const events = [];
  const ctx = {
    uiWorkspace: { openSession: id => events.push(['open', id]) },
    get(name) {
      assert.equal(name, 'userQuestionPanels');
      return { reveal: (...args) => events.push(['reveal', ...args]) };
    },
  };
  const rows = [row('one'), child('helper', 'one')];
  const groups = select(rows, { one: failed }, { helper: { userQuestions: { active: [{ callId: 'q1' }] } } });
  for (const target of groups[0].rows) openConversation(ctx, target);
  assert.deepEqual(events, [['open', 'helper'], ['reveal', 'helper', 'q1'], ['open', 'one']]);
  assert.throws(() => openConversation({ uiWorkspace: { openSession() { throw Error('unavailable'); } } },
    groups[0].rows[0]), /unavailable/);
});

test('selector equality ignores irrelevant activity but detects changed content and navigation', () => {
  const before = select([row('one')], { one: unread });
  assert(sameInbox(before, select([row('one', { updatedAt: 10 }), row('two')], { one: unread })));
  assert(!sameInbox(before, select([row('one', { title: 'New' })], { one: unread })));
  assert(!sameInbox(before, select([row('one')], { one: failed })));
  assert(!sameInbox(before, []));
  const question = callId => select([row('one')], {}, { one: { userQuestions: { active: [{ callId }] } } });
  assert(!sameInbox(question('q1'), question('q2')));
});

test('panel sections count each family once, by the most urgent row, without splitting or hiding children', () => {
  const groups = select([
    row('one'), child('review', 'one'), child('another', 'one'), row('two'), row('three'), row('four'),
  ], {
    one: unread, review: request('question'), another: failed, two: request('question'), three: failed, four: unread,
  });
  const blocks = sections(groups);
  assert.deepEqual(blocks.map(({ kind, families }) => [kind, families.length]), [
    ['question', 2], ['failed', 1], ['unread', 1],
  ]);
  assert.deepEqual(blocks[0].families[0].rows.map(r => r.id), ['review', 'another', 'one']);
  assert.equal(blocks.flatMap(section => section.families).length, groups.length);
  assert.deepEqual(sections([]), []);
});

test('dropdown fits the supplied desktop layout, a narrow phone and a split view', () => {
  assert.deepEqual(position({ right: 1800, bottom: 39 }, 1920, 1080), {
    width: 324, top: 45, left: 1582, maxHeight: 464,
  });
  for (const [width, height, right] of [[320, 420, 215], [390, 844, 280], [1280, 350, 760]]) {
    const box = position({ right, bottom: 38 }, width, height);
    assert(box.left >= 12 && box.left + box.width <= width - 12);
    assert(box.top + box.maxHeight <= height - 12);
    if (width === 1280) assert.equal(box.left + box.width, right);
  }
});
