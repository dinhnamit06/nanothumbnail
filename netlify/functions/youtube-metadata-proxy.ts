import type { Handler, HandlerEvent } from '@netlify/functions';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function decodeJsonEscaped(value: string): string {
  try {
    return JSON.parse(`"${value}"`);
  } catch {
    return value;
  }
}

function sanitizeText(value: string, maxLength: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function extractShortDescription(html: string): string {
  const match = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
  if (!match) return '';
  return sanitizeText(decodeJsonEscaped(match[1]), 900);
}

function extractOgTitle(html: string): string {
  const og = html.match(/<meta property="og:title" content="([^"]*)"/i);
  if (og?.[1]) return sanitizeText(decodeHtmlEntities(og[1]), 180);

  const title = html.match(/<title>([^<]*)<\/title>/i);
  if (title?.[1]) {
    return sanitizeText(decodeHtmlEntities(title[1].replace(/\s*-\s*YouTube$/i, '')), 180);
  }
  return '';
}

function extractKeywords(html: string): string[] {
  const block = html.match(/"keywords":\[(.*?)\]/);
  if (!block?.[1]) return [];

  const result: string[] = [];
  const regex = /"((?:\\.|[^"\\])*)"/g;
  let current: RegExpExecArray | null = regex.exec(block[1]);
  while (current) {
    const decoded = sanitizeText(decodeJsonEscaped(current[1]), 40);
    if (decoded) result.push(decoded);
    if (result.length >= 12) break;
    current = regex.exec(block[1]);
  }

  return result;
}

async function fetchOembedTitle(videoId: string): Promise<string> {
  try {
    const response = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`
    );
    if (!response.ok) return '';
    const data = await response.json() as { title?: string };
    return sanitizeText(data.title || '', 180);
  } catch {
    return '';
  }
}

export const handler: Handler = async (event: HandlerEvent) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }

  const videoId = event.queryStringParameters?.videoId;
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return {
      statusCode: 400,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'Missing or invalid videoId parameter' }),
    };
  }

  try {
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}&hl=en`;
    const [watchResponse, oembedTitle] = await Promise.all([
      fetch(watchUrl, {
        headers: {
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': 'Mozilla/5.0 (compatible; NanoThumbnail/1.0)',
        },
      }),
      fetchOembedTitle(videoId),
    ]);

    if (!watchResponse.ok) {
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({ error: `Unable to fetch YouTube page (${watchResponse.status})` }),
      };
    }

    const html = await watchResponse.text();
    const title = extractOgTitle(html) || oembedTitle;
    const description = extractShortDescription(html);
    const tags = extractKeywords(html);

    return {
      statusCode: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        tags,
      }),
    };
  } catch (error) {
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({
        error: 'Failed to fetch metadata',
        details: String(error),
      }),
    };
  }
};
