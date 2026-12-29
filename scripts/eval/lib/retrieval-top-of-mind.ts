import { createHash } from 'node:crypto';
import { defaultSessionInitRequestTimeoutMs } from '../../../src/shared/hook-constants.js';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { TOP_OF_MIND_ANSWER_SCHEMA, TOP_OF_MIND_SYSTEM_PROMPT, topOfMindQuestion } from '../../../src/services/top-of-mind/ask.js';
import {
  appendTopOfMindEvents, markTopOfMind, rankTopOfMind, readTopOfMindForRanking, recordTopOfMindOpens, topOfMindLine,
  type RankedTopOfMindItem,
} from '../../../src/services/top-of-mind/top-of-mind.js';
import { TOP_OF_MIND_ITEMS, TOP_OF_MIND_PROMPTS } from './retrieval-fixture.js';
import type { CaseResult } from './retrieval-memory.js';
import { Refusal } from './retrieval-report.js';

const DAY_MS = 86_400_000;
const DEVICE = 'eval-device';
const PROJECT = 'ferry-booking';

export interface TopOfMindFixture { store: SessionStore; keyByItem: ReadonlyMap<string, string> }

/** A store of its own with one note per item, so the item ids in a saved question do not move when a memory is added elsewhere. */
export function openTopOfMindFixture(now = Date.now()): TopOfMindFixture {
  const store = new SessionStore(':memory:', { syncOpsEnabled: false });
  store.setLocalSyncDeviceId(DEVICE);
  store.ensureMemorySessionIdRegistered(store.createSDKSession('content-top', PROJECT, 'eval'), 'memory-top');
  const keyByItem = new Map<string, string>();
  for (const { key, kind, text, was, steps, history } of TOP_OF_MIND_ITEMS) {
    const { id } = store.storeObservation('memory-top', PROJECT, {
      type: 'decision', title: text, subtitle: null, narrative: null, facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, now - 100 * DAY_MS, undefined, { skipTitleDedup: true });
    history.forEach((entry, step) => {
      const [days, action] = entry.split(' ');
      const at = now - Number(days) * DAY_MS;
      const itemId = [...keyByItem].find(([, name]) => name === key)?.[0];
      if (action === 'open') {
        if (recordTopOfMindOpens(store, [id], { atEpoch: at }) !== 1) throw new Error(`${key}: the open was not recorded`);
        return;
      }
      if (action === 'shown') {
        appendTopOfMindEvents(store, [{ itemId: itemId!, event: 'shown' }], at);
        return;
      }
      const marked = markTopOfMind(store, {
        observation: id, kind, text: step === 0 && was ? was : text, skill: steps ?? null, setBy: 'owner',
        status: action === 'off' ? 'off' : 'on', ...(action === 'correction' && { event: 'correction' }),
      }, at);
      if (!marked.ok) throw new Error(`${key}: ${marked.error}`);
      keyByItem.set(marked.item.itemId, key);
    });
  }
  return { store, keyByItem };
}

function readRanked({ store }: TopOfMindFixture, now: number): RankedTopOfMindItem[] {
  const { items, events } = readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId());
  return rankTopOfMind(items, events, now);
}

/** After everything that happened to the items: is each one on the list, or gone from it, and in its place? */
export function scoreTopOfMindList(fixture: TopOfMindFixture, now = Date.now()): CaseResult[] {
  const started = performance.now();
  const ranked = readRanked(fixture, now);
  const ms = performance.now() - started;
  const keys = ranked.map(item => fixture.keyByItem.get(item.itemId)!);
  const expected = TOP_OF_MIND_ITEMS.filter(item => !item.gone).map(item => item.key);
  return TOP_OF_MIND_ITEMS.map(({ key, text, gone }): CaseResult => {
    const place = keys.indexOf(key);
    const next = expected[expected.indexOf(key) + 1];
    return {
      id: `top-of-mind/${key}`, group: gone ? 'gone' : 'on', ms, otherProject: [],
      checks: gone ? { list: place < 0 } : {
        list: place >= 0 && ranked[place].text === topOfMindLine(text),
        order: place >= 0 && (next === undefined || place < keys.indexOf(next)),
      },
      detail: { place: place < 0 ? null : place + 1 },
    };
  });
}

/** A model's answer to one prompt, kept so that it never has to be paid for again. */
export interface SavedAnswer {
  model: string;
  prompt: string;
  /** Which question this answers: a changed rule or prompt makes a new one. */
  question: string;
  answer: string | null;
  ms: number;
  /** It came after the prompt had gone on without it, so it counts as no answer in a replay too. */
  late?: boolean;
  usd: number;
  /** True when the provider sent no bill, say after a timeout: usd is then the most it can have cost. */
  usdIsMaximum?: boolean;
  /** An HTTP refusal, which is never billed. */
  refused?: string;
}

export interface ModelPrice { prompt: number; completion: number; request: number }

