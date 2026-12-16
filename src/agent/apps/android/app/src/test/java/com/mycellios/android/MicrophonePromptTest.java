package com.mycellios.android;

import static org.junit.Assert.*;
import org.junit.Test;

public class MicrophonePromptTest {
  private final MicrophonePrompt<Object> prompt = new MicrophonePrompt<>();
  private final Object request = new Object();

  @Test public void grantWhilePausedWaitsForResumeAndRunsOnce() {
    assertTrue(prompt.begin(request));
    prompt.granted();
    assertNull(prompt.takeReady(false));
    assertSame(request, prompt.takeReady(true));
    assertNull(prompt.takeReady(true));
  }

  @Test public void resumeBeforeResultWaitsForGrant() {
    prompt.begin(request);
    assertNull(prompt.takeReady(true));
    prompt.granted();
    assertSame(request, prompt.takeReady(true));
  }

  @Test public void stopNavigationOrDenialDiscardsTheRequest() {
    prompt.begin(request);
    assertSame(request, prompt.clear());
    prompt.granted();
    assertNull(prompt.takeReady(true));
    assertTrue(prompt.begin(new Object()));
    assertNull(prompt.takeReady(true));
  }

  @Test public void cannotReplaceOrAccidentallyCancelAnotherRequest() {
    prompt.begin(request);
    Object other = new Object();
    assertFalse(prompt.begin(other));
    prompt.cancel(other);
    prompt.granted();
    assertSame(request, prompt.takeReady(true));
    prompt.begin(other);
    prompt.cancel(other);
    prompt.granted();
    assertNull(prompt.takeReady(true));
  }
}
