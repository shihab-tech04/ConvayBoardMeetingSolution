import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { convayAuth } from "../services/supabase/convayAuth";
import { bindEntityWorkspace, entityWorkspace } from "./entityRecordScope";
import { RegistryScopeError } from "../services/supabase/registryScope";

export interface EntityRecord {
  id: string;
  [key: string]: unknown;
}
export interface EntityRegistry<T extends { id: string }> {
  items: T[];
  add: (item: T) => boolean | Promise<boolean>;
  update: (id: string, patch: Partial<T>) => boolean | Promise<boolean>;
  remove: (id: string) => boolean | Promise<boolean>;
  getById: (id: string) => T | undefined;
  /** SQL revision from the authoritative registry, for multi-record transaction checks. */
  getRevision?: (id: string) => number | undefined;
  /** Lossless decimal-string or numeric revision for Studio C01-C06 big-integer revision contracts. */
  getRevisionDecimal?: (id: string) => string | number | undefined;
  loading?: boolean;
  error?: string | null;
  refresh?: () => Promise<void>;
}

interface Cache<T extends { id: string }> {
  items: T[];
  versions: Map<string, number>;
  decimalVersions: Map<string, string | number>;
  loaded: boolean;
  pending: Promise<void> | null;
  queue: Promise<void>;
  error: string | null;
}
const caches = new Map<string, Cache<EntityRecord>>();
// Invalidate queued registry operations and pending reads on account changes.
// A mutation queued by the prior account must not run under a new session.
let registrySessionEpoch = 0;
const NO_LEGACY_RECORDS = new Set(["bms.users", "bms.roles.canonical"]);
const fixtureMode = import.meta.env?.MODE === "test";

function store<T extends { id: string }>(key: string): Cache<T> {
  let item = caches.get(key);
  if (!item) {
    item = {
      items: [], versions: new Map(), decimalVersions: new Map(), loaded: false,
      pending: null, queue: Promise.resolve(), error: null,
    };
    caches.set(key, item);
  }
  return item as Cache<T>;
}
function signal(eventName: string) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(eventName));
}
export function clearEntityRegistryCache() {
  registrySessionEpoch += 1;
  for (const [, state] of caches) {
    state.items = []; state.versions.clear(); state.decimalVersions.clear(); state.loaded = false;
    state.error = null;
  }
  caches.clear();
  if (typeof window !== "undefined") window.dispatchEvent(new Event("convay:entity-cache-cleared"));
}

/**
 * Entity registry compatibility adapter.
 * Runtime: 49 allowlisted SQL-backed registries, no sample records or localStorage.
 * Unit-test mode: existing deterministic fixtures for legacy tests only.
 * All server writes are serialized per collection and revision-checked; failures
 * are surfaced to the user rather than silently saved in the browser.
 */