const MODELS_URL = 'https://openrouter.ai/api/v1/models';
/** The output cap that src/services/top-of-mind/model.ts sends (room for about 80 matches). A test holds the two together. */
export const ANSWER_MAX_TOKENS = 2_000;

export async function fetchModelPrices(models: readonly string[]): Promise<Map<string, ModelPrice>> {
  const response = await fetch(MODELS_URL);
  if (!response.ok) throw new Refusal(`Could not read OpenRouter's prices (HTTP ${response.status}). Nothing was asked.`);
  const { data } = await response.json() as { data: Array<{ id: string; pricing?: Record<string, string> }> };
  return new Map(models.map(model => {
    const listed = data.find(row => row.id === model) ?? data.find(row => row.id === model.replace(/:(floor|nitro|online|exacto)$/, ''));
    const price = {
      prompt: Number(listed?.pricing?.prompt), completion: Number(listed?.pricing?.completion),
      request: Number(listed?.pricing?.request ?? 0),
    };
    // A router such as openrouter/auto lists -1: its price is known only afterwards.
    if (!listed || !Object.values(price).every(value => Number.isFinite(value) && value >= 0)) {
      throw new Refusal(`OpenRouter lists no fixed price for ${model}. Nothing was asked.`);
    }
    return [model, price];
  }));
}

const maximumUsd = (question: string, price: ModelPrice): number => {
  // Three characters a token is on the high side for English.
  const input = Math.ceil((TOP_OF_MIND_SYSTEM_PROMPT.length + question.length + JSON.stringify(TOP_OF_MIND_ANSWER_SCHEMA).length) / 3) + 50;
  return input * price.prompt + ANSWER_MAX_TOKENS * price.completion + price.request;
};

/** Everything that shapes the reply: when any of it changes, an old answer no longer counts. */
const questionId = (question: string): string => createHash('sha256')
  .update(JSON.stringify([TOP_OF_MIND_SYSTEM_PROMPT, TOP_OF_MIND_ANSWER_SCHEMA, ANSWER_MAX_TOKENS, question])).digest('hex').slice(0, 16);

export interface AskPlan {
  models: string[];
  /** Answers already paid for. */
  saved: SavedAnswer[];
  /** Set only when new questions may be asked. */
  live?: { apiKey: string; prices: ReadonlyMap<string, ModelPrice>; maxUsd: number; onAnswer(all: SavedAnswer[]): void };
}

const answerKey = (model: string, prompt: string, question: string) => `${model}\n${prompt}\n${question}`;

/** Refused answers cost nothing, so a live run asks those again. */
const usable = (plan: AskPlan) => new Map(plan.saved.filter(entry => !plan.live || !entry.refused)
  .map(entry => [answerKey(entry.model, entry.prompt, entry.question), entry]));

const promptKey = (model: string, prompt: string) => `${model}\n${prompt}`;

/**
 * The newest paid answer each model gave each prompt, whatever version of the
 * question it answered. A prompt a model has already answered is never paid
 * for again: when the question has changed since (a rule, the system text, the
 * answer cap), that answer is replayed and reported as an answer to an earlier
 * version, never re-asked. To ask a prompt again, drop its answer from the file.
 */
const paidByPrompt = (plan: AskPlan) => new Map(plan.saved.filter(entry => !entry.refused)
  .map(entry => [promptKey(entry.model, entry.prompt), entry]));

/** The most the questions still to ask can cost. */
export function planCost(fixture: TopOfMindFixture, plan: AskPlan): { questions: number; usd: number } {
  if (!plan.live) return { questions: 0, usd: 0 };
  const have = usable(plan);
  const paid = paidByPrompt(plan);
  const ranked = readRanked(fixture, Date.now());
  let questions = 0;
  let usd = 0;
  for (const model of plan.models) {
    for (const { key, text } of TOP_OF_MIND_PROMPTS) {
      const question = topOfMindQuestion(text, ranked);
      if (have.has(answerKey(model, key, questionId(question))) || paid.has(promptKey(model, key))) continue;
      questions += 1;
      usd += maximumUsd(question, plan.live.prices.get(model)!);
    }
  }
  return { questions, usd };
}

type Fetch = typeof globalThis.fetch;

/** Note what the provider billed for each chat request made while `run` is going. */
async function metered<T>(run: () => Promise<T>): Promise<{ value: T; sends: Array<{ status: number | null; usage: Promise<Record<string, number> | null> }> }> {
  const sends: Array<{ status: number | null; usage: Promise<Record<string, number> | null> }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<Fetch>) => {
    const send = { status: null as number | null, usage: Promise.resolve(null) as Promise<Record<string, number> | null> };
    sends.push(send);
    const response = await original(...args);
    send.status = response.status;
    send.usage = response.clone().json().then(body => body?.usage ?? null, () => null);
    return response;
  }) as Fetch;
  try {
    return { value: await run(), sends };
  } finally {
    globalThis.fetch = original;
  }
}

