import { assertSyncTarget, issueLinkRouteRequired, t3ThreadRouteRequired, TodoDomainError } from './errors.ts';
import { createT3ThreadFinder } from './t3-lookup.ts';
import { notConnected } from './t3-snooze.ts';

export { assertSyncTarget };

function requireDependency(value, name) {
  if (!value) throw new TypeError(`createTodoCommands requires ${name}`);
  return value;
}

function cleanSyncTarget(input) {
  assertSyncTarget(input.syncTarget);
  const { syncTarget: _ignored, ...todo } = input;
  return todo;
}

export function createTodoCommands({
  service,
  maintenance,
  t3Finder = createT3ThreadFinder(),
  t3Snooze = null,
  t3SnoozePresets = () => null,
}: { service?: any; maintenance?: any; t3Finder?: any; t3Snooze?: any; t3SnoozePresets?: () => unknown[] | null } = {}) {
  requireDependency(service, 'service');
  requireDependency(maintenance, 'maintenance');

  return {
    create: async (input: Record<string, any> = {}, context?) => service.create(cleanSyncTarget(input), context),
    followUp: async (id, input: Record<string, any> = {}, context?) => service.followUp(id, cleanSyncTarget(input), context),
    async update(id, patch: Record<string, any> = {}, context?) {
      // A syncTarget is checked (and refused) before the patch is validated, so it is
      // named for what it is rather than as an unknown field, and nothing is written.
      if (patch && typeof patch === 'object' && Object.hasOwn(patch, 'syncTarget')) {
        return service.update(id, cleanSyncTarget(patch), context);
      }
      return service.update(id, patch, context);
    },
    move: (id, status, context?, options?) => service.move(id, status, context, options),
    close: (id, context?) => service.complete(id, context),
    archive: (id, context?) => service.archive(id, context),
    unarchive: (id, context?) => service.unarchive(id, context),
    softDelete: (id, context?) => service.softDelete(id, context),
    restore: (id, context?) => service.restore(id, context),
    purge: input => maintenance.purgeDeleted(input),
    addNote: async (id, body, context?) => service.addNote(id, body, context),
    linkRelated: (leftId, rightId, context?) => service.linkRelated(leftId, rightId, context),
    unlinkRelated: (leftId, rightId, context?) => service.unlinkRelated(leftId, rightId, context),
    reorder: input => service.reorder(input),
    bulk: async input => service.bulk(input),
    // GitHub links go through setIssueLink, which validates the URL and keeps one per task;
    // T3 Code threads through linkT3Thread, which validates the ids.
    attachExternalLink: (id, link, context?) => {
      const connector = String(link?.connector ?? '').trim().toLowerCase();
      if (connector === 'github') throw issueLinkRouteRequired();
      if (connector === 't3code') throw t3ThreadRouteRequired();
      return service.attachExternalLink(id, link, context);
    },
    // A link left by the retired connectors (or an issue link) is removed locally like any other.
    detachExternalLink: (id, connector, context?) => service.detachExternalLink(id, connector, context),
    // Sharing is gone. A target that once existed is refused with its own reason
    // (assertSyncTarget); anything else, `local` included, is not a share target.
    async share(_id, target) {
      assertSyncTarget(target);
      throw new TodoDomainError('INVALID_SYNC_TARGET', 'There is nothing to share a task to: tasks stay in Totem.', {
        details: { target: target ?? null },
      });
    },
    // Nothing syncs a task any more, so a refresh is a re-read.
    refresh: async id => service.get(id),
    setIssueLink: (id, url, context?) => service.setIssueLink(id, url, context),
    // A bare thread id is found on its machine, and a missing title read from T3 Code,
    // before anything is written (todos/t3-lookup.ts).
    linkT3Thread: async (id, input, context?) => service.linkT3Thread(id, await t3Finder.complete(input), context),
    unlinkT3Thread: (id, which, context?) => service.unlinkT3Thread(id, which, context),
    // The link picker's list: T3 Code's threads by title, on every machine it reaches.
    searchT3Threads: (query) => t3Finder.listThreads(query),
    // T3 Code's own Snooze options for a thread's snooze menu, or null (todos/t3-snooze-presets.ts).
    t3SnoozePresets: () => ({ presets: t3SnoozePresets() }),
    // Snoozed (or woken) here first, then told to T3 Code (todos/t3-snooze.ts): `t3` says
    // whether it heard; when it did not, the next sync tells it again.
    async snoozeT3Thread(id, linkId, until, context?) {
      const { todo, thread } = service.snoozeT3Thread(id, linkId, until, context);
      const t3 = t3Snooze ? await t3Snooze.sendSoon(thread) : notConnected();
      // Read again: the task may have been edited while T3 Code was asked (up to 8 s).
      let fresh = todo;
      try { fresh = service.get(id); } catch { /* deleted meanwhile: the snooze's own copy */ }
      return { todo: fresh, t3 };
    },
    /** Take T3 Code's snoozes into Totem; throttled, never throws. */
    syncT3Snoozes: (options?) => (t3Snooze ? t3Snooze.sync(options) : Promise.resolve(0)),
    getPreferences: () => service.getPreferences(),
    listVentureTags: () => service.listVentureTags(),
    saveVentureTags: (tags, context?) => service.saveVentureTags(tags, context),
    updatePreferences: (patch, context?) => service.updatePreferences(patch, context),
  };
}
