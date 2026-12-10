import { TodoDomainError } from './errors.ts';

// T3 Code threads linked to a task: work on it that happened in T3 Code rather than in a
// Totem chat. Only a pointer (environment id, thread id, the title it had when linked);
// Totem reads nothing from T3 Code to show it.
//
// T3 Code opens a thread from three kinds of link (pingdotgg/t3code,
// packages/shared/src/threadLinks.ts and promptLinks.ts):
//   t3code://threads/<env>/<thread>          its desktop app (macOS, Windows, Linux) and its
//                                            phone app register the scheme
//   https://app.t3.codes/threads/<env>/<thread>
//                                            what "Copy link" gives; a universal link that
//                                            opens the phone app, and on a computer a page
//                                            offering the desktop app or the web
//   t3-thread://v2/<env>/<thread>            the form its own messages carry
// Its thread menu copies the hosted link as Copy → Thread, and the bare id as Copy → Thread ID.
// A bare id names no machine, so it is looked up through the T3 Code connection
// (todos/t3-lookup.ts) before it gets here.
// The hosted link escapes every character a sentence could end with, so a period
// that follows one is never read as part of an id; ids here are written the same way.

export const T3_CONNECTOR = 't3code';
export const T3_HOSTED_ORIGIN = 'https://app.t3.codes';
/** At most this many threads on one task. */
export const MAX_T3_THREADS = 20;
const MAX_INPUT = 2000;
const MAX_TITLE = 200;
// T3 Code's ids are UUIDs for the owner's own threads (its schema allows any trimmed string);
// the threads it starts for an agent hold `:` and percent escapes of their own
// (`thread:delegated-task:command%3Amcp…`). Anything that would read as path, or needs
// more than escaping to sit in one, is refused.
const ID = /^[A-Za-z0-9._~:@+%-]{1,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_SCHEME = /^t3code(?:-[a-z]+)?:$/;

/** Where the owner gets something to paste, in T3 Code's own words (its thread menu). */
export const PASTE_HINT = 'In T3 Code, open the thread\'s menu and use Copy → Thread ID (or Copy → Thread for its link).';

function invalid(message, details: Record<string, any> = {}) {
  return new TodoDomainError('INVALID_T3_THREAD_LINK', message, { details });
}

const segment = (id) => encodeURIComponent(id).replace(
  /[.!~*'()]/g,
  (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
);

/** The links that open a thread: `appUrl` in T3 Code's apps, `webUrl` anywhere (it offers the apps). */
export function t3ThreadUrls(environmentId, threadId) {
  const path = `${segment(environmentId)}/${segment(threadId)}`;
  return {
    appUrl: `t3code://threads/${path}`,
    webUrl: `${T3_HOSTED_ORIGIN}/threads/${path}`,
  };
}

const okId = (value) => typeof value === 'string' && ID.test(value) && !/^\.+$/.test(value);

function decoded(part) {
  try { return decodeURIComponent(part); } catch { return null; }
}

/**
 * `{ environmentId, threadId }` for a path of exactly two segments, or null. Web and app links
 * escape the ids (T3 Code's router decodes them once); `t3-thread://` links carry them as
 * written, so those are taken as they are.
 */
function pair(path, { decode = true }: Record<string, any> = {}) {
  const parts = path.replace(/^\/+/, '').replace(/\/+$/, '').split('/');
  if (parts.length !== 2) return null;
  const [environmentId, threadId] = decode ? parts.map(decoded) : parts;
  return okId(environmentId) && okId(threadId) ? { environmentId, threadId } : null;
}

const bothUuids = (found) => Boolean(found && UUID.test(found.environmentId) && UUID.test(found.threadId));

/**
 * The thread a link names, or null. Takes T3 Code's three link forms; the hosted web app's
 * own address (`https://app.t3.codes/<env>/<thread>`) and a self-hosted T3 Code web page
 * (`http(s)://<host>/<env>/<thread>` or `/threads/<env>/<thread>`) only when both ids are
 * UUIDs, so a settings page or an unrelated two-part URL is not mistaken for a thread.
 */
export function parseT3ThreadHref(href) {
  if (typeof href !== 'string' || href.length > MAX_INPUT) return null;
  let url;
  try { url = new URL(href.trim()); } catch { return null; }
  if (APP_SCHEME.test(url.protocol)) {
    return url.host === 'threads' ? pair(url.pathname) : null;
  }
  if (url.protocol === 't3-thread:') {
    return url.host === 'v2' ? pair(url.pathname, { decode: false }) : null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  const hosted = url.protocol === 'https:' && url.host.toLowerCase() === 'app.t3.codes';
  if (url.pathname.startsWith('/threads/')) {
    // What Copy link gives: on app.t3.codes any ids, which it escapes itself.
    const found = pair(url.pathname.slice('/threads'.length));
    return hosted || bothUuids(found) ? found : null;
  }
  const found = pair(url.pathname);
  return bothUuids(found) ? found : null;
}

// What "Copy link" in T3 Code gives is Markdown: `[Thread title](https://app.t3.codes/threads/…)`.
const MARKDOWN_LINK = /^\[((?:\\.|[^\\\]\n])*)\]\(\s*<?([^\s<>()]+)>?\s*\)$/;
const AUTOLINK = /^<([^\s<>]+)>$/;

/** Plain words for a title: no control or invisible characters, one line, at most 200 characters. */
export function cleanT3Title(value) {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/\\([[\]\\])/g, '$1')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text;
}

/**
 * What the owner pasted (a link, or the Markdown link T3 Code copies) as
 * `{ environmentId, threadId, title }`. `title` is the Markdown label, or ''.
 */
export function parseT3ThreadInput(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw invalid(PASTE_HINT);
  }
  const text = value.trim();
  if (text.length > MAX_INPUT) throw invalid('That link is too long to be a T3 Code thread link.');
  const markdown = MARKDOWN_LINK.exec(text);
  const href = markdown ? markdown[2] : (AUTOLINK.exec(text)?.[1] ?? text);
  const found = parseT3ThreadHref(href);
  if (!found) {
    throw invalid(`That is not a T3 Code thread link or ID. ${PASTE_HINT}`);
  }
  return { ...found, title: markdown ? cleanT3Title(markdown[1]) : '' };
}

/** A bare thread id (T3 Code's Copy → Thread ID), or null for a link or anything that is not one. */
export function bareT3ThreadId(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length > MAX_INPUT || parseT3ThreadHref(text)) return null;
  return okId(text) ? text : null;
}