async function askLive(question: string, budgetMs: number, signal: AbortSignal | undefined, model: string, live: NonNullable<AskPlan['live']>): Promise<Pick<SavedAnswer, 'answer' | 'ms' | 'usd' | 'usdIsMaximum' | 'refused'>> {
  const { askTopOfMindModel } = await import('../../../src/services/top-of-mind/model.js');
  // The product's own way to a model reads its settings, so the eval's choice goes in as settings.
  const settings = { CLAUDE_MEM_PROVIDER: 'openrouter', CLAUDE_MEM_OPENROUTER_MODEL: model, CLAUDE_MEM_OPENROUTER_API_KEY: live.apiKey };
  const before = Object.keys(settings).map(name => [name, process.env[name]] as const);
  Object.assign(process.env, settings);
  try {
    const started = performance.now();
    const { value: answer, sends } = await metered(() => askTopOfMindModel(question, budgetMs, {}, signal));
    const ms = performance.now() - started;
    if (sends.length === 0) throw new Error(`Top of mind sent no question to ${model}. See the log in the eval's data folder.`);
    const last = sends.at(-1)!;
    if (last.status !== null && last.status >= 400) return { answer, ms, usd: 0, refused: `HTTP ${last.status}` };
    const price = live.prices.get(model)!;
    const usage = await last.usage;
    if (typeof usage?.cost === 'number') return { answer, ms, usd: usage.cost };
    if (typeof usage?.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number') {
      return { answer, ms, usd: usage.prompt_tokens * price.prompt + usage.completion_tokens * price.completion + price.request };
    }
    return { answer, ms, usd: maximumUsd(question, price), usdIsMaximum: true };
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

/**
 * The question on every prompt, through the route the prompt hook calls. Each
 * answer comes from `saved` or, only when the plan says so, from the model.
 */
export async function scoreTopOfMindQuestion(fixture: TopOfMindFixture, plan: AskPlan) {
  const { TopOfMindRoutes } = await import('../../../src/services/worker/http/routes/TopOfMindRoutes.js');
  const have = usable(plan);
  const paid = paidByPrompt(plan);
  const answers = [...plan.saved];
  let spent = 0;
  const models = [];
  for (const model of plan.models) {
    const cases: Array<CaseResult & { answered: SavedAnswer }> = [];
    const notSaved: string[] = [];
    /** Prompts scored from a paid answer to an earlier version of the question. */
    const earlier: string[] = [];
    for (const { key, text, fits, also = [] } of TOP_OF_MIND_PROMPTS) {
      const asked: { answered?: SavedAnswer; failure?: unknown; settled?: Promise<void> } = {};
      const routes = new TopOfMindRoutes({ getSessionStore: () => fixture.store }, (question, budgetMs, _source, signal) => {
        const id = questionId(question);
        asked.answered = have.get(answerKey(model, key, id));
        if (!asked.answered) {
          asked.answered = paid.get(promptKey(model, key));
          if (asked.answered) earlier.push(key);
        }
        const { live } = plan;
        if (asked.answered || !live) return Promise.resolve(asked.answered && !asked.answered.late ? asked.answered.answer : null);
        if (spent + maximumUsd(question, live.prices.get(model)!) > live.maxUsd) {
          asked.failure = new Refusal(`Stopped at $${spent.toFixed(4)}: the next question could pass the limit of $${live.maxUsd}. The answers so far are saved.`);
          return Promise.resolve(null);
        }
        const work = askLive(question, budgetMs, signal, model, live).then(result => {
          asked.answered = { model, prompt: key, question: id, ...result, ...(signal?.aborted && { late: true }) };
          spent += result.usd;
          answers.push(asked.answered);
          live.onAnswer(answers);
          // Every other prompt would be refused in the same way.
          if (result.refused && /40[1-4]/.test(result.refused)) asked.failure = new Refusal(`OpenRouter refused ${model}: ${result.refused}. The answers so far are saved.`);
          return result.answer;
        });
        asked.settled = work.then(() => undefined, error => { asked.failure = error; });
        return work;
      }, () => true);
      const result = await routes.answer({ prompt: text, project: PROJECT, platformSource: 'claude', budgetMs: defaultSessionInitRequestTimeoutMs() });
      // A late answer is no answer for the prompt, but it still has to be billed and saved.
      await asked.settled;
      if (asked.failure) throw asked.failure;
      const { answered } = asked;
      if (!answered) { notSaved.push(key); continue; }
      const shown = result.shown.map(item => fixture.keyByItem.get(item.itemId)!);
      cases.push({
        id: `question/${key}`, group: fits.length > 0 ? 'fits' : 'nothing', otherProject: [], ms: answered.ms, answered,
        checks: {
          answered: result.checked,
          right: result.checked && fits.every(name => shown.includes(name)) && (fits.length > 0 || shown.length === 0),
          nothingWrong: shown.every(name => fits.includes(name) || also.includes(name)),
        },
        detail: { prompt: text, fits, shown },
      });
    }
    models.push({ model, cases, notSaved, earlier });
  }
  return { models, answers, spent };
}
