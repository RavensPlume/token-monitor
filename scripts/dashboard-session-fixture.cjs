'use strict';
// Optional local Session turns package acceptance. No collector, account or live profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');

function reply(input, tools, costEstimate = 0.02) {
  const tokens = { input, output: 40, reasoning: 17, cacheRead: 200, cacheWrite: 10, total: input + 250 };
  return { tokens, tools, costEstimate, unpricedTokens: costEstimate === 0 ? tokens.total : 0 };
}

function exchange(promptPreview, minute, turns) {
  const tokens = {};
  for (const key of Object.keys(turns[0].tokens)) {
    tokens[key] = turns.reduce((sum, turn) => sum + (turn.tokens?.[key] || 0), 0);
  }
  return {
    promptPreview, startedAt: new Date(2026, 1, 8, 10, minute).toISOString(),
    turns, turnCount: turns.length, tools: turns.flatMap(turn => turn.tools || []), tokens,
    costEstimate: turns.reduce((sum, turn) => sum + (turn.costEstimate || 0), 0),
    unpricedTokens: turns.reduce((sum, turn) => sum + (turn.unpricedTokens || 0), 0)
  };
}

function createSessionFixture() {
  const main = { found: true, exchanges: [
    exchange('批量核对日志', 10, Array.from({ length: 105 }, (_, i) =>
      reply(1100 + i, [i === 103 ? 'long_tool_name_'.repeat(6) : i % 2 ? 'spawn_agent' : 'exec']))),
    exchange('检查构建结果', 20, [reply(120, ['exec'], 0)]),
    exchange('检查构建结果', 20, [
      reply(8300, ['exec', 'exec', 'spawn_agent'], 0.31),
      { ...reply(20, []), type: 'compaction-summary' },
      reply(120, ['exec'], 0)
    ])
  ] };
  const child = { found: true, tokenDataUnavailable: true, exchanges: [
    exchange('整理测试报告', 30, [reply(1234567890, ['exec'], 12345.67), { tokensAvailable: false }])
  ] };
  function member(groupRole, title, detail) {
    return {
      groupRole, title, client: 'codex', clientLabel: 'Codex', projectLabel: '示例项目',
      sessionId: groupRole, isNativeLocal: true, context: { percentUsed: 32 },
      totalTokens: detail.exchanges.reduce((sum, ex) => sum + ex.tokens.total, 0),
      costUsd: detail.exchanges.reduce((sum, ex) => sum + ex.costEstimate, 0)
    };
  }
  const groupRows = [member('main', '检查项目构建', main), member('child', '汇总测试结果', child)];
  const group = {
    sessionGroup: true, subagentGroup: true, subagentCount: 1, title: '构建与测试',
    projectLabel: '示例项目', groupRows, totalTokens: groupRows[0].totalTokens + groupRows[1].totalTokens,
    costUsd: groupRows[0].costUsd + groupRows[1].costUsd
  };
  let delay;
  return {
    main, child, group,
    holdNextMain() {
      delay = Promise.withResolvers();
      return () => delay.resolve(main);
    },
    getDetail(id) {
      if (id === 'child') return child;
      assert.equal(id, 'main');
      return delay?.promise || main;
    }
  };
}

