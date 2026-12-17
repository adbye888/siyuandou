import { formatDateKey, generateId } from './presets.js';
import { normalizeText } from './matcher.js';
import { classifyTopicMessage } from './insights.js';
import type {
  CloudTopicRecord,
  FaqItem,
  TopicRecord,
  TopicSummary,
  WarmupTopicItem,
} from './types.js';

export function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function escapeCsvCell(value: string): string {
  const text = String(value ?? '');
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function splitKeywords(raw: string): string[] {
  return raw
    .split(/[|｜、,，/;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseFaqCsv(csvText: string): FaqItem[] {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) return [];

  const first = rows[0].map((c) => c.trim().toLowerCase());
  const looksLikeHeader =
    first.some((c) => ['问题', 'question', '回复', '回复话术', 'answer', '分类', 'category'].includes(c));
  const dataRows = looksLikeHeader ? rows.slice(1) : rows;

  const items: FaqItem[] = [];
  for (const r of dataRows) {
    const cols = r.map((c) => c.trim());
    if (cols.length >= 4) {
      const [category, question, keywordsRaw, answer] = cols;
      if (!question || !answer) continue;
      items.push({
        id: generateId('faq'),
        category: category || '默认分类',
        question,
        keywords: splitKeywords(keywordsRaw),
        answer,
        enabled: true,
      });
    } else if (cols.length === 3) {
      const [category, question, answer] = cols;
      if (!question || !answer) continue;
      items.push({
        id: generateId('faq'),
        category: category || '默认分类',
        question,
        keywords: splitKeywords(question),
        answer,
        enabled: true,
      });
    } else if (cols.length === 2) {
      const [question, answer] = cols;
      if (!question || !answer) continue;
      items.push({
        id: generateId('faq'),
        category: '默认分类',
        question,
        keywords: splitKeywords(question),
        answer,
        enabled: true,
      });
    }
  }
  return items;
}

export function parseFaqText(rawText: string): FaqItem[] {
  const clean = rawText.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  // Try JSON array first
  if (clean.startsWith('[') || clean.startsWith('{')) {
    try {
      const parsed = JSON.parse(clean);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.faqs) ? parsed.faqs : [];
      if (arr.length > 0) {
        return arr
          .filter((x: Partial<FaqItem>) => x?.question && x?.answer)
          .map((x: Partial<FaqItem>) => ({
            id: x.id || generateId('faq'),
            category: x.category || '默认分类',
            question: String(x.question),
            keywords: Array.isArray(x.keywords) ? x.keywords.map(String) : splitKeywords(String(x.question)),
            answer: String(x.answer),
            enabled: x.enabled ?? true,
          }));
      }
    } catch {
      // fall through to text parsing
    }
  }

  // Q:/A: blocks
  if (/^[Qq问]\s*[:：]/m.test(clean) && /^[Aa答]\s*[:：]/m.test(clean)) {
    const blocks = clean.split(/\n\s*\n+/);
    const items: FaqItem[] = [];
    for (const block of blocks) {
      const qMatch = block.match(/^[Qq问]\s*[:：]\s*(.+)$/m);
      const aMatch = block.match(/^[Aa答]\s*[:：]\s*([\s\S]+)$/m);
      if (qMatch && aMatch) {
        const question = qMatch[1].trim();
        const answer = aMatch[1].trim();
        items.push({
          id: generateId('faq'),
          category: '默认分类',
          question,
          keywords: splitKeywords(question),
          answer,
          enabled: true,
        });
      }
    }
    if (items.length > 0) return items;
  }

  // Line-by-line `问题 | 回答` or `问题\t回答` or `分类 | 问题 | 关键词 | 回答`
  const items: FaqItem[] = [];
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const sep = line.includes('\t') ? '\t' : line.includes('|') ? '|' : null;
    if (!sep) continue;
    const cols = line.split(sep).map((c) => c.trim());
    if (cols.length >= 4 && cols[1] && cols[3]) {
      items.push({
        id: generateId('faq'),
        category: cols[0] || '默认分类',
        question: cols[1],
        keywords: splitKeywords(cols[2]),
        answer: cols[3],
        enabled: true,
      });
    } else if (cols.length >= 2 && cols[0] && cols[1]) {
      items.push({
        id: generateId('faq'),
        category: '默认分类',
        question: cols[0],
        keywords: splitKeywords(cols[0]),
        answer: cols[1],
        enabled: true,
      });
    }
  }
  if (items.length > 0) return items;

  // Fallback to CSV
  return parseFaqCsv(clean);
}

export function exportFaqsToCsv(faqs: FaqItem[]): string {
  const header = ['分类', '问题', '关键词(用|分隔)', '回复话术'].map(escapeCsvCell).join(',');
  const lines = faqs.map((f) =>
    [f.category, f.question, f.keywords.join('|'), f.answer].map(escapeCsvCell).join(','),
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

export function parseWarmupText(rawText: string): WarmupTopicItem[] {
  const lines = rawText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return lines.map((line) => {
    const sep = line.includes('|') ? '|' : line.includes('\t') ? '\t' : null;
    if (sep) {
      const [category, ...rest] = line.split(sep).map((s) => s.trim());
      const text = rest.join(' ').trim();
      if (text) {
        return { id: generateId('warmup'), category: category || '暖场引导', text, enabled: true };
      }
    }
    return { id: generateId('warmup'), category: '暖场引导', text: line, enabled: true };
  });
}

export function summarizeTopics(records: TopicRecord[], date?: string): TopicSummary {
  const targetDate = date || records[0]?.date || formatDateKey();
  let questionCount = 0;
  let faqHitCount = 0;
  let unmatchedQuestionCount = 0;
  let filledCount = 0;

  const topicMap = new Map<string, number>();
  const allQuestionMap = new Map<
    string,
    {
      text: string;
      count: number;
      latestTimestamp: number;
      topics: Set<string>;
      matchedFaqId?: string;
    }
  >();
  const unmatchedMap = new Map<
    string,
    { text: string; count: number; latestTimestamp: number; topics: Set<string> }
  >();
  const faqHitMap = new Map<string, { faqId: string; question: string; count: number }>();

  for (const rec of records) {
    if (rec.isQuestion) {
      questionCount += 1;
      const qKey = normalizeText(rec.text) || rec.text;
      const prevQ = allQuestionMap.get(qKey) || {
        text: rec.text,
        count: 0,
        latestTimestamp: rec.timestamp,
        topics: new Set<string>(),
        matchedFaqId: rec.matchedFaqId,
      };
      prevQ.count += 1;
      if (rec.timestamp > prevQ.latestTimestamp) {
        prevQ.latestTimestamp = rec.timestamp;
        prevQ.text = rec.text;
      }
      if (!prevQ.matchedFaqId && rec.matchedFaqId) {
        prevQ.matchedFaqId = rec.matchedFaqId;
      }
      for (const t of rec.topics) prevQ.topics.add(t);
      allQuestionMap.set(qKey, prevQ);
    }
    if (rec.filledAt) filledCount += 1;

    if (rec.matchedFaqId) {
      faqHitCount += 1;
      const prev = faqHitMap.get(rec.matchedFaqId) || {
        faqId: rec.matchedFaqId,
        question: rec.matchedFaqQuestion || rec.matchedFaqId,
        count: 0,
      };
      prev.count += 1;
      faqHitMap.set(rec.matchedFaqId, prev);
    } else if (rec.isQuestion) {
      unmatchedQuestionCount += 1;
      const key = normalizeText(rec.text) || rec.text;
      const prev = unmatchedMap.get(key) || {
        text: rec.text,
        count: 0,
        latestTimestamp: rec.timestamp,
        topics: new Set<string>(),
      };
      prev.count += 1;
      if (rec.timestamp > prev.latestTimestamp) {
        prev.latestTimestamp = rec.timestamp;
        prev.text = rec.text;
      }
      for (const t of rec.topics) prev.topics.add(t);
      unmatchedMap.set(key, prev);
    }

    for (const t of rec.topics) {
      topicMap.set(t, (topicMap.get(t) || 0) + 1);
    }
  }

  const topicCounts = [...topicMap.entries()]
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count);

  const topQuestions = [...allQuestionMap.values()]
    .map((q) => ({
      text: q.text,
      count: q.count,
      latestTimestamp: q.latestTimestamp,
      topics: [...q.topics],
      matchedFaqId: q.matchedFaqId,
    }))
    .sort((a, b) => b.count - a.count || b.latestTimestamp - a.latestTimestamp)
    .slice(0, 50);

  const topUnmatchedQuestions = [...unmatchedMap.values()]
    .map((u) => ({
      text: u.text,
      count: u.count,
      latestTimestamp: u.latestTimestamp,
      topics: [...u.topics],
    }))
    .sort((a, b) => b.count - a.count || b.latestTimestamp - a.latestTimestamp)
    .slice(0, 50);

  const faqHitCounts = [...faqHitMap.values()].sort((a, b) => b.count - a.count);

  return {
    date: targetDate,
    totalMessages: records.length,
    questionCount,
    faqHitCount,
    unmatchedQuestionCount,
    filledCount,
    topicCounts,
    topQuestions,
    topUnmatchedQuestions,
    faqHitCounts,
  };
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}:${ss}`;
}

export function exportTopicsToCsv(records: TopicRecord[]): string {
  const header = [
    '时间',
    '直播间',
    '昵称',
    '弹幕内容',
    '是否提问',
    '识别话题',
    '命中FAQ',
    'AI起草',
    '已填入回复',
  ]
    .map(escapeCsvCell)
    .join(',');

  const lines = records.map((rec) =>
    [
      formatTime(rec.timestamp),
      rec.roomTitle || rec.roomId,
      rec.author,
      rec.text,
      rec.isQuestion ? '是' : '否',
      rec.topics.join('|'),
      rec.matchedFaqQuestion || '',
      (rec.aiDrafts || []).join(' / '),
      rec.filledText || '',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

export function exportCloudTopicsToCsv(records: CloudTopicRecord[]): string {
  const header = [
    '时间',
    '直播间ID',
    '直播间',
    '店铺',
    '中控管理员',
    '发言身份',
    '消息分类',
    '昵称',
    '弹幕内容',
    '识别话题',
    '命中FAQ',
    'AI起草',
    '已填入回复',
  ]
    .map(escapeCsvCell)
    .join(',');

  const kindLabels: Record<string, string> = {
    question: '正常问题',
    lucky_bag_spam: '福袋/刷屏',
    chat: '正常互动',
    anchor: '主播/管理员',
    system: '系统消息',
    warmup_account: '暖场自发',
  };

  const lines = records.map((record) => {
    const kind = record.messageKind || classifyTopicMessage(record);
    const sender = record.isSystem
      ? '系统消息'
      : record.isAnchor
        ? '主播/管理员'
        : record.isWarmupAccount || kind === 'warmup_account'
          ? '暖场账号'
          : '普通买家';
    return [
      formatTime(record.timestamp),
      record.roomId,
      record.roomTitle,
      record.storeName || '',
      record.operatorName || '',
      sender,
      kindLabels[kind] || kind,
      record.author,
      record.text,
      record.topics.join('|'),
      record.matchedFaqQuestion || '',
      (record.aiDrafts || []).join(' / '),
      record.filledText || '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return `\uFEFF${[header, ...lines].join('\r\n')}`;
}

export function exportTopicsToMarkdown(
  records: TopicRecord[],
  summary: TopicSummary,
  title = '直播间观众话题分析报告',
): string {
  const hitRate =
    summary.questionCount > 0
      ? `${Math.round((summary.faqHitCount / summary.questionCount) * 100)}%`
      : '0%';

  const lines: string[] = [
    `# ${title}（${summary.date}）`,
    '',
    '## 1. 核心数据概览',
    `- 记录总弹幕数：${summary.totalMessages}`,
    `- 观众提问数：${summary.questionCount}`,
    `- FAQ 命中数：${summary.faqHitCount}（提问覆盖率参考：${hitRate}）`,
    `- 未命中 FAQ 的新问题数：${summary.unmatchedQuestionCount}`,
    `- 人工辅助填入次数：${summary.filledCount}`,
    '',
    '## 2. 话题分布排行',
    '| 话题分类 | 出现次数 |',
    '| :--- | ---: |',
    ...summary.topicCounts.map((t) => `| ${t.topic} | ${t.count} |`),
    '',
    '## 3. 未命中 FAQ 的高频客户问题（建议补充话术库）',
  ];

  if (summary.topUnmatchedQuestions.length === 0) {
    lines.push('暂无未命中 FAQ 的观众提问。');
  } else {
    lines.push('| 问题内容 | 出现次数 | 话题标签 |');
    lines.push('| :--- | ---: | :--- |');
    for (const q of summary.topUnmatchedQuestions) {
      lines.push(
        `| ${q.text.replace(/\|/g, '\\|')} | ${q.count} | ${q.topics.join('、')} |`,
      );
    }
  }

  lines.push('', '## 4. 观众提问明细（最多展示前 200 条提问）');
  const questions = records.filter((r) => r.isQuestion).slice(0, 200);
  if (questions.length === 0) {
    lines.push('暂无提问记录。');
  } else {
    lines.push('| 时间 | 昵称 | 提问内容 | 话题 | 命中FAQ | 已填入回复 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const q of questions) {
      lines.push(
        `| ${formatTime(q.timestamp)} | ${q.author.replace(/\|/g, '\\|')} | ${q.text.replace(/\|/g, '\\|')} | ${q.topics.join('、')} | ${(q.matchedFaqQuestion || '-').replace(/\|/g, '\\|')} | ${(q.filledText || '-').replace(/\|/g, '\\|')} |`,
      );
    }
  }

  return lines.join('\n');
}
