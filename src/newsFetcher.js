import { withRetry } from './utils.js';

/**
 * Decodes common XML/HTML entities and strips HTML tags from RSS text.
 *
 * @param {string} raw - Raw XML/HTML string.
 * @returns {string} Clean plain text.
 */
function cleanXmlText(raw) {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts the inner text of the first matching XML tag inside an item block.
 *
 * @param {string} block - XML fragment for a single RSS <item>.
 * @param {string} tagName - Tag name to extract.
 * @returns {string} Cleaned text value.
 */
function extractTag(block, tagName) {
  const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = block.match(regex);
  return match ? cleanXmlText(match[1]) : '';
}

/**
 * Parses RSS 2.0 XML into structured news items.
 *
 * @param {string} xml - Raw RSS XML string.
 * @param {number} [maxItems=25] - Maximum number of items to return.
 * @returns {Array<{ title: string, link: string, pubDate: string, source: string, description: string }>}
 */
export function parseRssItems(xml, maxItems = 25) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match;

  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const title = extractTag(block, 'title');
    if (!title) continue;

    items.push({
      title,
      link: extractTag(block, 'link'),
      pubDate: extractTag(block, 'pubDate'),
      source: extractTag(block, 'source'),
      description: extractTag(block, 'description'),
    });
  }

  return items;
}

/**
 * Extracts deduplicated web source citations from Gemini grounding metadata.
 *
 * @param {object} response - Gemini generateContent response.
 * @returns {Array<{ title: string, url: string }>} Extracted source links.
 */
export function extractGroundingSources(response) {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];

  const seen = new Set();
  const sources = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      title: chunk?.web?.title || uri,
      url: uri,
    });
  }
  return sources;
}

/**
 * Builds a Google News RSS query string, converting plain space-separated hints into OR terms.
 *
 * @param {object} section - Section configuration.
 * @param {string} windowSpec - Time window filter (e.g. 'when:2d' or 'when:7d').
 * @returns {string} Google News query string.
 */
function buildRssQuery(section, windowSpec) {
  const rawHint = String(section.searchQueryHint || section.name).trim();
  const baseQuery = /\bOR\b/.test(rawHint)
    ? `(${rawHint})`
    : `(${rawHint.split(/\s+/).filter((w) => w.length > 2).slice(0, 8).join(' OR ')})`;
  return `${baseQuery} ${windowSpec}`;
}

/**
 * Fetches and parses an RSS feed URL.
 *
 * @param {string} query - Google News search query.
 * @param {number} maxItems - Maximum RSS items to parse.
 * @param {string} label - Retry log label.
 * @returns {Promise<Array<object>>} Parsed RSS items.
 */
async function fetchRssFeedItems(query, maxItems, label) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`;
  const xml = await withRetry(
    async () => {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'CurrentAffairsAutoTestMaker/1.0',
        },
      });
      if (!res.ok) {
        const err = new Error(`RSS fetch failed with HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.text();
    },
    { label }
  );
  return parseRssItems(xml, maxItems);
}

/**
 * Fetches today's real-time current affairs headlines for a section via Google News RSS (no Gemini quota cost).
 *
 * @param {object} params - Fetch parameters.
 * @param {object} params.section - Section configuration.
 * @param {{ isoDate: string, displayDate: string }} params.dateInfo - Target date info.
 * @returns {Promise<{ sectionId: string, brief: string, sources: Array<{ title: string, url: string }> }>}
 */
async function fetchSectionNewsFromRss({ section, dateInfo }) {
  const maxItems = Math.max(15, section.questionCount * 2);
  let items = await fetchRssFeedItems(
    buildRssQuery(section, 'when:2d'),
    maxItems,
    `rss-fetch:${section.id}:2d`
  );

  if (items.length < 5) {
    const broaderItems = await fetchRssFeedItems(
      buildRssQuery(section, 'when:7d'),
      maxItems,
      `rss-fetch:${section.id}:7d`
    );
    const seenTitles = new Set(items.map((i) => i.title));
    for (const item of broaderItems) {
      if (!seenTitles.has(item.title)) {
        items.push(item);
        seenTitles.add(item.title);
      }
    }
  }

  if (items.length === 0) {
    throw new Error(`No recent RSS news items found for section "${section.name}".`);
  }

  const lines = [
    `Date: ${dateInfo.displayDate} (${dateInfo.isoDate})`,
    `Category: ${section.name}`,
    '',
  ];
  const sources = [];

  items.forEach((item, idx) => {
    const meta = [item.source, item.pubDate].filter(Boolean).join(' | ');
    const summary = item.description && item.description !== item.title ? ` — ${item.description}` : '';
    lines.push(`${idx + 1}. ${item.title}${meta ? ` (${meta})` : ''}${summary}`);
    if (item.link) {
      sources.push({ title: item.title, url: item.link });
    }
  });

  return {
    sectionId: section.id,
    brief: lines.join('\n'),
    sources,
  };
}