async function testSessionTurns({ fixture, dashboard, js, manage, exchangeRows, safeMode, demand, reads }) {
  const evidence = process.env.TM_PLUGIN_EVIDENCE;
  const states = {};
  const enabled = value => manage(`setEnabled('session-turns',${value})`);
  const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const back = () => click('.dash-drawer-back');
  const member = i => click(`[data-drawer-member-idx="${i}"]`);
  const toggle = key => `.st-toggle[data-key="${key}"]`;
  async function waitFor(expression, expectedDemand) {
    for (let i = 0; i < 150; i++) {
      if (await js(`Boolean(${expression})`) && demand().length === expectedDemand) return;
      await pause(40);
    }
    throw Error(`Timed out waiting for ${expression} (demand: ${demand()})\n` + await js('els.drawerBody.innerText.slice(0, 400)'));
  }
  const inactive = () => waitFor("!els.drawerBody.querySelector('.plugin-content') && els.drawerBody.querySelector('.dash-drawer-composition')", 0);
  const active = () => waitFor("els.drawerBody.querySelector('.st-toggle')", 1);
  const settle = () => js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');

  async function capture(name, visible) {
    await settle();
    const state = await js(`(() => {
      const body = els.drawerBody;
      const box = body.getBoundingClientRect();
      const rect = els.drawer.getBoundingClientRect();
      const required = [...document.querySelectorAll(${JSON.stringify(visible)})];
      const clipped = required.filter(node => {
        const r = node.getBoundingClientRect();
        return !node.checkVisibility({opacityProperty: true, visibilityProperty: true}) || !r.width || !r.height ||
          r.top < box.top - 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.right > box.right + 1;
      });
      const overflow = [...body.querySelectorAll('.session-turns, .session-turns *')].filter(node =>
        node.clientWidth && node.scrollWidth > node.clientWidth + 1 ||
        node.clientHeight && node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY));
      return {
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        viewport: [innerWidth, innerHeight], scale: devicePixelRatio, scheme: getComputedStyle(document.documentElement).colorScheme,
        body: [body.clientWidth, body.scrollWidth, body.clientHeight, body.scrollHeight, body.scrollTop],
        visible: required.length, clipped: clipped.map(node => [node.className, node.getBoundingClientRect().toJSON()]),
        overflow: overflow.map(node => node.className), opacity: getComputedStyle(els.drawer).opacity,
        backHeight: body.querySelector('.dash-drawer-back').offsetHeight, close: els.drawerClose.checkVisibility(),
        titles: [...body.querySelectorAll('.st-title')].map(n => n.innerText),
        replies: body.querySelectorAll('.st-reply').length, expanded: body.querySelector('.st-toggle[aria-expanded=true]')?.dataset.key
      };
    })()`);
    assert.ok(state.visible && state.close && state.body[0] >= state.body[1] - 1, name + JSON.stringify(state));
    assert.deepEqual(state.clipped, [], name + JSON.stringify(state));
    assert.deepEqual(state.overflow, [], name + JSON.stringify(state));
    if (states['01-native']) assert.equal(state.backHeight, states['01-native'].backHeight, name + ' squeezed the group back button');
    states[name] = { ...state, demand: demand(), reads: reads() };
    if (!evidence) return;
    fs.mkdirSync(evidence, { recursive: true });
    const image = await dashboard.webContents.capturePage(state.rect);
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG());
    fs.writeFileSync(path.join(evidence, 'session-turns.json'), JSON.stringify(states, null, 2));
  }

  // Compare the DOM with the same helper as the main session view, independently of nativeData.
  async function compare(detail, sortBy, openKey) {
    const rows = exchangeRows(detail, { sortBy, includeSourceIndex: true });
    const cost = async item => {
      if (!item.tokensAvailable || (!item.cost && item.unpricedTokens)) return '暂无价格';
      return (item.unpricedTokens ? '部分计价 · ' : '') + await js(`formatCost(${item.cost})`);
    };
    const count = item => item.tokensAvailable ? item.value.toLocaleString('en-US') : '不可用';
    const actual = await js(`[...els.drawerBody.querySelectorAll('.st-exchange')].map(node => {
      const text = (root, selector) => root.querySelector(selector)?.textContent || '';
      const item = (root) => ({
        key: root.dataset.key, total: text(root, '.st-total'), cost: text(root, '.st-cost')
      });
      const button = node.querySelector('button');
      return {
        ...item(button), title: text(button, '.st-title'), subtitle: text(button, '.st-subtitle'),
        expanded: button.ariaExpanded,
        turns: [...node.querySelectorAll('.st-reply')].map(turn => ({
          ...item(turn), label: text(turn, '.st-label'), tools: text(turn, '.st-tools'), split: text(turn, '.st-split')
        }))
      };
    })`);
    const expected = await Promise.all(rows.map(async row => {
      const key = String(row.sourceIndex);
      const expanded = key === openKey;
      return {
        key, total: count(row), cost: await cost(row), title: row.title,
        subtitle: row.subtitle.replace(/(\d+) turns?/g,'$1 条回复').replace(/(\d+) tools?/g,'$1 个工具'),
        expanded: String(expanded),
        turns: !expanded ? [] : await Promise.all(row.turns.map(async (turn, index) => {
          const { input, output, cacheRead, cacheWrite, reasoning } = turn.tokens;
          const split = turn.tokensAvailable
            ? `输入 ${input.toLocaleString('en-US')} · 输出 ${output} · 缓存 ${cacheRead + cacheWrite} · 推理 ${reasoning}`
            : '不可用';
          return {
            key: key + '.' + index, total: count(turn), cost: await cost(turn),
            label: turn.label === 'Compaction summary' ? '压缩摘要' : turn.label.replace(/^Reply /, 'AI 回复 '),
            tools: turn.tools, split
          };
        }))
      };
    }));
    assert.deepEqual(actual, expected);
  }

  async function keyPress(selector, keyCode) {
    await js(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    for (const type of ['keyDown', 'char', 'keyUp']) dashboard.webContents.sendInputEvent({ type, keyCode });
    await settle();
    assert.equal(await js(`document.activeElement.matches(${JSON.stringify(selector)})`), true);
  }

  const native = '.dash-drawer-back, .dash-usage-summary, .dash-drawer-composition';
  const collapsed = '.st-heading, .st-estimate, .st-sort, .st-toggle, .st-cost';
  await js(`openDrawer({ kind: 'session', session: ${JSON.stringify(fixture.group)} })`);
  assert.equal(await js("els.drawerBody.querySelectorAll('.dash-drawer-member-row').length"), 2);
  assert.equal(reads(), 0);
  await member(0);
  await inactive();
  await waitFor("getComputedStyle(els.drawer).opacity === '1' && !els.drawer.getAnimations().length", 0);
  await capture('01-native', native);
  assert.equal(reads(), 1);
  assert.equal(await js('window.projections'), 0);
  await enabled(true);
  if (safeMode) {
    await inactive();
    assert.equal(await js('window.projections'), 0);
    console.log('PASS safe mode left installed package inactive');
    return;
  }
  await active();
  assert.deepEqual(demand(), ['session-turns/exchanges']);
  assert.equal(await js("document.querySelector('.st-heading').textContent"), '逐轮明细');
  await compare(fixture.main, 'time');
  await capture('02-enabled', collapsed);
  await keyPress(toggle('2'), 'Return');
  await compare(fixture.main, 'time', '2');
  await capture('03-expanded', '.st-reply, .st-reply .st-cost');
  await keyPress('.st-sort[data-sort="tokens"]', 'Space');
  await compare(fixture.main, 'tokens', '2');
  await capture('04-sorted', '.st-toggle[aria-expanded=true], .st-reply');
  await click(toggle('2'));
  await click(toggle('1'));
  await compare(fixture.main, 'tokens', '1');
  await click(toggle('1'));
  await click(toggle('0'));
  await compare(fixture.main, 'tokens', '0');
  await js("els.drawerBody.scrollTop = els.drawerBody.scrollHeight");
  await capture('05-tail', '.st-reply:last-child, .st-reply:last-child .st-cost');
  assert.equal(states['05-tail'].replies, 105);
  assert.equal(reads(), 1);
  console.log('PASS both sorts, focus, repeated prompts, all 105 replies and prices matched main exchangeRows');

  await js('els.drawerBody.scrollTop = 0');
  dashboard.webContents.send('settings:push', { sessionTitlesEnabled: false });
  await waitFor("els.drawerBody.querySelector('.st-title')?.textContent.startsWith('轮次')", 1);
  assert.doesNotMatch(await js('els.drawer.outerHTML'), /批量核对日志|检查构建结果|检查项目构建|构建与测试/);
  await capture('06-private', collapsed + ', .dash-drawer-back');
  await back();
  await waitFor("els.drawerBody.querySelectorAll('.dash-drawer-member-row').length === 2", 0);
  dashboard.webContents.send('settings:push', { sessionTitlesEnabled: true });
  await waitFor("els.drawerBody.innerText.includes('检查项目构建')", 0);
  assert.equal(reads(), 1);

  const release = fixture.holdNextMain();
  await member(0);
  await back();
  await member(1);
  await active();
  assert.equal(reads(), 3);
  release();
  await settle();
  await click(toggle('0'));
  await compare(fixture.child, 'time', '0');
  await capture('07-child', '.st-reply, .st-cost, .st-notice');
  dashboard.hide();
  await inactive();
  dashboard.showInactive();
  await active();
  await compare(fixture.child, 'time');
  await click(toggle('0'));
  dashboard.webContents.send('appearance:nativeMaterial', { colorScheme: 'dark' });
  await waitFor("nativeMaterialState.colorScheme === 'dark'", 1);
  await capture('08-dark', '.st-reply, .st-cost');
  assert.notEqual(states['08-dark'].scheme, states['01-native'].scheme);
  dashboard.setContentSize(360, 720);
  await waitFor('innerWidth <= 370 && innerHeight <= 730', 1);
  await settle();
  const resized = await js(`(() => {
    const replies = els.drawerBody.querySelectorAll('.st-reply');
    const state = {
      viewport: [innerWidth, innerHeight], scale: devicePixelRatio, visibility: document.visibilityState,
      controls: els.drawerBody.querySelectorAll('.st-toggle').length, expanded: els.drawerBody.querySelector('.st-toggle')?.ariaExpanded,
      replies: replies.length, back: !!els.drawerBody.querySelector('.dash-drawer-back')
    };
    replies[replies.length - 1]?.scrollIntoView({block:'end', behavior:'instant'});
    return state;
  })()`);
  assert.equal(resized.replies, 2, 'resize lost expanded replies: ' + JSON.stringify(resized));
  await compare(fixture.child, 'time', '0');
  await capture('09-narrow', '.st-reply, .st-cost');
  await enabled(false);
  await inactive();
  await capture('10-disabled', native);
  assert.equal(reads(), 3);
  await enabled(true);
  await active();
  await back();
  await waitFor("els.drawerBody.querySelectorAll('.dash-drawer-member-row').length === 2", 0);
  await click('#dashDrawerClose');
  assert.equal(await js("els.drawer.matches(':popover-open')"), false);
  console.log('PASS privacy, late detail, group navigation, hide/show, themes, narrow viewport and disable/re-enable');
}

module.exports = { createSessionFixture, testSessionTurns };
