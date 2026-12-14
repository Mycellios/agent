package com.mycellios.android;

import static org.junit.Assert.*;
import org.junit.Test;

public class SpeechCaptureTest {
  @Test public void usesRequestedLocaleOrFallsBackToTheDevice() {
    assertEquals("es-ES", SpeechCapture.language("es-ES", "en-US"));
    assertEquals("es-MX", SpeechCapture.language("es-MX", "en-US"));
    assertEquals("en-US", SpeechCapture.language("", "en-US"));
    assertEquals("en-US", SpeechCapture.language("invalid value", "en-US"));
  }

  @Test public void onlyConfirmedWordsCompleteACallTurn() {
    assertTrue(SpeechCapture.shouldRelisten(true, false, "borra"));
    assertTrue(SpeechCapture.shouldRelisten(true, true, "  "));
    assertFalse(SpeechCapture.shouldRelisten(true, true, "qué tareas tengo"));
    assertFalse(SpeechCapture.shouldRelisten(false, false, "borrador"));
  }
}
