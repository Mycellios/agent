package com.mycellios.android;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** The foreground grace period needs only an in-memory, bounded copy of admitted pushes. */
final class PendingPushNotifications {
  private static final int MAX_NOTICES = 32;
  private static final long HOLD_MS = 120_000;
  private record Held(long at, Map<String, String> data) {}
  private final Map<String, Held> notices = new LinkedHashMap<>();

  void retain(Map<String, String> data, long now) {
    discardOld(now);
    notices.putIfAbsent(data.get("deliveryId"), new Held(now, new LinkedHashMap<>(data)));
    while (notices.size() > MAX_NOTICES) notices.remove(notices.keySet().iterator().next());
  }

  void removeRead(String space, String thread, int through) {
    notices.values().removeIf(notice -> {
      Map<String, String> data = notice.data();
      int seq = NotificationPolicy.replySeq(data);
      return space.equals(data.get("spaceId")) && thread.equals(data.get("threadId")) && seq >= 0 && seq <= through;
    });
  }

  void removeRequest(String thread, String request) {
    notices.values().removeIf(notice -> thread.equals(notice.data().get("threadId")) &&
        request.equals(notice.data().get("requestId")));
  }

  List<Map<String, String>> drain(long now) {
    discardOld(now);
    List<Map<String, String>> remaining = new ArrayList<>();
    for (Held notice : notices.values()) remaining.add(notice.data());
    clear();
    return remaining;
  }

  void clear() {
    notices.clear();
  }

  private void discardOld(long now) {
    notices.values().removeIf(notice -> now - notice.at() >= HOLD_MS);
  }
}