/**
 * A caller that named a thread by its id alone (a pasted bare id, or `threadId` without
 * `environmentId`), which needs a lookup to find its machine: `{ threadId, title }`.
 * Null when the input names the machine too, or is not a thread at all
 * (resolveT3ThreadInput then says why).
 */
export function t3ThreadIdOnly(input: Record<string, any> = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (input.title != null && typeof input.title !== 'string') return null;
  const hasLink = typeof input.link === 'string' && input.link.trim() !== '';
  const hasEnv = input.environmentId != null && input.environmentId !== '';
  let threadId = null;
  if (hasLink && input.threadId == null && !hasEnv) threadId = bareT3ThreadId(input.link);
  else if (!hasLink && !hasEnv && typeof input.threadId === 'string') threadId = bareT3ThreadId(input.threadId);
  return threadId ? { threadId, title: cleanT3Title(input.title ?? '') } : null;
}

/**
 * The thread a caller named: `link` (pasted text), or `environmentId` and `threadId`.
 * `title`, when given, wins over a Markdown label.
 */
export function resolveT3ThreadInput(input: Record<string, any> = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('Body must be { "link": string, "title"?: string }.');
  }
  const hasLink = typeof input.link === 'string' && input.link.trim() !== '';
  const hasIds = input.environmentId != null || input.threadId != null;
  if (hasLink && hasIds) throw invalid('Pass a link, or environmentId and threadId, not both.');
  let found;
  if (hasLink) found = parseT3ThreadInput(input.link);
  else {
    const environmentId = typeof input.environmentId === 'string' ? input.environmentId.trim() : '';
    const threadId = typeof input.threadId === 'string' ? input.threadId.trim() : '';
    if (!okId(environmentId) || !okId(threadId)) {
      throw invalid('Pass a T3 Code thread link, or its threadId (and environmentId when known).');
    }
    found = { environmentId, threadId, title: '' };
  }
  if (input.title != null && typeof input.title !== 'string') throw invalid('title must be a string.');
  const title = cleanT3Title(input.title ?? '') || found.title;
  return { environmentId: found.environmentId, threadId: found.threadId, title };
}

/** The stored row's external id: unique per task, so two tasks may link one thread. */
export const t3ExternalId = (environmentId, threadId, todoId) => `${environmentId}/${threadId}@${todoId}`;

/** A stored row as the task's `t3Threads` entry, or null when it does not read as one. */
export function t3ThreadFromLink(link) {
  const snapshot = link?.sourceSnapshot;
  const environmentId = snapshot?.environmentId;
  const threadId = snapshot?.threadId;
  if (!okId(environmentId) || !okId(threadId)) return null;
  return {
    id: link.id,
    environmentId,
    threadId,
    title: cleanT3Title(snapshot.title ?? ''),
    ...t3ThreadUrls(environmentId, threadId),
    linkedAt: link.createdAt,
    snoozedUntil: t3SnoozeOf(snapshot),
  };
}

/**
 * When the thread wakes, as stored on its link (todos/t3-snooze.ts), or null. Stored as
 * set, past or not: a client compares it with its own clock, as it does a chat's.
 */
export function t3SnoozeOf(snapshot) {
  const until = snapshot?.snoozedUntil;
  return typeof until === 'string' && Number.isFinite(Date.parse(until)) ? new Date(until).toISOString() : null;
}
