# Mobile builds and store releases

Mycellios's public repository does not contain production App Store Connect,
Google Play, Apple team, or private EAS submission identifiers. Those values
belong in the release operator's private configuration.

Self-hosters normally do not need to publish their own mobile app: the Mycellios
client can select a compatible server from the sign-in screen. If you distribute
your own branded build, use your own Expo and store accounts.

## Configure a build

1. Link `apps/mobile` to an Expo project owned by your account.
2. Choose unique iOS and Android application identifiers.
3. Configure `EXPO_PUBLIC_API_URL` in the EAS build environment. Production
   builds require a valid HTTPS URL.
4. Keep store application IDs, team IDs, signing credentials, API keys, and
   review-account credentials out of Git.
5. Before a native iOS or Android build, run
   `npm exec --workspace @mycellios/mobile -- expo install --check` from
   `src/agent`. Attachment pickers and other Expo native modules must match the
   SDK (SDK 57 needs `expo-image-picker@~57.0.11`, not 17.x). Use
   `npm exec --workspace @mycellios/mobile -- expo install --fix` if that check
   fails.

From `apps/mobile`:

```sh
eas project:init
eas env:create --environment production --name EXPO_PUBLIC_API_URL --value https://app.example.com --visibility plaintext
eas build --platform ios --profile production
eas submit --platform ios --profile production --latest
```

EAS can prompt for store identity interactively. For automated submission, add
the required identifiers through a private CI configuration or a short-lived
local change that is never committed.

Before submission, verify the production API, account deletion, sign-in,
notifications, store privacy answers, age rating, screenshots, support page,
and review account on a physical device.

## iPhone TestFlight

The `testflight` profile in `apps/mobile/eas.json` is an App Store distribution
build of bundle ID `com.mycellios.agent` on the production update channel. EAS
compiles it on its macOS builders, so no Mac is needed. Its
`submit.testflight.ios` entry stays empty: store identifiers and keys are
filled in only on the runner. The `iOS TestFlight` workflow
(`.github/workflows/ios-testflight.yml`) runs only when dispatched by hand from
`main`, and stays skipped until the repository variable
`MYCELLIOS_IOS_TESTFLIGHT` is `true`. It builds, then uploads the build to
TestFlight; it never submits the app for App Store review.

Once, with the Apple and Expo accounts:

1. Join the Apple Developer Program with the account that will own the app.
2. In App Store Connect, create the iOS app Mycellios Agent with bundle ID
   `com.mycellios.agent`. Its Apple ID number (App Information) is the
   `ASC_APP_ID` secret.
3. In App Store Connect, Users and Access, Integrations, create an App Store
   Connect API key with the App Manager role. Store its key ID as
   `ASC_KEY_ID`, the issuer ID as `ASC_ISSUER_ID` and the contents of the
   downloaded `.p8` file as `ASC_PRIVATE_KEY`.
4. Create an Expo access token for the Mycellios Expo account and store it as
   `EXPO_TOKEN`. The five values are repository Actions secrets.
5. From `src/agent/apps/mobile`, run `npx eas-cli@27.11.0 login` and
   `npx eas-cli@27.11.0 project:init`, then commit the public
   `extra.eas.projectId` it writes to `app.json`.
6. Set an HTTPS `EXPO_PUBLIC_API_URL` in the EAS production environment (see
   above).
7. Create the iOS distribution certificate and provisioning profile with
   `npx eas-cli@27.11.0 credentials --platform ios`. This step is interactive.
8. Set the repository variable `MYCELLIOS_IOS_TESTFLIGHT` to `true` and
   dispatch `iOS TestFlight` from `main`. The run stops with a named error when
   a secret, the Expo project ID or the API origin is missing.
9. When Apple finishes processing the build, testers on the App Store Connect
   team install it with the TestFlight app. External testers also need a test
   group and Beta App Review.

## Android APK

Until Mycellios is on Google Play, Android users can install an APK. Run the
`release-android-apk` workflow from `main` in GitHub Actions when native code
changes. It builds the `android-apk` EAS profile, signed with the project's
managed keystore, and replaces the rolling `android` GitHub release, so the
download link stays the same:

```text
https://github.com/elie222/rakazo/releases/download/android/rakazo.apk
```

The APK uses the production update channel, so JavaScript changes reach it
through the over-the-air updates below without a new APK. A Google Play install
is signed with Play's key, so switching from the APK to Play means uninstalling
the APK first.

## Android push

For Android push notifications, create a Firebase project and register the app's
Android package. Download `google-services.json` and, from `apps/mobile`, store
it as an EAS file environment variable:

```sh
eas env:set production --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --visibility secret
```

Keep the file and credentials out of Git. Upload an FCM V1 service account key
with `eas credentials` under Android > Google Service Account > FCM V1. Then
rebuild the APK: Firebase configuration is native, so an OTA update cannot add
it to an existing binary. Builds without the variable remain supported.

## Over-the-air updates

Production and preview builds include `expo-updates` and use the corresponding
EAS Update channel. The runtime version follows the public app version, so bump
`expo.version` whenever native code, config plugins, permissions, or native
dependencies change, then create and submit new store builds.

After the full GitHub Actions test suite passes on `main`, CI publishes a
production OTA update when the revision only changes the mobile JavaScript,
TypeScript, or bundled CSS. CI deliberately skips OTA publishing when native
configuration, modules, dependencies, assets, or the update workflow changed.
The repository needs an `EXPO_TOKEN` Actions secret with access to the linked
Expo project.

To publish a compatible update manually from `apps/mobile`:

```sh
eas update --platform all --channel production --environment production --message "Short description"
```

Installed release builds download a compatible update in the background on
launch and apply it after the next restart. Builds created before
`expo-updates` was configured cannot receive OTA updates and must be replaced
with a new iOS and Android build once.
