import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DispatchEvent, Env } from '../src/env';
import { sendTelegram } from '../src/channels/telegram';

afterEach(() => {
  vi.unstubAllGlobals();
});

function event(priceText?: string): DispatchEvent {
  return {
    type: 'notify',
    userId: 'u1',
    channel: 'telegram',
    externalId: '123',
    payload: {
      board: 'mobilesales',
      articleId: 'M.1796552347.A.D2A',
      title: '[賣] Pixel 9',
      author: 'seller',
      url: 'https://www.ptt.cc/bbs/mobilesales/M.1796552347.A.D2A.html',
      matchReasons: ['keyword:Pixel'],
      ...(priceText ? { priceText } : {}),
    },
  };
}

describe('Telegram price alert', () => {
  it('adds only a price line and retains the direct URL with previews disabled', async () => {
    const fetcher = vi.fn(async (_input: unknown, _init?: { body?: string }) => ({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 1 } }),
    }));
    vi.stubGlobal('fetch', fetcher);

    await sendTelegram({ TELEGRAM_BOT_TOKEN: 'fake-token' } as Env, event('NT$25,000'));

    const body = JSON.parse(fetcher.mock.calls[0]?.[1]?.body ?? '{}') as {
      text: string;
      link_preview_options?: { is_disabled?: boolean };
      reply_markup?: unknown;
    };
    expect(body.text).toContain('💰 NT$25,000');
    expect(body.text).toContain('https://www.ptt.cc/bbs/mobilesales/M.1796552347.A.D2A.html');
    expect(body.link_preview_options).toEqual({ is_disabled: true });
    expect(body.reply_markup).toBeUndefined();
  });

  it('preserves the original four-line message when price is unavailable', async () => {
    const fetcher = vi.fn(async (_input: unknown, _init?: { body?: string }) => ({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 1 } }),
    }));
    vi.stubGlobal('fetch', fetcher);

    await sendTelegram({ TELEGRAM_BOT_TOKEN: 'fake-token' } as Env, event());

    const body = JSON.parse(fetcher.mock.calls[0]?.[1]?.body ?? '{}') as { text: string };
    expect(body.text).not.toContain('💰');
    expect(body.text.split('\n')).toHaveLength(4);
  });
});
