// Meta Graph API client for the platform's Facebook Page.
//   publishPagePost  POST /{page-id}/feed       needs pages_manage_posts
//   getPostStats     GET  /{post-id}?fields=... needs pages_read_engagement,
//                                               pages_read_user_content, read_insights
// Works in development mode without App Review, because the token belongs to an admin of the
// app and the Page is our own. Posting to other people's Pages would need Advanced Access.
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

// Graph API error codes: https://developers.facebook.com/docs/graph-api/guides/error-handling
const AUTH_ERRORS = new Set([102, 190]); // token invalid / expired / revoked
const PERMISSION_ERRORS = new Set([10, 200, 210]); // permission missing
const RATE_LIMIT_ERRORS = new Set([4, 17, 32, 613]); // app / user / page throttled

export function isMetaConfigured() {
  return Boolean(env.meta.pageId && env.meta.pageToken);
}

function assertConfigured() {
  if (!isMetaConfigured()) {
    throw new ApiError(503, 'Facebook Page integration is not configured (META_PAGE_ID / META_PAGE_TOKEN)', {
      code: 'META_NOT_CONFIGURED',
    });
  }
}

/** Turns a Graph API error body into an ApiError the client can act on. */
function toApiError(status, error = {}) {
  const meta = { metaCode: error.code, metaSubcode: error.error_subcode, fbtraceId: error.fbtrace_id };
  if (AUTH_ERRORS.has(error.code)) {
    return new ApiError(503, 'The Facebook Page token is invalid or expired. Generate a new one.', {
      code: 'META_AUTH_ERROR',
      details: meta,
    });
  }
  if (PERMISSION_ERRORS.has(error.code)) {
    return new ApiError(503, `Facebook permission missing: ${error.message}`, { code: 'META_PERMISSION_ERROR', details: meta });
  }
  if (RATE_LIMIT_ERRORS.has(error.code) || status === 429) {
    return new ApiError(429, 'Facebook is rate limiting requests. Try again in a few minutes.', {
      code: 'META_RATE_LIMITED',
      details: meta,
    });
  }
  return new ApiError(502, `Facebook rejected the request: ${error.message ?? `HTTP ${status}`}`, {
    code: 'META_API_ERROR',
    details: meta,
  });
}

/**
 * One Graph API call. The token goes in the Authorization header, never in the URL,
 * so it can't end up in logs or error messages.
 */
async function graph(method, path, params = {}) {
  assertConfigured();
  const url = new URL(`/${env.meta.graphVersion}/${path}`, env.meta.graphBaseUrl);
  const init = {
    method,
    headers: { Authorization: `Bearer ${env.meta.pageToken}` },
    signal: AbortSignal.timeout(env.meta.timeoutMs),
  };
  if (method === 'GET') {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  } else {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(params).toString();
  }

  let response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    const timedOut = err.name === 'TimeoutError';
    throw new ApiError(502, timedOut ? 'Facebook did not respond in time' : 'Could not reach Facebook', {
      code: timedOut ? 'META_TIMEOUT' : 'META_UNREACHABLE',
    });
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) throw toApiError(response.status, body.error);
  return body;
}

/** Publishes a text post (with an optional link preview) to the Page. Returns { id, permalinkUrl }. */
export async function publishPagePost({ message, link }) {
  const params = { message };
  if (link) params.link = link;
  const { id } = await graph('POST', `${env.meta.pageId}/feed`, params);

  // The permalink is only available after publishing. Not critical, so don't fail the post over it.
  let permalinkUrl = null;
  try {
    ({ permalink_url: permalinkUrl = null } = await graph('GET', id, { fields: 'permalink_url' }));
  } catch {
    /* keep null */
  }
  return { id, permalinkUrl };
}

/**
 * Replaces the text of a post the Page published (POST /{post-id} with a new message).
 * Same permission as publishing (pages_manage_posts). The link preview can't be changed.
 */
export async function editPagePost(postId, message) {
  await graph('POST', postId, { message });
}

const STATS_FIELDS = [
  'permalink_url',
  'reactions.summary(total_count).limit(0)', // counts only, not the list of people
  'comments.summary(total_count).limit(0)',
  'shares',
  'insights.metric(post_media_view)', // "views": replaced impressions in 2025-26
].join(',');

/** Live engagement for one post. */
export async function getPostStats(postId) {
  const p = await graph('GET', postId, { fields: STATS_FIELDS });
  const views = p.insights?.data?.find((m) => m.name === 'post_media_view')?.values?.[0]?.value;
  return {
    permalinkUrl: p.permalink_url ?? null,
    reactions: p.reactions?.summary?.total_count ?? 0,
    comments: p.comments?.summary?.total_count ?? 0,
    shares: p.shares?.count ?? 0,
    views: typeof views === 'number' ? views : null, // null = Meta has no figure yet
  };
}
