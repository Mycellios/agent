package com.mycellios.android;

import org.junit.Test;

import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public class PendingPushNotificationsTest {
  private Map<String, String> reply(String id, String space, String thread, int seq) {
    return Map.of("deliveryId", id, "spaceId", space, "threadId", thread,
        "kind", "completion", "throughSeq", String.valueOf(seq));
  }

  @Test public void drainsAnUnreadReplyOnlyOnceWhenTheAppLeavesForeground() {
    PendingPushNotifications pending = new PendingPushNotifications();
    Map<String, String> reply = reply("one", "space", "chat", 3);
    pending.retain(reply, 1_000);
    pending.retain(reply, 1_100);
    assertEquals(List.of(reply), pending.drain(1_500));
    assertTrue(pending.drain(1_600).isEmpty());
  }

  @Test public void removesReadRepliesWithoutTouchingNewerRepliesOrOtherConversations() {
    PendingPushNotifications pending = new PendingPushNotifications();
    Map<String, String> newer = reply("new", "space", "chat", 4);
    Map<String, String> otherChat = reply("other", "space", "task", 2);
    Map<String, String> question = Map.of("deliveryId", "question", "spaceId", "space",
        "threadId", "chat", "kind", "help", "requestId", "request");
    for (Map<String, String> data : List.of(reply("old", "space", "chat", 3), newer, otherChat, question))
      pending.retain(data, 1_000);
    pending.removeRead("another-space", "chat", 9);
    pending.removeRead("space", "chat", 3);
    assertEquals(List.of(newer, otherChat, question), pending.drain(2_000));
    pending.retain(question, 2_100);
    pending.removeRequest("chat", "request");
    assertTrue(pending.drain(2_200).isEmpty());
  }

  @Test public void forgetsExpiredNoticesAndBoundsForegroundMemory() {
    PendingPushNotifications pending = new PendingPushNotifications();
    pending.retain(reply("expired", "space", "chat", 1), 1_000);
    assertTrue(pending.drain(121_000).isEmpty());
    for (int seq = 0; seq < 40; seq++)
      pending.retain(reply(String.valueOf(seq), "space", "chat", seq), 200_000);
    var notices = pending.drain(200_500);
    assertEquals(32, notices.size());
    assertEquals("8", notices.get(0).get("throughSeq"));
  }
}
