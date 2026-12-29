import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatDateKey, type OperatorActionEvent } from '@douyin-assistant/shared';

function isValidDateKey(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

export class KpiLocalStorage {
  readonly logsDir: string;
  private knownIdsByDate = new Map<string, Set<string>>();

  constructor(logsDir: string) {
    this.logsDir = resolve(logsDir);
    mkdirSync(this.logsDir, { recursive: true });
  }

  private kpiFilePath(date: string): string {
    const safe = isValidDateKey(date) ? date : formatDateKey();
    return resolve(this.logsDir, `kpi-${safe}.jsonl`);
  }

  private evictOldKnownIds(maxDates = 7): void {
    if (this.knownIdsByDate.size <= maxDates) return;
    const sorted = [...this.knownIdsByDate.keys()].sort((a, b) => b.localeCompare(a));
    for (const date of sorted.slice(maxDates)) {
      this.knownIdsByDate.delete(date);
    }
  }

  private getKnownIds(date: string): Set<string> {
    const cached = this.knownIdsByDate.get(date);
    if (cached) return cached;
    const ids = new Set<string>();
    const fp = this.kpiFilePath(date);
    if (existsSync(fp)) {
      const lines = readFileSync(fp, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as { id?: string };
          if (parsed?.id) ids.add(parsed.id);
        } catch {
          // ignore
        }
      }
    }
    this.knownIdsByDate.set(date, ids);
    this.evictOldKnownIds();
    return ids;
  }

  appendEvent(ev: OperatorActionEvent): boolean {
    const date = isValidDateKey(ev.date) ? ev.date : formatDateKey(ev.timestamp || Date.now());
    const ids = this.getKnownIds(date);
    if (ids.has(ev.id)) return false;

    const clean: OperatorActionEvent = {
      ...ev,
      date,
      timestamp: ev.timestamp || Date.now(),
    };
    ids.add(clean.id);
    appendFileSync(this.kpiFilePath(date), `${JSON.stringify(clean)}\n`, 'utf8');
    return true;
  }

  listDates(): string[] {
    const dates = new Set<string>([formatDateKey()]);
    for (const name of readdirSync(this.logsDir)) {
      const m = name.match(/^kpi-(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (m) dates.add(m[1]);
    }
    return [...dates].sort((a, b) => b.localeCompare(a));
  }

  queryEvents(options: {
    date?: string;
    startDate?: string;
    endDate?: string;
    operatorId?: string;
  } = {}): OperatorActionEvent[] {
    let targetDates: string[];
    if (options.date && isValidDateKey(options.date)) {
      targetDates = [options.date];
    } else if (options.startDate || options.endDate) {
      const start = options.startDate && isValidDateKey(options.startDate) ? options.startDate : '0000-00-00';
      const end = options.endDate && isValidDateKey(options.endDate) ? options.endDate : '9999-99-99';
      targetDates = this.listDates().filter((d) => d >= start && d <= end);
    } else {
      targetDates = [formatDateKey()];
    }

    const result: OperatorActionEvent[] = [];
    for (const d of targetDates) {
      const fp = this.kpiFilePath(d);
      if (!existsSync(fp)) continue;
      const lines = readFileSync(fp, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as OperatorActionEvent;
          if (options.operatorId && parsed.operatorId !== options.operatorId) continue;
          result.push(parsed);
        } catch {
          // ignore
        }
      }
    }

    return result.sort((a, b) => b.timestamp - a.timestamp);
  }
}
