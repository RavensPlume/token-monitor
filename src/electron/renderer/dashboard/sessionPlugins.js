// @ts-check
'use strict';

(function expose(root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  /** @type {any} */
  const win = root;
  const api = factory(isNode ? require('../sessionDetail') : win.TokenMonitorSessionDetail);
  if (isNode) module.exports = api;
  if (root) Object.assign(root, { TokenMonitorDashboardSessionPlugins: api });
})(typeof window === 'undefined' ? null : window, /** @param {any} sessionDetail */ function (sessionDetail) {
  const target = 'dashboard.session.detail';
  const surface = 'page';

  /** @param {number} n */
  function amount(n) {
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  /**
   * Native keys can contain prompt text. Only expose display fields and local
   * positions, scoped to this single drawer selection.
   * @param {any} detail
   * @param {{showTitles: boolean, locale: string, formatCost: (usd: number) => string}} options
   */
  function projectSessionDetail(detail, { showTitles, locale, formatCost }) {
    const tokenDataUnavailable = detail.tokenDataUnavailable === true;
    // Some sources only flag the entire transcript. Others mark individual
    // missing replies alongside known usage in the same exchange.
    const allMissing = tokenDataUnavailable && !detail.exchanges?.some(
      /** @param {any} ex */ ex => ex.tokensAvailable === false || ex.tokens?.total > 0
    );
    /** @param {any} source */
    function usage(source) {
      const unavailable = allMissing || source.tokensAvailable === false;
      const cost = unavailable ? null : amount(source.costEstimate);
      const unpriced = source.unpricedTokens > 0;
      return {
        value: unavailable ? null : amount(source.tokens?.total),
        costText: cost === null || (unpriced && cost === 0) ? null : formatCost(cost),
        partial: unpriced && cost !== null && cost > 0
      };
    }
    const codex = detail.client === 'codex';
    /** @param {any[]} turns */
    function aggregate(turns) {
      let value = 0, cost = 0, cached = 0, input = 0, priced = false, missing = false, known = true;
      for (const turn of turns) {
        const tokens = turn.tokens;
        value += tokens.total;
        if (turn.hitRate == null && !(tokens.input === 0 && tokens.cacheRead === 0 && !turn.cacheUnknown)) known = false;
        cached += tokens.cacheRead ?? 0;
        input += (tokens.input ?? 0) + (tokens.cacheRead ?? 0);
        if (amount(turn.costEstimate) == null || turn.unpricedTokens > 0) missing = true;
        if (amount(turn.costEstimate) != null && turn.costEstimate > 0) { priced = true; cost += turn.costEstimate; }
        else if (tokens.total > 0) missing = true;
      }
      return { value, costText: priced ? formatCost(cost) : null, partial: priced && missing,
        hitRate: known && input > 0 ? cached / input : null };
    }
    /** @param {any} raw */
    function hit(raw) {
      if (Object.hasOwn(raw, 'hitRate')) return { hitRate: amount(raw.hitRate) };
      const cached = amount(raw.tokens?.cacheRead);
      const fresh = amount(raw.tokens?.input);
      return { hitRate: cached && fresh != null ? cached / (fresh + cached) : null };
    }
    const rows = sessionDetail.exchangeRows(detail, { includeSourceIndex: true }).map(/** @param {any} row */ row => {
      const source = detail.exchanges[row.sourceIndex];
      const key = String(row.sourceIndex);
      const agents = codex && Array.isArray(source.agents) ? source.agents : [];
      const parts = agents.map((/** @type {any} */ agent) => ({
        index: agent.index,
        ...aggregate(agent.turns),
        turns: agent.turns.map((/** @type {any} */ request, /** @type {number} */ i) => ({
          key: key + '.a' + agent.index + '.' + i,
          label: 'Reply #' + (i + 1),
          ...usage(request), ...hit(request),
          tokens: { input: amount(request.tokens.input), output: amount(request.tokens.output),
            cacheRead: amount(request.tokens.cacheRead), cacheWrite: amount(request.tokens.cacheWrite),
            reasoning: amount(request.tokens.reasoning) }
        }))
      }));
      return {
        key,
        title: showTitles && typeof row.title === 'string' ? row.title : null,
        ...(showTitles ? { isPrompt: row.isPrompt === true } : {}),
        subtitle: row.subtitle,
        startTime: row.startTime || null,
        ...usage(source),
        ...(codex ? hit(source) : {}),
        ...(parts.length ? {
          agents: parts, main: { ...usage(source), ...hit(source) },
          agentTotal: aggregate(agents.flatMap((/** @type {any} */ a) => a.turns)),
          ...aggregate([...source.turns, ...agents.flatMap((/** @type {any} */ a) => a.turns)])
        } : {}),
        turns: row.turns.map(/** @param {any} turn @param {number} index */ (turn, index) => {
          const raw = source.turns[index];
          const tokens = allMissing || !turn.tokensAvailable ? {} : turn.tokens;
          return {
            key: `${key}.${index}`,
            label: turn.label,
            ...usage(raw),
            ...(codex ? hit(raw) : {}),
            tokens: {
              input: amount(tokens.input), output: amount(tokens.output),
              cacheRead: amount(tokens.cacheRead), cacheWrite: amount(tokens.cacheWrite),
              reasoning: amount(tokens.reasoning)
            },
            tools: turn.tools
          };
        })
      };
    });
    return { locale, tokenDataUnavailable, rows, ...(codex ? { codex: true, incomplete: !!detail.incomplete,
      allocated: detail.usageSource !== 'codex-dots-local' } : {}) };
  }

  /** @param {{window: any, document: Document, t: Function}} options */
  function createSessionPlugins({ window, document, t }) {
    const plugins = window.tokenMonitor.plugins;
    const host = window.TokenMonitorPluginViews.createPluginViewHost({
      window, document, t, onDemand: plugins.setDemand
    });
    // Failed or still-loading mounts must not keep foreground work alive.
    const ready = new WeakSet();
    const content = window.TokenMonitorPluginContent.create({
      document,
      getViews: () => host.descriptors(surface),
      host: {
        unmount: host.unmount,
        /** @param {HTMLElement} node @param {{ref: string}} view @param {any} options */
        mount(node, view, options) {
          host.mount(node, view.ref, surface, {
            ...options, isVisible: () => ready.has(node),
            /** @param {boolean} ok */
            onMountStatus(ok) {
              options.onMountStatus(ok);
              if (ok === ready.has(node)) return;
              if (ok) ready.add(node);
              else ready.delete(node);
              host.refreshDemand();
            }
          });
        }
      }
    });
    /** @type {{anchor: Element, getData: () => object, data?: object} | null} */
    let current = null;
    let disposed = false, received = false;

    function render() {
      if (!current?.anchor.isConnected || document.hidden || !content.hasTarget(target)) {
        content.retain([]);
        if (current) delete current.data;
        return;
      }
      current.data ??= current.getData();
      content.render(target, current.anchor, { nativeData: current.data });
    }
    /** @param {{surface: string, views: Record<string, unknown>}} payload */
    function update(payload) {
      if (disposed || payload.surface !== surface) return;
      received = true;
      // Main drops removed refs immediately. A re-enable before the next
      // animation frame can otherwise look identical to our last publication.
      for (const view of host.descriptors(surface)) {
        if (!Object.hasOwn(payload.views, view.ref)) {
          host.invalidateDemand(surface);
          break;
        }
      }
      host.update(payload);
      render();
    }
    const unsubscribe = plugins.onViews(update);
    // An enable/disable push can overtake the initial IPC reply.
    plugins.views(surface).then(/** @param {any} payload */ payload => {
      if (!received) update(payload);
    }).catch(/** @param {unknown} error */ error => console.error('[plugins]', error));
    document.addEventListener('visibilitychange', render);
    function clear() {
      current = null;
      content.retain([]);
    }
    return {
      /** @param {Element} anchor @param {() => object} getData */
      show(anchor, getData) {
        if (disposed) return;
        current = { anchor, getData };
        render();
      },
      refresh({ keepMounted = false } = {}) {
        if (!current) return;
        // Remove any previous preview synchronously, even during async mounts.
        if (!keepMounted) content.retain([]);
        delete current.data;
        render();
      },
      clear,
      dispose() {
        disposed = true;
        unsubscribe();
        document.removeEventListener('visibilitychange', render);
        clear();
        plugins.setDemand(surface, []);
        return host.dispose();
      }
    };
  }
  return { createSessionPlugins, projectSessionDetail };
});
