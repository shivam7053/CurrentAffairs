/**
 * Shared utility helpers for date formatting, retries, batching, and text normalization.
 */

/**
 * Formats a Date into ISO YYYY-MM-DD and a human-readable date string in the given timezone.
 *
 * @param {Date} [date=new Date()] - Target date object.
 * @param {string} [timeZone='Asia/Kolkata'] - IANA timezone name.
 * @returns {{ isoDate: string, displayDate: string }} Formatted date strings.
 */
export function formatDateForTimezone(date = new Date(), timeZone = 'Asia/Kolkata') {
  const partsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const isoDate = partsFormatter.format(date);

  const displayFormatter = new Intl.DateTimeFormat('en-IN', {
    timeZone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const displayDate = displayFormatter.format(date);

  return { isoDate, displayDate };
}

/**
 * Normalizes question text for duplicate detection.
 *
 * @param {string} text - Raw question string.
 * @returns {string} Lowercased, alphanumeric-only normalized text.
 */
export function normalizeQuestionText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Splits a target count into batches no larger than maxBatchSize.
 *
 * @param {number} total - Total items needed.
 * @param {number} maxBatchSize - Maximum items per batch.
 * @returns {number[]} Array of batch counts summing to total.
 */
export function splitIntoBatches(total, maxBatchSize) {
  if (!Number.isInteger(total) || total <= 0) {
    throw new Error(`Invalid total count: ${total}`);
  }
  if (!Number.isInteger(maxBatchSize) || maxBatchSize <= 0) {
    throw new Error(`Invalid maxBatchSize: ${maxBatchSize}`);
  }

  const batches = [];
  let remaining = total;
  while (remaining > 0) {
    const current = Math.min(remaining, maxBatchSize);
    batches.push(current);
    remaining -= current;
  }
  return batches;
}

/**
 * Sleeps for the specified number of milliseconds.
 *
 * @param {number} ms - Milliseconds to wait.
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Determines whether an API error is transient and safe to retry.
 *
 * @param {unknown} error - Thrown error object.
 * @returns {boolean} True if retryable.
 */
function isRetryableError(error) {
  if (!error || typeof error !== 'object') return false;
  const status = error.status ?? error.code ?? error?.error?.code;
  if ([429, 500, 502, 503, 504].includes(Number(status))) {
    return true;
  }
  const message = String(error.message || '').toLowerCase();
  return (
    message.includes('rate limit') ||
    message.includes('quota') ||
    message.includes('temporarily unavailable') ||
    message.includes('timeout') ||
    message.includes('econnreset') ||
    message.includes('fetch failed')
  );
}

/**
 * Executes an async operation with exponential backoff retries on transient failures.
 *
 * @template T
 * @param {() => Promise<T>} fn - Async function to execute.
 * @param {object} [options] - Retry options.
 * @param {number} [options.maxRetries=3] - Maximum retry attempts after initial try.
 * @param {number} [options.baseDelayMs=2000] - Initial delay in milliseconds.
 * @param {string} [options.label='operation'] - Descriptive label for logs.
 * @returns {Promise<T>} Result of fn().
 */
export async function withRetry(fn, { maxRetries = 3, baseDelayMs = 2000, label = 'operation' } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === maxRetries || !isRetryableError(error)) {
        throw error;
      }
      const jitter = Math.floor(Math.random() * 500);
      const delayMs = baseDelayMs * Math.pow(2, attempt) + jitter;
      console.warn(
        `[retry] ${label} failed (attempt ${attempt + 1}/${maxRetries + 1}): ${error.message}. Retrying in ${delayMs}ms...`
      );
      await sleep(delayMs);
    }
  }
  throw lastError;
}
