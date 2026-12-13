package com.mycellios.android;

/** Pure lifecycle state. A failed or cancelled challenge never grants access. */
final class AppLockGate {
  enum Action { ENABLE, DISABLE, UNLOCK }

  private boolean enabled;
  private boolean locked;
  private Action pending;

  AppLockGate(boolean enabled) {
    this.enabled = enabled;
    locked = enabled;
  }

  boolean enabled() { return enabled; }
  boolean locked() { return locked; }
  boolean pending() { return pending != null; }

  void background() {
    if (enabled) locked = true;
  }

  boolean begin(Action action) {
    if (pending != null) return false;
    if (action == Action.UNLOCK ? !locked : locked || enabled == (action == Action.ENABLE)) return false;
    pending = action;
    return true;
  }

  boolean finish(Action action, boolean accepted) {
    if (pending != action) return false;
    pending = null;
    if (!accepted) return false;
    if (action != Action.UNLOCK) enabled = action == Action.ENABLE;
    locked = false;
    return true;
  }
}
