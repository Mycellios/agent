package com.mycellios.android;

/** A runtime permission dialog pauses the Activity. Grant only after both callbacks. */
final class MicrophonePrompt<T> {
  private T pending;
  private boolean allowed;

  boolean begin(T request) {
    if (pending != null) return false;
    pending = request;
    allowed = false;
    return true;
  }

  void granted() { if (pending != null) allowed = true; }

  T takeReady(boolean foreground) {
    return foreground && allowed ? clear() : null;
  }

  void cancel(T request) { if (request == pending) clear(); }

  T clear() {
    T request = pending;
    pending = null;
    allowed = false;
    return request;
  }
}
