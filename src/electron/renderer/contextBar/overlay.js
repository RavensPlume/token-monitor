// @ts-check
'use strict';

(() => {
  /** @typedef {import('../../contextBar/overlay').Payload} Payload */
  const zh = {
    sizeUnknown: '容量未知', separator: '、', reasonNote: '其他为差额，可能含{items}及估算误差。',
    categories: ['工具输出', '用户侧内容', '助手消息', '工具调用', '系统与项目指令', '其他', '未使用'],
    reasons: ['暂无文本', '图片', '推理', '元数据', '未知内容', '压缩', '回滚', '异常记录', '超限记录'],
    sessionCost: '会话费用', locked: '已锁定', old: '旧日志', time: '日志',
    workTime: '会话工作用时', compactions: '压缩次数',
    estimated: '成分估算', partial: '部分估算', unavailable: '暂不可估算', loading: '读取中',
    unbound: '未绑定', 'lock-missing': '锁定失效', error: '读取失败',
    short: { estimated: '估算', partial: '部分', unavailable: '未知', loading: '读取中', unbound: '未绑定', 'lock-missing': '失效', error: '失败' },
    context: '窗口占用', unknown: '未知', cache: '命中', usage: '占用', cacheFull: '缓存命中率', speed: '近期输出',
    missingDetails: [
      '还没有可分类的文本。', '暂无可分类的文本，图片未计入。', '暂无可分类的文本，推理内容未计入。',
      '仅有元数据，缺少可分类的文本。', '暂无可识别的文本。', '压缩后缺少可还原的记录。',
      '回滚后无法确认当前上下文。', '日志不完整，无法还原上下文。', '单条日志过大，无法还原上下文。'
    ],
    note: '其他为已用量与五类估算的差额，包含估算误差。',
    adjusted: '五类估算超过已用量，已按比例折算。其他无法推算。',
    noWindow: '窗口容量未知，仅显示五类文本的估算量。',
    over: '日志占用超过窗口容量，图表按满额显示。',
    help: {
      loading: '正在读取本地会话日志。',
      unbound: '无法确认当前会话。\n可在仪表盘的会话详情中手动锁定。',
      'lock-missing': '找不到已锁定的会话。\n请解除锁定或在仪表盘中重新选择。',
      error: '暂时无法读取本地日志，稍后会自动重试。'
    }
  };
  const en = {
    sizeUnknown: 'No size', separator: ', ', reasonNote: 'Other may include {items} and estimation error.',
    categories: ['Tool output', 'User content', 'Assistant', 'Tool calls', 'System & project rules', 'Other', 'Unused'],
    reasons: ['no text', 'images', 'reasoning', 'metadata', 'unknown items', 'compaction', 'rollback', 'invalid data', 'size limit'],
    sessionCost: 'Session cost', locked: 'Locked', old: 'Old log', time: 'Log',
    workTime: 'Session work time', compactions: 'Compactions',
    estimated: 'Text estimate', partial: 'Partial estimate', unavailable: 'No estimate', loading: 'Loading',
    unbound: 'Unbound', 'lock-missing': 'Lock unavailable', error: 'Read failed',
    short: { estimated: 'Est.', partial: 'Partial', unavailable: 'N/A', loading: 'Loading', unbound: 'Unbound', 'lock-missing': 'Missing', error: 'Error' },
    context: 'Window used', unknown: 'Unknown', cache: 'Hit', usage: 'Used', cacheFull: 'Cache hit rate', speed: 'Recent output',
    missingDetails: [
      'No classifiable text yet.', 'Only images, no classifiable text.', 'No classifiable text. Reasoning is excluded.',
      'Only metadata, no classifiable text.', 'No recognizable text.', 'History unavailable after compaction.',
      'Context unclear after rollback.', 'Incomplete log. Context unavailable.', 'A log entry exceeds the size limit.'
    ],
    note: 'Other is the gap between usage and estimates. It includes estimation error.',
    adjusted: 'Estimates scaled to fit recorded usage. Other cannot be inferred.',
    noWindow: 'Unknown capacity. Only estimated text counts are available.',
    over: 'Usage exceeds capacity. The bar is capped at 100%.',
    help: {
      loading: 'Reading the local session log.',
      unbound: 'No unique match. Lock a session from its detail view in the dashboard.',
      'lock-missing': 'Session not found. Unlock it or choose another session in the dashboard.',
      error: 'Cannot read the local log. Retrying automatically.'
    }
  };
  /** @type {Record<Payload['locale'], typeof en>} */
  const messages = {
    en, 'zh-CN': zh,
    'zh-TW': {
      sizeUnknown: '容量未知', separator: '、', reasonNote: '其他為差額，可能包含{items}及估算誤差。',
      categories: ['工具輸出', '使用者內容', '助理訊息', '工具呼叫', '系統與專案指令', '其他', '未使用'],
      reasons: ['無文字', '圖片', '推理', '中繼資料', '未知內容', '壓縮', '復原', '異常記錄', '過大記錄'],
      sessionCost: '會話費用', locked: '已鎖定', old: '舊記錄', time: '記錄',
      workTime: '會話累計工作時間', compactions: '壓縮次數',
      estimated: '成分估算', partial: '部分估算', unavailable: '暫時無法估算', loading: '讀取中',
      unbound: '未綁定', 'lock-missing': '鎖定失效', error: '讀取失敗',
      short: { estimated: '估算', partial: '部分', unavailable: '未知', loading: '讀取中', unbound: '未綁定', 'lock-missing': '失效', error: '失敗' },
      context: '視窗用量', unknown: '未知', cache: '命中', usage: '用量', cacheFull: '快取命中率', speed: '近期輸出',
      missingDetails: [
        '尚無可分類的文字。', '缺少可分類的文字，未計入圖片。', '缺少可分類的文字，未計入推理內容。',
        '只有中繼資料，缺少可分類的文字。', '沒有可辨識的文字。', '壓縮後缺少可還原的記錄。',
        '復原後無法確認目前的上下文。', '記錄不完整，無法還原上下文。', '單筆記錄過大，無法還原上下文。'
      ],
      note: '其他為已用量與五類估算的差額，包含估算誤差。',
      adjusted: '五類估算超過已用量，已按比例換算。無法推算其他用量。',
      noWindow: '視窗容量未知，僅顯示五類文字的估算量。', over: '記錄用量超過視窗容量，圖表顯示為全滿。',
      help: {
        loading: '正在讀取本機工作階段記錄。',
        unbound: '無法確認目前的工作階段。可在儀表板的詳細資料中手動鎖定。',
        'lock-missing': '找不到已鎖定的工作階段。請解除鎖定或在儀表板中重新選取。',
        error: '暫時無法讀取本機記錄，稍後會自動重試。'
      }
    },
    ja: {
      sizeUnknown: '容量不明', separator: '、', reasonNote: 'その他には{items}や推定誤差が含まれる場合があります。',
      categories: ['ツール出力', 'ユーザー入力', 'アシスタント', 'ツール呼び出し', 'システム・案件指示', 'その他', '未使用'],
      reasons: ['テキストなし', '画像', '推論', 'メタデータ', '不明な項目', '圧縮', '復元', '無効な記録', 'サイズ超過'],
      sessionCost: 'セッション費用', locked: '固定中', old: '古いログ', time: 'ログ',
      workTime: 'セッション累計作業時間', compactions: '圧縮回数',
      estimated: '内訳の推定', partial: '一部推定', unavailable: '推定不可', loading: '読込中',
      unbound: '未接続', 'lock-missing': '固定先が見つかりません', error: '読み込み失敗',
      short: { estimated: '推定', partial: '一部', unavailable: '不明', loading: '読込中', unbound: '未接続', 'lock-missing': '固定失効', error: 'エラー' },
      context: '使用率', unknown: '不明', cache: 'ヒット', usage: '使用', cacheFull: 'キャッシュヒット率', speed: '直近の出力',
      missingDetails: [
        '分類できるテキストがありません。', '画像を除くと分類できるテキストがありません。', '推論を除くと分類できるテキストがありません。',
        'メタデータしかありません。', '認識できるテキストがありません。', '圧縮後の履歴を復元できません。',
        '復元後のコンテキストを確認できません。', 'ログが不完全なため復元できません。', '記録が大きすぎて復元できません。'
      ],
      note: 'その他は使用量と5項目の推定値の差で、推定誤差を含みます。',
      adjusted: '推定値を使用量に合わせて比例配分しました。その他は不明です。',
      noWindow: '容量が不明なため、テキスト5項目の推定値のみを表示します。', over: '使用量が容量を超えたため、グラフは100%で表示します。',
      help: {
        loading: 'ローカルのセッションログを読み込んでいます。',
        unbound: 'セッションを特定できません。ダッシュボードのセッション詳細から固定できます。',
        'lock-missing': '固定を解除するか、ダッシュボードからセッションを選び直してください。',
        error: 'ローカルログを読み取れません。自動的に再試行します。'
      }
    },
    ko: {
      sizeUnknown: '용량 미상', separator: ', ', reasonNote: '기타에 {items} 및 추정 오차가 포함될 수 있습니다.',
      categories: ['도구 출력', '사용자 입력', '어시스턴트', '도구 호출', '시스템·프로젝트 지침', '기타', '미사용'],
      reasons: ['텍스트 없음', '이미지', '추론', '메타데이터', '알 수 없는 항목', '압축', '롤백', '잘못된 기록', '크기 초과'],
      sessionCost: '세션 비용', locked: '고정됨', old: '이전 로그', time: '로그',
      workTime: '세션 누적 작업 시간', compactions: '압축 횟수',
      estimated: '구성 추정치', partial: '일부 추정', unavailable: '추정 불가', loading: '읽는 중',
      unbound: '미연결', 'lock-missing': '고정 세션 없음', error: '읽기 실패',
      short: { estimated: '추정', partial: '일부', unavailable: '미상', loading: '읽는 중', unbound: '미연결', 'lock-missing': '없음', error: '오류' },
      context: '창 사용률', unknown: '알 수 없음', cache: '적중', usage: '사용', cacheFull: '캐시 적중률', speed: '최근 출력',
      missingDetails: [
        '분류할 텍스트가 없습니다.', '이미지를 제외하면 분류할 텍스트가 없습니다.', '추론을 제외하면 분류할 텍스트가 없습니다.',
        '메타데이터만 있습니다.', '인식할 수 있는 텍스트가 없습니다.', '압축 후 기록을 복원할 수 없습니다.',
        '롤백 후 컨텍스트를 확인할 수 없습니다.', '로그가 불완전해 복원할 수 없습니다.', '로그 항목이 너무 커서 복원할 수 없습니다.'
      ],
      note: '기타는 사용량과 5개 항목의 추정치 차이로, 추정 오차가 포함됩니다.',
      adjusted: '추정치를 사용량에 맞춰 비례 조정했습니다. 기타는 알 수 없습니다.',
      noWindow: '용량을 알 수 없어 5개 텍스트 항목의 추정치만 표시합니다.', over: '사용량이 용량을 초과해 차트에 100%로 표시합니다.',
      help: {
        loading: '로컬 세션 로그를 읽고 있습니다.',
        unbound: '세션을 확인할 수 없습니다. 대시보드의 세션 세부 정보에서 고정하세요.',
        'lock-missing': '고정을 해제하거나 대시보드에서 세션을 다시 선택하세요.',
        error: '로컬 로그를 읽을 수 없습니다. 자동으로 다시 시도합니다.'
      }
    },
    es: {
      sizeUnknown: 'Sin datos', separator: ', ', reasonNote: 'La categoría Otros puede incluir {items} y errores de estimación.',
      categories: ['Salida de herramientas', 'Usuario', 'Asistente', 'Uso de herramientas', 'Sistema y proyecto', 'Otros', 'Sin usar'],
      reasons: ['falta de texto', 'imágenes', 'razonamiento', 'metadatos', 'datos desconocidos', 'compactación', 'reversión', 'datos no válidos', 'exceso de tamaño'],
      sessionCost: 'Coste de sesión', locked: 'Fijado', old: 'Anterior', time: 'Registro',
      workTime: 'Tiempo trabajado', compactions: 'Compactaciones',
      estimated: 'Estimación', partial: 'Estimación parcial', unavailable: 'Sin estimación', loading: 'Cargando',
      unbound: 'Sin vincular', 'lock-missing': 'Sesión no disponible', error: 'Error de lectura',
      short: { estimated: 'Est.', partial: 'Parcial', unavailable: 'N/D', loading: 'Cargando', unbound: 'Sin vínculo', 'lock-missing': 'Ausente', error: 'Error' },
      context: 'Uso', unknown: 'Sin datos', cache: 'Acierto', usage: 'Uso', cacheFull: 'Aciertos de caché', speed: 'Salida reciente',
      missingDetails: [
        'Aún no hay texto que clasificar.', 'Sin texto clasificable. Se excluyen las imágenes.', 'Sin texto clasificable. Se excluye el razonamiento.',
        'Solo hay metadatos.', 'No se reconoce el texto.', 'No se pudo recuperar el historial tras la compactación.',
        'Contexto incierto tras la reversión.', 'El registro incompleto impide recuperar el contexto.', 'Una entrada supera el tamaño máximo.'
      ],
      note: 'Otros es la diferencia entre el uso y las cinco estimaciones. Incluye errores de estimación.',
      adjusted: 'Se ajustaron las estimaciones al uso registrado. No se puede calcular el resto.',
      noWindow: 'Capacidad desconocida. Solo se muestran estimaciones de texto.', over: 'El uso supera la capacidad. El gráfico se limita al 100%.',
      help: {
        loading: 'Leyendo el registro local de la sesión.',
        unbound: 'No se pudo identificar la sesión. Puedes fijarla en los detalles del panel.',
        'lock-missing': 'Desfija la sesión o elige otra en el panel.',
        error: 'No se pudo leer el registro local. Se reintentará automáticamente.'
      }
    },
    'pt-BR': {
      sizeUnknown: 'Sem dados', separator: ', ', reasonNote: 'A categoria Outros pode incluir {items} e erros de estimativa.',
      categories: ['Saída de ferramentas', 'Conteúdo do usuário', 'Assistente', 'Uso de ferramentas', 'Sistema e projeto', 'Outros', 'Livre'],
      reasons: ['falta de texto', 'imagens', 'raciocínio', 'metadados', 'itens desconhecidos', 'compactação', 'reversão', 'dados inválidos', 'limite de tamanho'],
      sessionCost: 'Custo da sessão', locked: 'Fixada', old: 'Anterior', time: 'Registro',
      workTime: 'Tempo trabalhado', compactions: 'Compactações',
      estimated: 'Estimativa', partial: 'Estimativa parcial', unavailable: 'Sem estimativa', loading: 'Lendo',
      unbound: 'Sem vínculo', 'lock-missing': 'Sessão indisponível', error: 'Falha na leitura',
      short: { estimated: 'Est.', partial: 'Parcial', unavailable: 'N/D', loading: 'Lendo', unbound: 'Sem vínculo', 'lock-missing': 'Ausente', error: 'Erro' },
      context: 'Uso', unknown: 'Sem dados', cache: 'Acerto', usage: 'Uso', cacheFull: 'Acertos de cache', speed: 'Saída recente',
      missingDetails: [
        'Ainda não há texto para classificar.', 'Sem texto classificável. Imagens não entram na conta.', 'Sem texto classificável. O raciocínio fica de fora.',
        'Há apenas metadados.', 'Nenhum texto reconhecido.', 'Não foi possível recuperar o histórico após a compactação.',
        'Contexto incerto após a reversão.', 'O registro incompleto impede recuperar o contexto.', 'Uma entrada excede o limite de tamanho.'
      ],
      note: 'Outros é a diferença entre o uso e as cinco estimativas. Inclui erros de estimativa.',
      adjusted: 'Estimativas ajustadas ao uso registrado. Não foi possível calcular o restante.',
      noWindow: 'Capacidade desconhecida. Apenas as estimativas de texto estão disponíveis.', over: 'O uso excede a capacidade. O gráfico mostra no máximo 100%.',
      help: {
        loading: 'Lendo o registro local da sessão.',
        unbound: 'Não foi possível identificar a sessão. Fixe-a nos detalhes do painel.',
        'lock-missing': 'Desafixe a sessão ou escolha outra no painel.',
        error: 'Falha ao ler o registro local. Uma nova tentativa será feita automaticamente.'
      }
    }
  };
  const reasons = ['empty', 'image', 'reasoning', 'metadata', 'unknown', 'compaction', 'rollback', 'invalid', 'limit'];
  const bindingHints = {
    'zh-CN': { ambiguous: ['同名', '有同名会话。请在仪表盘中打开目标会话并手动锁定。'], waiting: ['等待中', '正在等待本地会话记录。'], 'history-unresolved': ['待确认', '无法确认当前历史版本，已暂停显示用量。'] },
    'zh-TW': { ambiguous: ['同名', '有同名對話。請在儀表板中開啟目標對話並手動鎖定。'], waiting: ['等待中', '正在等待本機對話記錄。'], 'history-unresolved': ['待確認', '無法確認目前的歷史版本，已暫停顯示用量。'] },
    en: { ambiguous: ['Same title', 'Multiple chats share this title. Open the right chat in Dashboard and pin it.'], waiting: ['Waiting', 'Waiting for a local session record.'], 'history-unresolved': ['Unverified', 'Usage is hidden until the current history can be verified.'] },
    ja: { ambiguous: ['同名', '同名の会話があります。ダッシュボードで対象の会話を開いて固定してください。'], waiting: ['待機中', 'ローカルの会話記録を待っています。'], 'history-unresolved': ['未確認', '現在の履歴を確認できるまで使用量を非表示にします。'] },
    ko: { ambiguous: ['같은 제목', '같은 제목의 대화가 있습니다. 대시보드에서 원하는 대화를 열고 고정하세요.'], waiting: ['대기 중', '로컬 대화 기록을 기다리고 있습니다.'], 'history-unresolved': ['미확인', '현재 기록을 확인할 때까지 사용량을 숨깁니다.'] },
    es: { ambiguous: ['Iguales', 'Hay chats con el mismo título. Abre el correcto en el panel y fíjalo.'], waiting: ['Espera', 'Esperando el registro local de la sesión.'], 'history-unresolved': ['Sin verificar', 'El uso se oculta hasta verificar el historial actual.'] },
    'pt-BR': { ambiguous: ['Iguais', 'Há conversas com o mesmo título. Abra a correta no painel e fixe-a.'], waiting: ['Aguarde', 'Aguardando o registro local da sessão.'], 'history-unresolved': ['Pendente', 'O uso fica oculto até a confirmação do histórico atual.'] }
  };

  const measurement = {
    'zh-CN': ['更新时间','上次读数','继承读数','占用已知，构成暂不可用。'],
    'zh-TW': ['更新時間','上次讀數','繼承讀數','使用率已知，暫時無法還原組成。'],
    en: ['Updated','Last reading','Inherited','Usage is known. The breakdown is unavailable.'],
    ja: ['更新時刻','前回の計測','継承値','使用率のみ確認できました。内訳は不明です。'],
    ko: ['업데이트','이전 측정','상속된 값','사용률은 확인했지만 세부 구성은 알 수 없습니다.'],
    es: ['Actualizado','Anterior','Heredado','Uso conocido. Desglose no disponible.'],
    'pt-BR': ['Atualizado','Anterior','Herdado','Uso conhecido. Detalhamento indisponível.']
  };

  /** @param {string} className @param {string} [text] */
  function span(className, text = '') {
    const el = document.createElement('span');
    el.className = className;
    el.textContent = text;
    return el;
  }

  /** @param {number[]} counts */
  function stack(counts) {
    const track = span('track');
    counts.forEach((n, index) => {
      if (!n) return;
      const segment = span(counts.length === 2 ? (index ? 'color-6' : 'meter-only') : 'color-' + index);
      segment.style.flexGrow = String(n);
      track.append(segment);
    });
    return track;
  }

  /** @param {number} n */
  function number(n) {
    return n > 999999999 ? n.toExponential(2) : n.toLocaleString('en-US');
  }

  /** @param {number} n @param {number} total @param {number|null} [threshold] */
  function share(n, total, threshold) {
    const pct = n / total * 100;
    if (pct > 100) return '>100%';
    if (pct > 0 && pct < 0.1) return '<0.1%';
    if (pct > 99.9 && pct < 100) return '>99.9%';
    // Only cap a reading that would round up to the enabled warning threshold.
    const rounded = pct.toFixed(1);
    if (threshold != null && Number(rounded) === threshold && n * 100 < total * threshold) {
      return (threshold - 0.1).toFixed(1) + '%';
    }
    return rounded + '%';
  }

  /** @param {Payload} data */
  function metrics(data) {
    const speed = data.tokPerSec;
    return {
      speed: (speed == null ? '—' : speed < 0.1 ? '<0.1' : speed >= 10000 ? '10k+' :
        speed >= 100 ? speed.toFixed() : speed.toFixed(1)) + ' tok/s',
      cache: data.cacheHitRate == null ? '—' : share(data.cacheHitRate, 1),
      usage: data.used != null && data.capacity ? share(data.used, data.capacity, data.usageThreshold) : '—'
    };
  }

  /** @param {Payload} data */
  function strip(data) {
    const t = messages[data.locale];
    const bar = span('strip');
    bar.style.maxWidth = data.width + 'px';
    if (data.locked) {
      bar.classList.add('locked');
      const identity = t.locked + ' ' + data.locked;
      const icon = span('lock-mark compact-only');
      icon.setAttribute('role', 'img');
      icon.setAttribute('aria-label', identity);
      bar.append(span('binding', identity), icon);
    }
    if (!data.counts && !data.segments) {
      const hint = data.bindingReason && bindingHints[data.locale][data.bindingReason];
      bar.append(span('status', hint ? hint[0] : t.short[data.status]));
      return bar;
    }
    const m = metrics(data);
    const readouts = span('readouts');
    const cache = span('cache');
    cache.append(span('metric-label', t.cache), ' ' + m.cache);
    const used = span('used');
    if (data.meterStatus === 'previous' || data.meterStatus === 'inherited') used.classList.add('historical');
    used.append(span('metric-label', t.usage), ' ',
      span(data.usageWarning ? 'usage-value usage-warning' : 'usage-value', m.usage));
    if (data.showSpeed) readouts.append(span('rate', m.speed));
    if (data.showCache) readouts.append(cache);
    if (data.showUsage) readouts.append(used);
    bar.append(readouts);
    if (data.segments) bar.append(stack(data.segments));
    else bar.append(span('status unknown-size', t.sizeUnknown));
    return bar;
  }

  // Keep the display order, but drop speed first and usage last.
  // Remeasure after each removal so the next label loses its leading divider.
  function fitStrip() {
    const bar = document.querySelector('.strip');
    if (!(bar instanceof HTMLElement)) return;
    bar.style.width = '';
    bar.classList.remove('compact');
    const track = bar.querySelector('.track');
    const items = Array.from(bar.querySelectorAll('.readouts > span')).filter(el => el instanceof HTMLElement);
    for (const item of items) item.hidden = false;
    const fits = () => track ? track.getBoundingClientRect().width >= 60 : bar.scrollWidth <= bar.clientWidth;
    if (!fits() && bar.classList.contains('locked')) bar.classList.add('compact');
    let first = 0;
    while (first < items.length && !fits()) items[first++].hidden = true;
    const count = items.length - first;
    if (!track) {
      bar.style.width = 'fit-content';
    } else if (!count) {
      bar.classList.add('compact');
      bar.style.width = 'min(100%, 160px)';
    } else if (count < 3) {
      // One enabled number in a wide window should not stretch the chart.
      const excess = track.getBoundingClientRect().width - 144;
      if (excess > 0) bar.style.width = Math.ceil(bar.getBoundingClientRect().width - excess) + 'px';
    }
  }

  /** @param {number|null} ms @param {boolean} partial */
  function duration(ms, partial) {
    if (ms == null || !Number.isSafeInteger(ms) || ms < 0) return '—';
    const seconds = partial ? Math.floor(ms / 1000) : Math.round(ms / 1000);
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return (partial ? '≥ ' : '') + parts.map(n => String(n).padStart(2, '0')).join(':');
  }

  /** @param {HTMLElement} card @param {Payload} data */
  function appendActivity(card, data) {
    if (!data.activity) return;
    const t = messages[data.locale];
    const { workMs, partialTime, compactions, partialCount, warning } = data.activity;
    const row = span('line stats activity');
    const work = span('work-time', t.workTime + '  ');
    work.append(span('activity-value', duration(workMs, partialTime)));
    const count = span('compactions', t.compactions + '  ');
    const value = partialCount ? (compactions ? '≥ ' + number(compactions) : '—') : number(compactions);
    count.append(span(warning ? 'activity-value compaction-warning' : 'activity-value', value));
    row.append(work, count);
    card.append(row);
  }

  /** @param {Payload} data */
  function detail(data) {
    const t = messages[data.locale];
    const card = span('card');
    const header = span('line header');
    const meter = measurement[data.locale];
    const reading = data.meterStatus === 'previous' ? meter[1] : data.meterStatus === 'inherited' ? meter[2] : meter[0];
    if (data.updatedAt != null) {
      const date = new Date(data.updatedAt);
      const time = date.toLocaleString('sv-SE', { hour12: false });
      const label = data.used != null ? reading : data.old ? t.old : t.time;
      header.append(span(data.old ? 'notice' : 'timestamp', label + ' ' + (data.old ? time.slice(0, 16) : time.slice(-8))));
    } else if (data.used != null || data.locked || data.counts || data.sessionCost) {
      header.append(span('timestamp', data.used != null ? reading + ' —' : '—'));
    }
    if (data.locked) {
      const pin = span('pinned');
      pin.setAttribute('aria-label', t.locked + ' ' + data.locked);
      pin.append(span('lock-mark'), data.locked);
      header.append(pin);
    }
    if (data.counts || data.segments || data.sessionCost) {
      const cost = span('session-cost');
      const amount = data.sessionCost ? '≈ ' + data.sessionCost : '—';
      cost.setAttribute('aria-label', t.sessionCost + ' ' + amount);
      if (!data.locked) cost.append(span('cost-label', t.sessionCost + ' '));
      cost.append(span('amount', amount));
      header.append(cost);
    }
    const summary = span('line summary');
    summary.append(span(data.status === 'partial' ? 'notice' : '', t[data.status]));
    card.append(header, summary);
    const { counts, total, status, segments, used, capacity } = data;
    if (counts || segments) {
      const m = metrics(data);
      summary.replaceChildren(span('', t.context + ' ' + m.usage),
        span('total', used != null && capacity ? number(used) + ' / ' + number(capacity) :
          (total ? '≈ ' + number(total) + ' tokens' : '—')));
      const stats = span('line stats');
      stats.append(span('', t.speed + '  ' + m.speed), span('', t.cacheFull + '  ' + m.cache));
      card.append(stats);
      if (data.meterOnly) appendActivity(card, data);
      if (segments) card.append(stack(segments));
      if (data.meterOnly) {
        card.append(span('note', meter[3]));
        return card;
      }
      t.categories.forEach((label, i) => {
        const n = segments ? segments[i] : counts?.[i];
        const unknown = n == null || (i < 5 && !counts) || (i === 5 && data.adjusted);
        const row = span('category');
        row.append(span('dot color-' + i), span('label', label),
          span('percent', !unknown && capacity ? share(n, capacity) : '—'),
          span('count', unknown ? '—' : n > 0 && n < 1 ? '<1' : (i === 6 ? '' : '≈ ') + number(Math.round(n))));
        card.append(row);
      });
      let note = !segments ? t.noWindow : used != null && capacity && used > capacity ? t.over
        : data.adjusted ? t.adjusted : t.note;
      if (segments && !data.adjusted && used != null && capacity && used <= capacity && data.reasons.length) {
        const why = data.reasons.slice(0, 3).map(key => t.reasons[reasons.indexOf(key)]).join(t.separator);
        note = t.reasonNote.replace('{items}', why);
      }
      card.append(span('note', note));
      if (data.activity) {
        card.classList.add('with-footer');
        appendActivity(card, data);
      }
      return card;
    } else if (status === 'unbound' || status === 'loading' || status === 'error' || status === 'lock-missing') {
      const hint = data.bindingReason && bindingHints[data.locale][data.bindingReason];
      card.append(span('help', hint ? hint[1] : t.help[status]));
      return card;
    }

    appendActivity(card, data);
    const cause = data.reasons.find(key => reasons.indexOf(key) >= 5) ?? data.reasons[0];
    card.append(span('help', t.missingDetails[reasons.indexOf(cause)] ?? t.unknown));
    return card;
  }

  /** @param {Payload} data */
  function render(data) {
    document.documentElement.lang = data.locale;
    document.body.className = data.dark ? 'dark' : '';
    document.querySelector('main')?.replaceChildren(data.card ? detail(data) : strip(data));
    if (data.card) {
      const header = document.querySelector('.header');
      if (header && header.scrollWidth > header.clientWidth) {
        header.querySelector('.cost-label')?.remove();
        if (header.scrollWidth > header.clientWidth) header.classList.add('tight');
      }
    } else fitStrip();
  }

  window.addEventListener('resize', fitStrip);
  /** @type {{contextBar:{onDisplay:(render:(data:Payload)=>void)=>void}}} */
  const bridge = /** @type {any} */ (window);
  bridge.contextBar.onDisplay(render);
})();
