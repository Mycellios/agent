package com.mycellios.android;

final class SpeechCapture {
  private SpeechCapture() {}

  static String language(String requested, String fallback) {
    return requested.matches("[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}") ? requested : fallback;
  }

  // Interim words are editable in dictation, but must never submit a call turn.
  static boolean shouldRelisten(boolean endpoint, boolean confirmed, String text) {
    return endpoint && (!confirmed || text.trim().isEmpty());
  }
}
