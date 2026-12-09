import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env, ArticleEvent, DispatchEvent } from '../src/env';
import { fetchMobileSalesPrice, parseMobileSalesPrice } from '../src/crawler/price';
import { handleArticleBatch } from '../src/jobs/matcher';

const URL = 'https://www.ptt.cc/bbs/mobilesales/M.1796552347.A.D2A.html';

function article(body: string): string {
  return '<html><div id="main-content" class="bbs-screen bbs-content">' +
    '<div class="article-metaline"><span>作者</span></div>\n' +
    body + '\n--\n<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>' +
    '<div class="push">推 friend: 欲售價格：NT$99999</div></div></html>';
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mobilesales price parser', () => {
  it.each([
    ['10.欲售價格：NT$52000', 'NT$52,000'],
    ['10. 欲售價格：NT$ 40,500', 'NT$40,500'],
    ['10.欲售價格：34500元', 'NT$34,500'],
    ['10.欲售價格：NT$10000(勿議價)', 'NT$10,000'],
    ['7.欲徵價格：NT$12000～13000', 'NT$12,000～13,000'],
    ['7.欲徵價格：NT$8500~11000 視機況', 'NT$8,500～11,000'],
    ['7.欲徵價格：NT$1000內', 'NT$1,000 以下'],
    ['10.欲售價格：NT$32000 面交折2000', 'NT$32,000'],
    ['10.欲售價格：<span>NT$</span>25000', 'NT$25,000'],
    ['10.欲售價格：\nNT$18000', 'NT$18,000'],
  ])('parses %s', (line, price) => {
    expect(parseMobileSalesPrice(article(line))).toBe(price);
  });

  it.each([
    '9.購入價格：NT$38000',
    '7.欲徵價格：NT$ 9a-6000 10a-8000',
    '7.欲徵價格：\n256G NT28000\n512G NT32000',
    '10.欲售價格：NT$30000 降價25000',
    '10.欲售價格：NT$35000 / NT$32000',
    '10.欲售價格：NT$100',
  ])('omits an ambiguous or unrelated price: %s', (line) => {
    // The low amount case below is valid at 100, so check it separately.
    if (line.endsWith('NT$100')) {
      expect(parseMobileSalesPrice(article(line))).toBe('NT$100');
    } else {
      expect(parseMobileSalesPrice(article(line))).toBeUndefined();
    }
  });

  it('omits duplicated price fields and ignores comments', () => {
    expect(parseMobileSalesPrice(article(
      '10.欲售價格：NT$20000\n10.欲售價格：NT$19000',
    ))).toBeUndefined();
    expect(parseMobileSalesPrice(article('9.購入價格：NT$30000'))).toBeUndefined();
  });

  it('does not parse text without the PTT article container', () => {
    expect(parseMobileSalesPrice('欲售價格：NT$30000')).toBeUndefined();
  });
});

describe('article price fetch', () => {
  const env = { USER_AGENT: 'PttAlertor-test' } as Env;

  it('uses only the www.ptt.cc article URL and parses a valid response', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, text: async () => article('10.欲售價格：NT$18000') }));
    vi.stubGlobal('fetch', fetcher);
    expect(await fetchMobileSalesPrice(env, URL)).toBe('NT$18,000');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe(URL);
  });

  it('refuses other hosts and unrelated paths without fetching', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(await fetchMobileSalesPrice(env, URL.replace('www.ptt.cc', 'ptt.cc'))).toBeUndefined();
    expect(await fetchMobileSalesPrice(env, 'https://evil.example/bbs/mobilesales/M.1.A.html')).toBeUndefined();
    expect(await fetchMobileSalesPrice(env, 'https://www.ptt.cc/bbs/Stock/M.1.A.html')).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

function setupMatch(board: string, keyword: string) {
  const queued: DispatchEvent[] = [];
  const sendBatch = vi.fn(async (batch: Array<{ body: DispatchEvent }>) => {
    queued.push(...batch.map((item) => item.body));
  });
  const prepare = vi.fn((sql: string) => ({
    bind: () => ({
      all: async () => ({
        results: sql.includes('FROM keyword_subs') ?
          [{ user_id: 'u1', keyword, channel: 'telegram', external_id: '123' }] : [],
      }),
    }),
  }));
  const env = {
    USER_AGENT: 'PttAlertor-test',
    DB: { prepare },
    DISPATCH_QUEUE: { sendBatch },
  } as unknown as Env;
  const event: ArticleEvent = {
    type: 'new_article', board, articleId: 'M.1796552347.A.D2A',
    title: 'Pixel 9 Pro', author: 'seller', url: URL,
  };
  const msg = { body: event, ack: vi.fn(), retry: vi.fn() };
  const batch = { messages: [msg] } as unknown as MessageBatch<ArticleEvent>;
  return { env, batch, msg, queued, sendBatch };
}

describe('matcher price enrichment', () => {
  it('fetches once after a successful mobilesales Telegram match', async () => {
    const fetcher = vi.fn(async () => ({ ok: true, text: async () => article('10.欲售價格：NT$18000') }));
    vi.stubGlobal('fetch', fetcher);
    const { env, batch, queued, msg } = setupMatch('mobilesales', 'pixel');
    await handleArticleBatch(batch, env);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload.priceText).toBe('NT$18,000');
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it('still delivers the original alert if price fetching fails', async () => {
    const fetcher = vi.fn(async () => { throw new Error('PTT unreachable'); });
    vi.stubGlobal('fetch', fetcher);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { env, batch, queued, msg } = setupMatch('mobilesales', 'pixel');
    await handleArticleBatch(batch, env);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.payload.priceText).toBeUndefined();
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it('does not fetch when there is no match or the board is different', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const unmatched = setupMatch('mobilesales', 'no-match');
    await handleArticleBatch(unmatched.batch, unmatched.env);
    expect(unmatched.queued).toHaveLength(0);
    const otherBoard = setupMatch('Stock', 'pixel');
    await handleArticleBatch(otherBoard.batch, otherBoard.env);
    expect(otherBoard.queued).toHaveLength(1);
    expect(otherBoard.queued[0]?.payload.priceText).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
