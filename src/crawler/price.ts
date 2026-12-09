import type { Env } from '../env';

const MAX_HTML_LENGTH = 512_000;
const PRICE_LABEL = /^[ \t]*(?:\d{1,2}[.．、][ \t]*)?(?:欲售價格|欲徵價格|期望售價)[ \t]*[:：][ \t]*(.*)$/gm;
const MONEY = '(?:NTD?[ \\t]*\\$?|新[臺台]幣|[臺台]幣|\\$)';
const NUMBER = '(?:\\d{1,3}(?:,\\d{3})+|\\d{3,7})';
const PRICE = new RegExp(
  '^[ \\t]*(?:' + MONEY + '[ \\t]*)?(' + NUMBER + ')(?:[ \\t]*(?:-|－|~|～|至|到)[ \\t]*(?:' + MONEY + '[ \\t]*)?(' + NUMBER + '))?',
  'i',
);

/** Extract only a confident single sale/request price from a mobilesales article. */
export function parseMobileSalesPrice(html: string): string | undefined {
  const main = /<div\b[^>]*\bid=["']main-content["'][^>]*>/i.exec(html);
  if (!main) return undefined;

  let body = html.slice(main.index + main[0].length);
  const footer = body.search(/※[ \t]*發信站|<div\b[^>]*class=["'][^"']*\bpush\b/i);
  if (footer !== -1) body = body.slice(0, footer);

  const text = decodeHtml(body
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/\r\n?/g, '\n'));

  const fields = Array.from(text.matchAll(PRICE_LABEL));
  if (fields.length !== 1) return undefined;

  let value = (fields[0]?.[1] ?? '').trim();
  if (!value) {
    // Some posters put the price directly below its field label.
    const index = fields[0]?.index ?? 0;
    const remainder = text.slice(index + (fields[0]?.[0].length ?? 0));
    value = (remainder.split('\n').find((line) => line.trim()) ?? '').trim();
  }

  // If the price section continues onto following lines, avoid reporting only
  // the first amount of a multi-item post. Stop at the next template field.
  const field = fields[0];
  const following = text.slice((field?.index ?? 0) + (field?.[0].length ?? 0)).split('\n').slice(1);
  let skipValueLine = !(field?.[1] ?? '').trim();
  for (const line of following) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (skipValueLine) {
      skipValueLine = false;
      continue;
    }
    if (/^(?:\d{1,2}[.．、][ \t]*)?[^\s：:]{2,30}[：:]/.test(trimmed) ||
        /^--/.test(trimmed)) break;
    if (/(?:NTD?\s*\$?|新[臺台]幣|\$)\s*\d{3,7}|\b\d{4,7}\b/i.test(trimmed)) {
      return undefined;
    }
  }

  const match = PRICE.exec(value);
  if (!match) return undefined;
  const first = Number((match[1] ?? '').replace(/,/g, ''));
  const second = match[2] ? Number(match[2].replace(/,/g, '')) : undefined;
  if (!validAmount(first) || (second !== undefined && (!validAmount(second) || second < first))) {
    return undefined;
  }

  const tail = value.slice(match[0].length).trim().replace(/^元[ \t]*/, '');
  // Ambiguous prices (multiple items or changed price) are omitted.
  // Conditional meeting/pickup discounts are not shown in the notification.
  const hasAnotherAmount = /\d{1,3}(?:,\d{3})+|\d{4,}/.test(tail);
  const isConditionalDiscount = /(?:面交|自取)[^\n]{0,16}(?:折|減|[-−])\s*(?:NT\$?)?\s*\d{2,7}/.test(tail);
  if ((hasAnotherAmount && !isConditionalDiscount) || /^[A-Za-z0-9]/.test(tail)) {
    return undefined;
  }

  const formatted = 'NT$' + first.toLocaleString('en-US');
  if (second !== undefined) return formatted + '～' + second.toLocaleString('en-US');
  if (/^(?:以內|以下|內)/.test(tail)) return formatted + ' 以下';
  if (/^以上/.test(tail)) return formatted + ' 以上';
  return formatted;
}

export async function fetchMobileSalesPrice(env: Env, articleUrl: string): Promise<string | undefined> {
  // Never fetch arbitrary URLs arriving through a queue payload.
  let url: URL;
  try {
    url = new URL(articleUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'www.ptt.cc' ||
      url.port || url.search || url.hash ||
      !/^\/bbs\/mobilesales\/M\.[A-Za-z0-9.]+\.html$/.test(url.pathname)) {
    return undefined;
  }

  const response = await fetch(url.toString(), {
    headers: { 'User-Agent': env.USER_AGENT, Cookie: 'over18=1' },
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
    cf: { cacheTtl: 0, cacheEverything: false },
  });
  if (!response.ok) throw new Error('mobilesales price fetch HTTP ' + response.status);
  const html = await response.text();
  return html.length <= MAX_HTML_LENGTH ? parseMobileSalesPrice(html) : undefined;
}

function validAmount(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount >= 100 && amount <= 2_000_000;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}