export function createEntityRegistry<T extends { id: string }>(
  storageKey: string,
  eventName: string,
  mockData: T[],
): () => EntityRegistry<T> {
  if (fixtureMode) {
    function read(): T[] {
      try { return JSON.parse(localStorage.getItem(storageKey) || "[]") as T[]; }
      catch { return []; }
    }
    function merge(custom: T[]) {
      const byId = new Map(custom.map(x => [x.id, x]));
      const oldIds = new Set(mockData.map(x => x.id));
      return [
        ...custom.filter(x => !oldIds.has(x.id)),
        ...mockData.map(x => byId.get(x.id) ?? x),
      ].map(x => bindEntityWorkspace(x, null));
    }
    function save(items: T[]) {
      localStorage.setItem(storageKey, JSON.stringify(items));
      signal(eventName);
    }
    return function useTestRegistry() {
      const [custom, setCustom] = useState(read);
      useEffect(() => {
        const update = () => setCustom(read());
        window.addEventListener("storage", update);
        window.addEventListener(eventName, update);
        return () => {
          window.removeEventListener("storage", update);
          window.removeEventListener(eventName, update);
        };
      }, []);
      const add = useCallback((item: T) => {
        const next = [item, ...read()];
        save(next); setCustom(next);
        return true;
      }, []);
      const update = useCallback((id: string, patch: Partial<T>) => {
        const target = merge(read()).find(x => x.id === id);
        if (!target) return false;
        const nextItem = { ...target, ...patch };
        const originals = read();
        const next = originals.some(x => x.id === id)
          ? originals.map(x => x.id === id ? nextItem : x)
          : [...originals, nextItem];
        save(next); setCustom(next);
        return true;
      }, []);
      const remove = useCallback((id: string) => {
        const next = read().filter(x => x.id !== id);
        save(next); setCustom(next);
        return true;
      }, []);
      const getById = useCallback((id: string) => merge(read()).find(x => x.id === id), []);
      const getRevision = useCallback((id: string) => {
        const found = merge(read()).find(x => x.id === id) as (T & { revision?: number | string }) | undefined;
        if (!found) return undefined;
        if (typeof found.revision === "number" && Number.isSafeInteger(found.revision)) return found.revision;
        return 1;
      }, []);
      const getRevisionDecimal = useCallback((id: string) => {
        const found = merge(read()).find(x => x.id === id) as (T & { revision?: number | string }) | undefined;
        if (!found) return undefined;
        if (typeof found.revision === "string" && found.revision.trim()) return found.revision.trim();
        if (typeof found.revision === "number" && Number.isSafeInteger(found.revision)) return String(found.revision);
        return "1";
      }, []);
      return { items: merge(custom), add, update, remove, getById, getRevision, getRevisionDecimal };
    };
  }

  const load = async (force = false) => {
    const state = store<T>(storageKey);
    const epoch = registrySessionEpoch;
    const isCurrent = () => epoch === registrySessionEpoch && caches.get(storageKey) === state;
    if (NO_LEGACY_RECORDS.has(storageKey)) {
      state.loaded = true;
      state.items = [];
      state.versions.clear();
      state.decimalVersions.clear();
      signal(eventName);
      return;
    }
    if (state.pending) return state.pending;
    if (state.loaded && !force) return;
    const promise = (async () => {
      try {
        const result = await convayAuth.registry<T>(storageKey, "list");
        if (!isCurrent()) return; // Old account's readback is obsolete.
        // Preserve authoritative SQL record_id over any stale payload.id and SQL modified time for Agenda Management.
        state.items = result.records.map((x) => {
          const canonicalId =
            typeof x.record_id === "string" && x.record_id.trim()
              ? x.record_id.trim()
              : x.payload.id;
          return bindEntityWorkspace({
            ...x.payload,
            id: canonicalId,
            ...(storageKey === "bms.agenda" && x.updated_at ? { updated_at: x.updated_at } : {}),
          }, x.tenant_id);
        });
        state.versions = new Map(
          result.records.map((x) => [
            typeof x.record_id === "string" && x.record_id.trim()
              ? x.record_id.trim()
              : x.payload.id,
            typeof x.revision === "number" ? x.revision : Number(x.revision),
          ]),
        );
        state.decimalVersions = new Map(
          result.records.map((x) => [
            typeof x.record_id === "string" && x.record_id.trim()
              ? x.record_id.trim()
              : x.payload.id,
            x.revision as string | number,
          ]),
        );
        state.loaded = true;
        state.error = null;
        signal(eventName);
      } catch (error) {
        if (!isCurrent()) return; // Do not show a prior account's error.
        if (error instanceof RegistryScopeError) {
          state.items = []; state.versions.clear(); state.decimalVersions.clear();
        }
        state.error = error instanceof Error ? error.message : "Records could not be loaded";
        state.loaded = false;
        signal(eventName);
        throw error;
      }
    })();
    state.pending = promise;
    try { await promise; } finally { if (state.pending === promise) state.pending = null; }
  };

  function mutate(action: "create" | "update" | "delete", item: T | { id: string }, patch?: Partial<T>) {
    const state = store<T>(storageKey);
    const epoch = registrySessionEpoch;
    const isCurrent = () => epoch === registrySessionEpoch && caches.get(storageKey) === state;
    if (NO_LEGACY_RECORDS.has(storageKey)) {
      toast.error("Use the authorized User, Role or Permission Management screen.");
      return Promise.resolve(false);
    }
    // Never update local state before the server acknowledges the write.
    // A single queue prevents overlapping writes from silently losing revisions.
    const queued = state.queue.then(async () => {
      // The queued operation may start after sign-out; do not use the next session.
      if (!isCurrent()) return false;
      if (!state.loaded) await load();
      if (!isCurrent()) return false;
      const previous = state.items.find(x => x.id === item.id);
      const revision = state.versions.get(item.id);
      if (action === "create" && previous) throw new Error("This record already exists");
      if (action !== "create" && (!previous || revision === undefined)) {
        throw new Error("Record not found. Refresh the page and try again.");
      }
      const full = action === "update" ? { ...previous!, ...patch, id: item.id } :
        action === "create" ? item as T : { id: item.id } as T;
      const expectedTenant = entityWorkspace(previous);
      const result = action === "create"
        ? await convayAuth.registry<T>(storageKey, action, full, revision)
        : await convayAuth.registry<T>(storageKey, action, full, revision, expectedTenant);
      if (action === "update") bindEntityWorkspace(full, entityWorkspace(previous));
      if (action === "create") bindEntityWorkspace(full, result.tenantId);
      // An already-sent network request can finish, but must never update the
      // following account's cached records or report an accepted UI mutation.
      if (!isCurrent()) return false;
      if (action === "delete") {
        state.items = state.items.filter(x => x.id !== item.id);
        state.versions.delete(item.id);
        state.decimalVersions.delete(item.id);
      } else {
        state.items = action === "create"
          ? [full, ...state.items] : state.items.map(x => x.id === item.id ? full : x);
        state.versions.set(item.id, typeof result.revision === "number" ? result.revision : Number(result.revision));
        state.decimalVersions.set(item.id, result.revision as string | number);
      }
      state.error = null;
      signal(eventName);
      return true;
    });
    const operation = queued.catch(error => {
      if (!isCurrent()) return false;
      state.error = error instanceof Error ? error.message : "Unable to save changes";
      toast.error(state.error);
      signal(eventName);
      void load(true).catch(() => undefined);
      return false;
    });
    state.queue = operation.then(() => undefined);
    return operation;
  }

  return function useServerRegistry(): EntityRegistry<T> {
    const [, rerender] = useState(0);
    useEffect(() => {
      let active = true;
      const sync = () => { if (active) rerender(x => x + 1); };
      window.addEventListener(eventName, sync);
      window.addEventListener("convay:entity-cache-cleared", sync);
      // Browser-local seed data is intentionally never imported into production SQL.
      void load().catch(() => undefined);
      const refreshWhenVisible = () => {
        if (document.visibilityState === "visible") void load(true).catch(() => undefined);
      };
      document.addEventListener("visibilitychange", refreshWhenVisible);
      return () => {
        active = false;
        window.removeEventListener(eventName, sync);
        window.removeEventListener("convay:entity-cache-cleared", sync);
        document.removeEventListener("visibilitychange", refreshWhenVisible);
      };
    }, []);
    const state = store<T>(storageKey);
    const add = useCallback((item: T) => mutate("create", item), []);
    const update = useCallback((id: string, patch: Partial<T>) => {
      return mutate("update", { id }, patch);
    }, []);
    const remove = useCallback((id: string) => mutate("delete", { id }), []);
    const getById = useCallback((id: string) =>
      store<T>(storageKey).items.find(x => x.id === id), []);
    const refresh = useCallback(() => load(true), []);
    const getRevision = useCallback((id: string) => store<T>(storageKey).versions.get(id), []);
    const getRevisionDecimal = useCallback((id: string) => store<T>(storageKey).decimalVersions.get(id), []);
    return {
      items: state.items, add, update, remove, getById, getRevision, refresh, getRevisionDecimal,
      loading: !state.loaded && !NO_LEGACY_RECORDS.has(storageKey),
      error: state.error,
    };
  };
}
