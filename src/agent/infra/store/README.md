# Mycellios store previews

This isolated Capacitor project uses the package identifier `com.mycellios.store` on both platforms.
This is the confirmed identifier for both stores. It can coexist with the direct
Android download and Expo preview. It does not inherit their credentials, sessions, passkeys,
push notifications, biometric lock or microphone bridge.

## Build from clean source

Use Node 24 and npm. Run the repository's Engine preparation, both locked installs and
Agent database client generation as in Agent CI. Install JDK 21, Android platform 36 and
build tools 36.0.0 for Android. Use Xcode on macOS for iOS. Read the approved marketing
version from Engine's config/agent-release.json. Use a new, higher build number for
every upload, checking both consoles first. The default build derives from Engine's
installer formula. A supplied build must be at least that high.

From src/agent with VERSION set to that version and BUILD to the chosen build number:

```sh
cd infra/store
npm ci --ignore-scripts
node prepare.mjs android "$VERSION" "$BUILD"
node prepare.mjs ios "$VERSION" "$BUILD"
npm test
node verify-offline.mjs
(cd out/android/android && ./gradlew :app:assembleDebug :app:assembleRelease :app:bundleRelease)
```

The offline check uses Agent's Playwright Chromium and blocks real network access.
Generated projects are disposable. Move the existing platform directory out of out/
before regenerating. Do not run cap sync on a prepared project or commit signing material.

The Android preview supports Back within the first-party history. File attachment,
downloads and arbitrary external links are unavailable. Only direct user taps on the exact
production privacy and terms URLs can open the system browser.
The iOS system picker can offer photo or video capture on explicit selection. WebRTC
camera and microphone requests remain denied. Check both flows on hardware.

Store builds keep existing balances, model use and spending approvals. They hide
top-ups, plan purchases and Stripe portals. The hosted Agent release with support
for the iOS store flag must be live before testing sign-in. An older hosted page
leaves the local retry screen visible. The flag never grants account access.

## Privacy and deletion

Use https://www.mycellios.com/agent/app?delete-account=1 as the deletion link
after the matching hosted release is live. Check a signed-out visit as well as
an existing session. The iPhone shortcut opens the same profile. Neither a GET
nor a shortcut submits anything. Settings → Profile shows the policy and deletion
controls. Agent deletion requires confirmation and password, fresh OIDC proof or
a one-time email code. A shared Space can survive. Central identity, billing and
subscriptions are separate.

Configure the Agent API with the monitored mailbox MYCELLIOS_PRIVACY_CONTACT,
the production OIDC issuer and transactional email delivery. For privacy-only
delivery set MYCELLIOS_PRIVACY_SMTP_URL and MYCELLIOS_PRIVACY_EMAIL_FROM,
leaving SMTP_URL and the general email provider unset. This keeps invitation,
verification and Agent deletion-code delivery off. Existing installations with
only a general provider continue to use it for privacy requests. A linked user can
request central deletion before deleting Agent. Acknowledgment means the mail
provider accepted the request. If unavailable, the policy gives the contact.
Test delivery with a dedicated test identity before enabling the release.
The operator must verify ownership against the current central identity, resolve
subscriptions, outstanding balances and node obligations, revoke access and keys,
erase personal data in the relevant systems, retain only required records and
notify the requester. Never authorize erasure on an email address alone.
Confirm the processing timeframe and retention policy with the operator before submission.

Store clients disable browser error reporting and screen analytics. Checkout
and billing portal procedures are blocked before RPC transport. Verify with
the web RPC and monitoring tests, then run app-store-qa on the generated out
directory. Inspect billing hits in the exact assets. Lingui catalogs include
the ordinary web plan translations, the app directory lists third-party connectors,
Cytoscape draws stripes and the PDF decoder uses EndOfStripe. A new payment path
needs separate review even if its display name matches one of these strings.

## Distribution gates

- Only the debug APK is immediately installable for local QA. It is debuggable.
  Use test data. Keep the unsigned APK and bundle separate. Sign the bundle with
  the registered upload key in the controlled signing environment, verify its signature
  and package identity, then use the internal testing track. Never reuse a debug key.
- Open out/ios/ios/App/App.xcodeproj. Select the authorized Apple team, confirm the
  bundle ID and provisioning, then Archive for a generic iOS device and Validate App
  before any TestFlight upload. The PR job compiles without signing.
- Android loads packaged Agent assets under the first-party HTTPS origin. iOS opens
  the packaged retry screen and connects to the hosted app in an independent WKWebView.
  Android uses a private localhost origin. The isolated iOS shell uses capacitor://shell.mycellios.invalid. Chat and account data require connectivity.
  The iOS web content follows the hosted release independently of the shell version.
- Test on real devices from a clean install in airplane mode, then reconnect, sign in
  by email with Turnstile, stream a reply, relaunch and sign out. Verify the session
  is cleared and external navigation is denied. Check startup timing, safe areas,
  accessibility, and upgrades. Do not claim Google OAuth or passkey support.
- Before distribution, verify the hidden purchase controls on both platforms. Blocking navigation alone does not qualify them.
  Confirm account deletion, AI disclosure and reporting, retention, privacy labels,
  SDK manifests and export compliance with the operator. Check the privacy policy
  at https://www.mycellios.com/privacy and supply review access and real screenshots.
  Assess iOS minimum functionality before review. Do not assume a web container qualifies.
