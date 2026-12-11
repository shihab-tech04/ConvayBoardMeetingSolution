import { useCallback, useEffect, useRef, useState } from "react";
import { useSelector, useDispatch } from "react-redux";
import { toast } from "sonner";
import type { RootState, AppDispatch } from "../store/store";
import {
  markNotificationRead, setNotifications,
} from "../store/notificationsSlice";
import type { Notification } from "../store/notificationsSlice";
import {
  listPersonalNotifications, persistNotificationRead, persistAllNotificationsRead,
} from "../services/supabase/convayNotifications";

const EMPTY_NOTIFICATIONS: Notification[] = [];

// A read receipt invalidates outstanding inbox hydrations. Otherwise an older
// server response can put unread items back into Redux after a successful write.
const notificationMutationVersions = new Map<string, number>();
function mutationVersionFor(userId: string): number {
  return notificationMutationVersions.get(userId) ?? 0;
}
function invalidateNotificationsFor(userId: string): void {
  notificationMutationVersions.set(userId, mutationVersionFor(userId) + 1);
}

/** The topbar, mobile topbar and inbox share the authoritative server-backed store. */
export function useNotificationsState() {
  const dispatch = useDispatch<AppDispatch>();
  const isAuthenticated = useSelector((state: RootState) => state.auth.isAuthenticated);
  const userId = useSelector((state: RootState) => state.currentUser.id);
  const items = useSelector((state: RootState) =>
    import.meta.env.MODE === "test" || (isAuthenticated && state.notifications.ownerId === userId)
      ? state.notifications.items
      : EMPTY_NOTIFICATIONS,
  );
  const requestVersion = useRef(0);
  const activeOwnerRef = useRef<string | null>(isAuthenticated && userId ? userId : null);
  activeOwnerRef.current = isAuthenticated && userId ? userId : null;
  const [loading, setLoading] = useState(
    () => Boolean(isAuthenticated && userId && import.meta.env.MODE !== "test"),
  );
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const request = ++requestVersion.current;
    if (!isAuthenticated || !userId) {
      dispatch(setNotifications({ ownerId: null, items: [] }));
      setError(null);
      setLoading(false);
      return;
    }
    // Test-mode fixtures are never imported into the production database.
    if (import.meta.env.MODE === "test") return;
    const mutationAtRequest = mutationVersionFor(userId);
    setLoading(true);
    setError(null);
    try {
      const records = await listPersonalNotifications(userId);
      if (request !== requestVersion.current || mutationAtRequest !== mutationVersionFor(userId)) return;
      dispatch(setNotifications({ ownerId: userId, items: records }));
    } catch (reason) {
      if (request !== requestVersion.current || mutationAtRequest !== mutationVersionFor(userId)) return;
      const message = reason instanceof Error ? reason.message : "Notifications could not be loaded";
      setError(message);
      dispatch(setNotifications({ ownerId: userId, items: [] }));
    } finally {
      if (request === requestVersion.current) setLoading(false);
    }
  }, [dispatch, isAuthenticated, userId]);

  useEffect(() => {
    if (!isAuthenticated || !userId) {
      requestVersion.current++;
      dispatch(setNotifications({ ownerId: null, items: [] }));
      setError(null);
      setLoading(false);
      return;
    }
    void reload();
    // Cancels pending server reads when the authenticated owner changes or unmounts.
    return () => { requestVersion.current++; };
  }, [dispatch, isAuthenticated, userId, reload]);

  const markRead = useCallback(async (id: string) => {
    if (!isAuthenticated || !userId || activeOwnerRef.current !== userId) return false;
    invalidateNotificationsFor(userId);
    try {
      await persistNotificationRead(id, userId);
      // A delayed acknowledgement from account A must not update account B.
      if (activeOwnerRef.current !== userId) return false;
      dispatch(markNotificationRead(id));
      return true;
    } catch (reason) {
      if (activeOwnerRef.current !== userId) return false;
      toast.error(reason instanceof Error ? reason.message : "Unable to mark notification as read");
      return false;
    }
  }, [dispatch, isAuthenticated, userId]);

  const markAllRead = useCallback(async () => {
    if (!isAuthenticated || !userId || activeOwnerRef.current !== userId) return false;
    invalidateNotificationsFor(userId);
    try {
      const acknowledgedIds = await persistAllNotificationsRead(userId);
      // Ignore stale responses after logout or identity switch. Only rows
      // confirmed by SQL may change the client read state.
      if (activeOwnerRef.current !== userId) return false;
      for (const id of acknowledgedIds) dispatch(markNotificationRead(id));
      return acknowledgedIds.length > 0;
    } catch (reason) {
      if (activeOwnerRef.current !== userId) return false;
      toast.error(reason instanceof Error ? reason.message : "Unable to mark notifications as read");
      return false;
    }
  }, [dispatch, isAuthenticated, userId]);

  return {
    notifications: items as Notification[],
    unreadCount: items.filter(item => !item.isRead).length,
    loading, error,
    reload, markRead, markAllRead,
  };
}
