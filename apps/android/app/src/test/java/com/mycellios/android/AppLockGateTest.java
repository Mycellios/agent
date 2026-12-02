package com.mycellios.android;

import static org.junit.Assert.*;

import org.junit.Test;

public final class AppLockGateTest {
  @Test public void unconfiguredInstallStaysOpenUntilConfirmed() {
    AppLockGate gate = new AppLockGate(false);
    gate.background();
    assertFalse(gate.locked());
    assertTrue(gate.begin(AppLockGate.Action.ENABLE));
    assertFalse(gate.begin(AppLockGate.Action.ENABLE));
    assertFalse(gate.finish(AppLockGate.Action.ENABLE, false));
    assertFalse(gate.enabled());

    assertTrue(gate.begin(AppLockGate.Action.ENABLE));
    assertTrue(gate.finish(AppLockGate.Action.ENABLE, true));
    assertTrue(gate.enabled());
    assertFalse(gate.locked());
    gate.background();
    assertTrue(gate.locked());
  }

  @Test public void coldStartAndCancelledUnlockRemainLocked() {
    AppLockGate gate = new AppLockGate(true);
    assertTrue(gate.locked());
    assertFalse(gate.begin(AppLockGate.Action.DISABLE));
    assertFalse(gate.finish(AppLockGate.Action.UNLOCK, true));
    assertTrue(gate.begin(AppLockGate.Action.UNLOCK));
    assertFalse(gate.finish(AppLockGate.Action.ENABLE, true));
    assertTrue(gate.pending());
    assertFalse(gate.finish(AppLockGate.Action.UNLOCK, false));
    assertTrue(gate.locked());

    assertTrue(gate.begin(AppLockGate.Action.UNLOCK));
    gate.background();
    assertTrue(gate.finish(AppLockGate.Action.UNLOCK, true));
    assertFalse(gate.locked());
    gate.background();
    assertTrue(gate.locked());
  }

  @Test public void disablingRequiresConfirmationEvenIfAndroidStopsTheActivity() {
    AppLockGate gate = new AppLockGate(true);
    assertTrue(gate.begin(AppLockGate.Action.UNLOCK));
    assertTrue(gate.finish(AppLockGate.Action.UNLOCK, true));

    assertTrue(gate.begin(AppLockGate.Action.DISABLE));
    gate.background();
    assertFalse(gate.finish(AppLockGate.Action.DISABLE, false));
    assertTrue(gate.enabled());
    assertTrue(gate.locked());

    assertTrue(gate.begin(AppLockGate.Action.UNLOCK));
    assertTrue(gate.finish(AppLockGate.Action.UNLOCK, true));
    assertTrue(gate.begin(AppLockGate.Action.DISABLE));
    assertTrue(gate.finish(AppLockGate.Action.DISABLE, true));
    gate.background();
    assertFalse(gate.enabled());
    assertFalse(gate.locked());
  }
}
