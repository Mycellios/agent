package com.mycellios.android;

import org.junit.Test;
import static org.junit.Assert.*;
import java.util.HashMap;
import java.util.Map;

public class NotificationPolicyTest {
  private Map<String,String> payload(){
    Map<String,String> value=new HashMap<>();
    value.put("version","1");value.put("accountId","owner");value.put("deliveryId","a".repeat(64));
    value.put("expiresAt","301000");value.put("botId","bot");value.put("threadId","thread");value.put("spaceId","space");return value;
  }
  @Test public void avatarRequiresTheSameOwnerEpochSpaceBotAndAppearance() {
    Map<String,String> data = payload();
    assertNull(NotificationPolicy.previewKey(data, "owner", 1, true));
    String version = "a".repeat(64);
    data.put("avatarVersion", version);
    String key = NotificationPolicy.previewKey(data, "owner", 1, true);
    assertNotNull(key);
    assertNull(NotificationPolicy.previewKey(data, "other", 1, true));
    assertNull(NotificationPolicy.previewKey(data, "owner", 1, false));
    assertNotEquals(key, NotificationPolicy.previewKey(data, "owner", 2, true));
    assertNotEquals(key, NotificationPolicy.avatarKey("owner", 1, "other", "bot", version));
    assertNotEquals(key, NotificationPolicy.avatarKey("owner", 1, "space", "other", version));
    assertNotEquals(key, NotificationPolicy.avatarKey("owner", 1, "space", "bot", "b".repeat(64)));
    assertNull(NotificationPolicy.avatarKey("owner", 1, "../space", "bot", version));
    assertNull(NotificationPolicy.avatarKey("owner", 1, "space", "bot", "https://example.com"));
    data.put("groupId", "group");
    assertNull(NotificationPolicy.previewKey(data, "owner", 1, true));
  }
  @Test public void bindsOwnerAndExpires(){
    assertNotNull(NotificationPolicy.target(payload(),"owner",1000));
    assertNull(NotificationPolicy.target(payload(),"other",1000));
    assertNull(NotificationPolicy.target(payload(),"",1000));
    assertNull(NotificationPolicy.target(payload(),"owner",301000));
    assertNull(NotificationPolicy.target(payload(),"owner",-100000));
  }
  @Test public void routesTasksAndGroupsInsideTheApp(){
    Map<String,String> value=payload();value.put("taskThreadId","task");
    assertEquals("https://www.mycellios.com/agent/app/bot?noticeSpace=space&task=task",NotificationPolicy.target(value,"owner",1000));
    value.put("groupId","group");
    String target=NotificationPolicy.target(value,"owner",1000);
    assertEquals("https://www.mycellios.com/agent/app/g/group?noticeSpace=space",target);
    assertTrue(NotificationPolicy.clickTarget(target));
  }
  @Test public void routesOnlyValidOwnedLookNoticesToTheirExactRun(){
    Map<String,String> value=payload();
    value.put("kind","completion");
    value.put("lookRunId","look-1");
    value.put("throughSeq","9");
    String target="https://www.mycellios.com/agent/app/bot?noticeSpace=space&look=look-1";
    assertEquals(target,NotificationPolicy.target(value,"owner",1000));
    assertEquals(9,NotificationPolicy.replySeq(value));
    assertTrue(NotificationPolicy.clickTarget(target));
    assertNull(NotificationPolicy.target(value,"other",1000));
    assertFalse(NotificationPolicy.clickTarget(target+"&look=look-2"));
    assertFalse(NotificationPolicy.clickTarget(target+"&m=message"));
    assertFalse(NotificationPolicy.clickTarget(target.replace("/app/bot", "/app/g/bot")));
    value.put("taskThreadId","task");
    assertEquals(target.replace("&look=", "&task=task&look="),NotificationPolicy.target(value,"owner",1000));
    value.put("lookRunId","../look");
    assertNull(NotificationPolicy.target(value,"owner",1000));
  }
  @Test public void rejectsEscapesAndAmbiguousTargets(){
    for(String value:new String[]{"https://evil.example/agent/app/bot", "https://www.mycellios.com.evil.example/agent/app", "https://www.mycellios.com/agent/app/../settings", "https://www.mycellios.com/agent/app/bot?noticeSpace=a&noticeSpace=b", "https://www.mycellios.com/agent/app/bot?task=%2f", "https://www.mycellios.com/agent/app/bot#other"})assertFalse(value,NotificationPolicy.clickTarget(value));
    Map<String,String> value=payload();value.put("botId","../settings");assertNull(NotificationPolicy.target(value,"owner",1000));
    value=payload();value.put("deliveryId","bad");assertNull(NotificationPolicy.target(value,"owner",1000));
  }
  private Map<String,String> dismissal(){
    Map<String,String> value=new HashMap<>();
    value.put("version","1");value.put("type","dismiss");value.put("accountId","owner");value.put("deliveryId","b".repeat(64));
    value.put("expiresAt","301000");value.put("threadId","thread");value.put("requestId","event-1");return value;
  }
  @Test public void closesOnlyOwnedAnsweredRequests(){
    assertEquals("thread",NotificationPolicy.dismissal(dismissal(),"owner",1000));
    assertNull(NotificationPolicy.dismissal(dismissal(),"other",1000));
    assertNull(NotificationPolicy.dismissal(dismissal(),"owner",301000));
    Map<String,String> value=dismissal();value.put("requestId","../x");assertNull(NotificationPolicy.dismissal(value,"owner",1000));
    value=dismissal();value.remove("type");assertNull(NotificationPolicy.dismissal(value,"owner",1000));
    // A close never opens anything: it lacks the fields a shown notice needs.
    assertNull(NotificationPolicy.target(dismissal(),"owner",1000));
  }
  @Test public void distinguishesRepliesQuestionsAndBlockersWithoutPreviews() {
    assertEquals("Tu Mico ha terminado.", NotificationPolicy.hiddenBody("completion", true));
    assertEquals("Tu Mico espera una respuesta.", NotificationPolicy.hiddenBody("help", true));
    assertEquals("Reconnect the model provider.", NotificationPolicy.hiddenBody("sign_in", false));
    assertEquals("A usage limit stopped the task.", NotificationPolicy.hiddenBody("usage_limit", false));
    assertEquals("Hay trabajo esperando a uno de tus PCs.", NotificationPolicy.hiddenBody("pc_away", true));
    assertEquals("Your Mico has an update.", NotificationPolicy.hiddenBody(null, false));
  }
  @Test public void groupsMicoChatsWithinOneSpaceAndKeepsGroupConversationsSeparate() {
    Map<String, String> first = payload();
    Map<String, String> second = payload();
    second.put("threadId", "side-thread");
    second.put("taskThreadId", "side-thread");
    assertEquals(NotificationPolicy.group(first), NotificationPolicy.group(second));
    second.put("spaceId", "other-space");
    assertNotEquals(NotificationPolicy.group(first), NotificationPolicy.group(second));
    second.put("spaceId", "space");
    second.put("groupId", "bot");
    assertNotEquals(NotificationPolicy.group(first), NotificationPolicy.group(second));
    second.put("botId", "different-member");
    assertEquals("mico:space:group:bot", NotificationPolicy.group(second));
  }

  @Test public void onlySequencedRepliesCanBeDismissedJustByReadingTheChat() {
    Map<String, String> value = payload();
    value.put("kind", "completion");
    value.put("throughSeq", "12");
    assertEquals(12, NotificationPolicy.replySeq(value));
    value.put("kind", "help");
    assertEquals(-1, NotificationPolicy.replySeq(value));
    value.put("kind", "completion");
    value.remove("throughSeq");
    assertEquals(-1, NotificationPolicy.replySeq(value));
  }

  @Test public void keepsAnIndefinitePauseAndBoundsTimedOnes(){
    assertEquals(Long.MAX_VALUE,NotificationPolicy.pauseUntil(NotificationPolicy.PAUSED_UNTIL_RESUMED,1000));
    assertEquals(1000+7*86400000L,NotificationPolicy.pauseUntil(1000+30*86400000L,1000));
    assertEquals(5000,NotificationPolicy.pauseUntil(5000,1000));
    assertEquals(0,NotificationPolicy.pauseUntil(-5,1000));
  }
}