/**
 * Fetches today's grounded current affairs news brief for a single test section using Gemini Google Search.
 *
 * @param {object} params - Fetch parameters.
 * @returns {Promise<{ sectionId: string, brief: string, sources: Array<{ title: string, url: string }> }>}
 */
async function fetchSectionNewsFromGemini({ ai, model, section, dateInfo, regionFocus, examLevel }) {
  const minStories = Math.max(12, section.questionCount);
  const prompt = [
    `You are a competitive exam current affairs researcher (${examLevel}).`,
    `Today's date is ${dateInfo.displayDate} (${dateInfo.isoDate}).`,
    `Use Google Search to find the latest verified current affairs news from today (${dateInfo.isoDate}) and the past 24-48 hours.`,
    `Category: "${section.name}"`,
    `Focus Area: ${regionFocus}`,
    `Search Topics: ${section.searchQueryHint || section.name}`,
    '',
    `Compile at least ${minStories} distinct, factual news briefs for this category.`,
    'For each news item, include exact names of people, organizations, schemes, summits, reports, rankings, numbers/amounts, dates, and locations.',
    'Do not include unverified rumors or old news from previous months unless there is a major new update today.',
  ].join('\n');

  const response = await withRetry(
    () =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
          temperature: 0.2,
        },
      }),
    { label: `news-fetch:${section.id}` }
  );

  const brief = (response?.text || '').trim();
  if (!brief) {
    throw new Error(`Empty news brief returned for section "${section.name}".`);
  }

  return {
    sectionId: section.id,
    brief,
    sources: extractGroundingSources(response),
  };
}

/**
 * Fetches today's current affairs news across all configured test sections.
 * Uses Google News RSS by default (zero Gemini quota cost), or Gemini Search Grounding
 * if config.useGeminiSearch is true (with automatic fallback to RSS on quota errors).
 *
 * @param {object} params - Parameters.
 * @param {import('@google/genai').GoogleGenAI} params.ai - Initialized Gemini client.
 * @param {object} params.config - Loaded application config.
 * @param {{ isoDate: string, displayDate: string }} params.dateInfo - Target date info.
 * @returns {Promise<{ date: string, displayDate: string, sectionBriefs: Record<string, string>, sources: Array<{ title: string, url: string }> }>}
 */
export async function fetchDailyCurrentAffairs({ ai, config, dateInfo }) {
  const sectionBriefs = {};
  const sourceMap = new Map();
  let allowGeminiSearch = Boolean(config.useGeminiSearch);

  for (const section of config.structure.sections) {
    let result;
    if (allowGeminiSearch) {
      console.log(`[news] Searching Gemini Google Search for: ${section.name}...`);
      try {
        result = await fetchSectionNewsFromGemini({
          ai,
          model: config.model,
          section,
          dateInfo,
          regionFocus: config.structure.regionFocus,
          examLevel: config.examLevel,
        });
      } catch (err) {
        console.warn(
          `[news] Gemini Search Grounding unavailable (${err.message}). Falling back to Google News RSS...`
        );
        allowGeminiSearch = false;
        result = await fetchSectionNewsFromRss({ section, dateInfo });
      }
    } else {
      console.log(`[news] Fetching Google News RSS for: ${section.name}...`);
      result = await fetchSectionNewsFromRss({ section, dateInfo });
    }

    sectionBriefs[result.sectionId] = result.brief;
    for (const src of result.sources) {
      if (!sourceMap.has(src.url)) {
        sourceMap.set(src.url, src);
      }
    }
    console.log(
      `[news] Collected brief for "${section.name}" (${result.sources.length} news items).`
    );
  }

  return {
    date: dateInfo.isoDate,
    displayDate: dateInfo.displayDate,
    sectionBriefs,
    sources: Array.from(sourceMap.values()),
  };
}
